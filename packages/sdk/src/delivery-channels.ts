import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { validateAccountRolePolicy } from './account-roles.js';
import { fitWhatsAppText, sha256Hex } from './security.js';
import type { AgentStore, DeliveryFeedRow, OutboxTokenRole } from './store.js';
import { AgentSdkError, type AccountRole } from './types.js';

export const DELIVERY_CHANNEL_KINDS = [
  'bot-group',
  'bot-dm',
  'mcp-pull',
  'dashboard',
  'ics-export',
] as const;

export const DeliveryChannelKindSchema = z.enum(DELIVERY_CHANNEL_KINDS);
export type DeliveryChannelKind = z.infer<typeof DeliveryChannelKindSchema>;

export interface DeliveryEvent {
  /** Stable, deterministic event identifier used for idempotency across all channels. */
  readonly eventId: string;
  /** Domain event category, e.g. 'expiry_reminder', 'weekly_digest'. */
  readonly eventType: string;
  /** Concise summary title (WhatsApp header, dashboard title, ICS SUMMARY). */
  readonly title: string;
  /** Full human-readable body (WhatsApp body, dashboard entry, ICS DESCRIPTION). */
  readonly body: string;
  /** Event occurrence timestamp in epoch ms (defaults to dispatcher nowMs). */
  readonly occurredAtMs?: number;
  /** Optional scheduled start timestamp in epoch ms (for ICS DTSTART; falls back to occurredAtMs). */
  readonly scheduledAtMs?: number;
  /** Optional scheduled end timestamp in epoch ms (for ICS DTEND). */
  readonly scheduledEndAtMs?: number;
  /** Optional all-day calendar date in YYYY-MM-DD format (for ICS DTSTART;VALUE=DATE). */
  readonly allDayDate?: string;
  /** Optional location or provider label (for ICS LOCATION). */
  readonly location?: string;
  /** Optional structured domain metadata persisted in pull/dashboard feeds. */
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface DeliveryChannelResult {
  readonly channelId: string;
  readonly kind: DeliveryChannelKind;
  readonly status: 'dispatched' | 'deduplicated' | 'skipped' | 'error';
  readonly idempotencyKey?: string;
  readonly referenceId?: string;
  readonly error?: string;
}

export interface DeliveryChannel {
  readonly id: string;
  readonly kind: DeliveryChannelKind;
  deliver(event: DeliveryEvent, nowMs: number): Promise<DeliveryChannelResult> | DeliveryChannelResult;
}

export interface DeliveryDispatchSummary {
  readonly eventId: string;
  readonly results: readonly DeliveryChannelResult[];
  readonly dispatchedCount: number;
  readonly deduplicatedCount: number;
  readonly skippedCount: number;
  readonly errorCount: number;
}

export interface DeliveryDispatcherOptions {
  readonly channels: readonly DeliveryChannel[];
  readonly failFast?: boolean;
  readonly nowMs?: () => number;
}

export interface DeliveryDispatcher {
  readonly channels: readonly DeliveryChannel[];
  dispatch(event: DeliveryEvent, overrideNowMs?: number): Promise<DeliveryDispatchSummary>;
}

const ISO_DATE_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;

function validateDeliveryEvent(event: DeliveryEvent): void {
  if (event.eventId.trim().length === 0) {
    throw new AgentSdkError('ERR_VALIDATION', 'DeliveryEvent.eventId must be non-empty');
  }
  if (event.eventType.trim().length === 0) {
    throw new AgentSdkError('ERR_VALIDATION', 'DeliveryEvent.eventType must be non-empty');
  }
  if (event.title.trim().length === 0) {
    throw new AgentSdkError('ERR_VALIDATION', 'DeliveryEvent.title must be non-empty');
  }
  if (event.body.trim().length === 0) {
    throw new AgentSdkError('ERR_VALIDATION', 'DeliveryEvent.body must be non-empty');
  }
  if (event.allDayDate !== undefined) {
    formatIcsDate(event.allDayDate);
  }
}

export function createDeliveryDispatcher(options: DeliveryDispatcherOptions): DeliveryDispatcher {
  const seenIds = new Set<string>();
  const channels: DeliveryChannel[] = [];
  for (const ch of options.channels) {
    const trimmedId = ch.id.trim();
    if (trimmedId.length === 0) {
      throw new AgentSdkError('ERR_VALIDATION', 'DeliveryChannel.id must be non-empty');
    }
    if (seenIds.has(trimmedId)) {
      throw new AgentSdkError('ERR_VALIDATION', `Duplicate delivery channel id '${trimmedId}'`);
    }
    seenIds.add(trimmedId);
    channels.push(ch);
  }

  const frozenChannels = Object.freeze(channels);
  const failFast = options.failFast ?? false;
  const nowMs = options.nowMs ?? (() => Date.now());

  return {
    channels: frozenChannels,
    async dispatch(event: DeliveryEvent, overrideNowMs?: number): Promise<DeliveryDispatchSummary> {
      validateDeliveryEvent(event);
      const now = overrideNowMs ?? nowMs();
      const results: DeliveryChannelResult[] = [];
      let dispatchedCount = 0;
      let deduplicatedCount = 0;
      let skippedCount = 0;
      let errorCount = 0;

      for (const channel of frozenChannels) {
        try {
          const result = await channel.deliver(event, now);
          results.push(result);
          switch (result.status) {
            case 'dispatched':
              dispatchedCount += 1;
              break;
            case 'deduplicated':
              deduplicatedCount += 1;
              break;
            case 'skipped':
              skippedCount += 1;
              break;
            case 'error':
              errorCount += 1;
              break;
          }
        } catch (err: unknown) {
          if (failFast) {
            throw err;
          }
          errorCount += 1;
          results.push({
            channelId: channel.id,
            kind: channel.kind,
            status: 'error',
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }

      return {
        eventId: event.eventId,
        results: Object.freeze(results),
        dispatchedCount,
        deduplicatedCount,
        skippedCount,
        errorCount,
      };
    },
  };
}

// ============================================================================
// 1 & 2. WhatsApp Outbox Channels: `bot-group` and `bot-dm`
// ============================================================================

export interface WhatsAppDeliveryChannelOptions {
  readonly id?: string;
  readonly agentId: string;
  readonly store: AgentStore;
  readonly accountId: string;
  readonly aliasId: string;
  readonly accountRole?: AccountRole;
  readonly allowPersonalRecurringOverride?: boolean;
  readonly tokenRole?: OutboxTokenRole;
  readonly maxTextLength?: number;
  readonly formatMessage?: (event: DeliveryEvent) => string;
}

function defaultFormatWhatsAppEvent(event: DeliveryEvent): string {
  return `${event.title}\n\n${event.body}`;
}

function createWhatsAppOutboxChannel(
  kind: 'bot-group' | 'bot-dm',
  options: WhatsAppDeliveryChannelOptions,
): DeliveryChannel {
  const id = (options.id ?? kind).trim();
  if (id.length === 0) {
    throw new AgentSdkError('ERR_VALIDATION', 'WhatsApp delivery channel id must be non-empty');
  }
  if (options.agentId.trim().length === 0) {
    throw new AgentSdkError('ERR_VALIDATION', 'WhatsApp delivery channel agentId must be non-empty');
  }
  if (options.aliasId.trim().length === 0) {
    throw new AgentSdkError('ERR_VALIDATION', 'WhatsApp delivery channel aliasId must be non-empty');
  }

  // Enforce formal bot vs personal account-role policy fail-closed at channel setup.
  validateAccountRolePolicy({
    accountId: options.accountId,
    role: options.accountRole ?? 'bot',
    usage: kind === 'bot-group' ? 'group_channel' : 'recurring_notification',
    aliasIds: [options.aliasId],
    ...(options.allowPersonalRecurringOverride !== undefined
      ? { allowPersonalRecurringOverride: options.allowPersonalRecurringOverride }
      : {}),
  });

  const tokenRole: OutboxTokenRole = options.tokenRole ?? 'proactive_send_only';
  const formatMessage = options.formatMessage ?? defaultFormatWhatsAppEvent;

  return {
    id,
    kind,
    deliver(event: DeliveryEvent, nowMs: number): DeliveryChannelResult {
      const idemKey = sha256Hex(`${options.agentId}:delivery:${id}:${event.eventId}`);
      const renderedText = fitWhatsAppText(formatMessage(event), options.maxTextLength);
      const { inserted, row } = options.store.enqueueOutbox({
        idemKey,
        accountId: options.accountId,
        aliasId: options.aliasId,
        text: renderedText,
        tokenRole,
        nowMs,
      });
      return {
        channelId: id,
        kind,
        status: inserted ? 'dispatched' : 'deduplicated',
        idempotencyKey: idemKey,
        referenceId: String(row.id),
      };
    },
  };
}

export function createBotGroupDeliveryChannel(
  options: WhatsAppDeliveryChannelOptions,
): DeliveryChannel {
  return createWhatsAppOutboxChannel('bot-group', options);
}

export function createBotDmDeliveryChannel(
  options: WhatsAppDeliveryChannelOptions,
): DeliveryChannel {
  return createWhatsAppOutboxChannel('bot-dm', options);
}

// ============================================================================
// 3 & 4. Pull-Only Local SQLite Feed Channels: `mcp-pull` and `dashboard`
// ============================================================================

export interface FeedDeliveryChannelOptions {
  readonly id?: string;
  readonly store: AgentStore;
}

export interface FeedQueryOptions {
  readonly limit?: number;
  readonly sinceMs?: number;
  readonly eventType?: string;
  readonly unreadOnly?: boolean;
}

export interface McpPullDeliveryChannel extends DeliveryChannel {
  readonly kind: 'mcp-pull';
  listEvents(opts?: FeedQueryOptions): DeliveryFeedRow[];
  getEvent(eventId: string): DeliveryFeedRow | null;
}

export interface DashboardDeliveryChannel extends DeliveryChannel {
  readonly kind: 'dashboard';
  listEntries(opts?: FeedQueryOptions): DeliveryFeedRow[];
  getEntry(eventId: string): DeliveryFeedRow | null;
  markRead(eventId: string, readAtMs?: number): boolean;
}

function deliverToSqlFeed(
  store: AgentStore,
  channelId: string,
  channelKind: 'mcp-pull' | 'dashboard',
  event: DeliveryEvent,
  nowMs: number,
): DeliveryChannelResult {
  const { inserted, row } = store.insertDeliveryFeedIfAbsent({
    channelId,
    channelKind,
    eventId: event.eventId,
    eventType: event.eventType,
    title: event.title,
    body: event.body,
    occurredAtMs: event.occurredAtMs ?? nowMs,
    scheduledAtMs: event.scheduledAtMs ?? null,
    scheduledEndAtMs: event.scheduledEndAtMs ?? null,
    allDayDate: event.allDayDate ?? null,
    location: event.location ?? null,
    metadata: event.metadata ?? null,
    createdAtMs: nowMs,
  });

  return {
    channelId,
    kind: channelKind,
    status: inserted ? 'dispatched' : 'deduplicated',
    idempotencyKey: `${channelId}:${event.eventId}`,
    referenceId: String(row.id),
  };
}

export function createMcpPullDeliveryChannel(
  options: FeedDeliveryChannelOptions,
): McpPullDeliveryChannel {
  const id = (options.id ?? 'mcp-pull').trim();
  if (id.length === 0) {
    throw new AgentSdkError('ERR_VALIDATION', 'mcp-pull channel id must be non-empty');
  }

  return {
    id,
    kind: 'mcp-pull',
    deliver(event: DeliveryEvent, nowMs: number): DeliveryChannelResult {
      return deliverToSqlFeed(options.store, id, 'mcp-pull', event, nowMs);
    },
    listEvents(opts?: FeedQueryOptions): DeliveryFeedRow[] {
      return options.store.listDeliveryFeed({ channelId: id, ...opts });
    },
    getEvent(eventId: string): DeliveryFeedRow | null {
      return options.store.getDeliveryFeedEntry(id, eventId);
    },
  };
}

export function createDashboardDeliveryChannel(
  options: FeedDeliveryChannelOptions,
): DashboardDeliveryChannel {
  const id = (options.id ?? 'dashboard').trim();
  if (id.length === 0) {
    throw new AgentSdkError('ERR_VALIDATION', 'dashboard channel id must be non-empty');
  }

  return {
    id,
    kind: 'dashboard',
    deliver(event: DeliveryEvent, nowMs: number): DeliveryChannelResult {
      return deliverToSqlFeed(options.store, id, 'dashboard', event, nowMs);
    },
    listEntries(opts?: FeedQueryOptions): DeliveryFeedRow[] {
      return options.store.listDeliveryFeed({ channelId: id, ...opts });
    },
    getEntry(eventId: string): DeliveryFeedRow | null {
      return options.store.getDeliveryFeedEntry(id, eventId);
    },
    markRead(eventId: string, readAtMs?: number): boolean {
      return options.store.markDeliveryFeedRead(id, eventId, readAtMs);
    },
  };
}

// ============================================================================
// 5. RFC 5545 `.ics` Calendar Export Channel (`ics-export`)
// ============================================================================

export const DEFAULT_ICS_PROD_ID = '-//whatsapp-agents//sdk//EN';
export const DEFAULT_ICS_UID_DOMAIN = 'whatsapp-agents.local';

export interface IcsCalendarEvent {
  readonly uid: string;
  readonly summary: string;
  readonly description: string;
  readonly dtStampMs: number;
  readonly dtStartMs?: number;
  readonly dtEndMs?: number;
  readonly allDayDate?: string;
  readonly location?: string;
  readonly categories?: string;
}

export interface IcsCalendarOptions {
  readonly prodId?: string;
  readonly calendarName?: string;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function pad4(n: number): string {
  return String(n).padStart(4, '0');
}

/**
 * Escapes RFC 5545 §3.3.11 TEXT values (`\`, `;`, `,`, newlines).
 */
export function escapeIcsText(input: string): string {
  return input
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\n/g, '\\n');
}

/**
 * Folds an RFC 5545 §3.1 content line to <= 75 UTF-8 octets using CRLF + single space,
 * never splitting multi-byte UTF-8 sequences or Unicode code points.
 */
export function foldIcsLine(line: string, maxOctets = 75): string {
  if (Buffer.byteLength(line, 'utf8') <= maxOctets) {
    return line;
  }

  const segments: string[] = [];
  let current = '';
  let currentBytes = 0;
  let limit = maxOctets;

  for (const ch of line) {
    const chBytes = Buffer.byteLength(ch, 'utf8');
    if (currentBytes > 0 && currentBytes + chBytes > limit) {
      segments.push(current);
      current = ch;
      currentBytes = chBytes;
      // Continuation lines are prefixed by a 1-byte space (' ').
      limit = Math.max(1, maxOctets - 1);
    } else {
      current += ch;
      currentBytes += chBytes;
    }
  }
  if (current.length > 0) {
    segments.push(current);
  }

  return segments.join('\r\n ');
}

/**
 * Formats an epoch timestamp (ms) into RFC 5545 UTC DATE-TIME (`YYYYMMDDTHHMMSSZ`).
 */
export function formatIcsUtcDateTime(epochMs: number): string {
  if (!Number.isFinite(epochMs)) {
    throw new AgentSdkError('ERR_VALIDATION', 'ICS timestamp must be a finite epoch millisecond value');
  }
  const d = new Date(epochMs);
  return (
    `${pad4(d.getUTCFullYear())}${pad2(d.getUTCMonth() + 1)}${pad2(d.getUTCDate())}` +
    `T${pad2(d.getUTCHours())}${pad2(d.getUTCMinutes())}${pad2(d.getUTCSeconds())}Z`
  );
}

function formatIcsDate(isoDate: string): string {
  const match = ISO_DATE_REGEX.exec(isoDate.trim());
  if (match === null) {
    throw new AgentSdkError(
      'ERR_VALIDATION',
      `Invalid allDayDate '${isoDate}'; expected YYYY-MM-DD`,
    );
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() + 1 !== month ||
    probe.getUTCDate() !== day
  ) {
    throw new AgentSdkError('ERR_VALIDATION', `Invalid calendar date '${isoDate}'`);
  }
  return `${pad4(year)}${pad2(month)}${pad2(day)}`;
}

/**
 * Renders a deterministic, RFC 5545 compliant VCALENDAR document with CRLF line endings
 * and 75-octet content line folding.
 */
export function renderIcsCalendar(
  events: readonly IcsCalendarEvent[],
  options?: IcsCalendarOptions,
): string {
  const prodId = options?.prodId ?? DEFAULT_ICS_PROD_ID;
  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    `PRODID:${prodId}`,
    'CALSCALE:GREGORIAN',
  ];

  if (options?.calendarName !== undefined && options.calendarName.trim().length > 0) {
    lines.push(`X-WR-CALNAME:${escapeIcsText(options.calendarName.trim())}`);
  }

  const sorted = [...events].sort((a, b) => {
    const aStart = a.dtStartMs ?? a.dtStampMs;
    const bStart = b.dtStartMs ?? b.dtStampMs;
    if (aStart !== bStart) {
      return aStart - bStart;
    }
    return a.uid < b.uid ? -1 : a.uid > b.uid ? 1 : 0;
  });

  for (const ev of sorted) {
    lines.push('BEGIN:VEVENT');
    lines.push(`UID:${ev.uid}`);
    lines.push(`DTSTAMP:${formatIcsUtcDateTime(ev.dtStampMs)}`);
    if (ev.allDayDate !== undefined) {
      lines.push(`DTSTART;VALUE=DATE:${formatIcsDate(ev.allDayDate)}`);
    } else {
      lines.push(`DTSTART:${formatIcsUtcDateTime(ev.dtStartMs ?? ev.dtStampMs)}`);
      if (ev.dtEndMs !== undefined) {
        lines.push(`DTEND:${formatIcsUtcDateTime(ev.dtEndMs)}`);
      }
    }
    lines.push(`SUMMARY:${escapeIcsText(ev.summary)}`);
    lines.push(`DESCRIPTION:${escapeIcsText(ev.description)}`);
    if (ev.location !== undefined && ev.location.trim().length > 0) {
      lines.push(`LOCATION:${escapeIcsText(ev.location.trim())}`);
    }
    if (ev.categories !== undefined && ev.categories.trim().length > 0) {
      lines.push(`CATEGORIES:${escapeIcsText(ev.categories.trim())}`);
    }
    lines.push('END:VEVENT');
  }

  lines.push('END:VCALENDAR');
  return `${lines.map((line) => foldIcsLine(line)).join('\r\n')}\r\n`;
}

export interface IcsExportDeliveryChannelOptions {
  readonly id?: string;
  readonly agentId: string;
  readonly store?: AgentStore;
  readonly outputPath?: string;
  readonly prodId?: string;
  readonly calendarName?: string;
  readonly uidDomain?: string;
}

export interface IcsExportDeliveryChannel extends DeliveryChannel {
  readonly kind: 'ics-export';
  readonly outputPath: string | null;
  renderCalendar(): string;
  listCalendarEvents(): readonly IcsCalendarEvent[];
}

function writeFileAtomic(filePath: string, content: string): void {
  const resolved = path.resolve(filePath);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  const tmpPath = `${resolved}.tmp.${process.pid}.${randomUUID()}`;
  try {
    fs.writeFileSync(tmpPath, content, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpPath, resolved);
  } catch (err: unknown) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // Best-effort cleanup of temp file.
    }
    throw new AgentSdkError(
      'ERR_DELIVERY_CHANNEL_FAILED',
      `Failed to write ICS calendar export to '${resolved}'`,
      { details: { outputPath: resolved }, cause: err },
    );
  }
}

export function createIcsExportDeliveryChannel(
  options: IcsExportDeliveryChannelOptions,
): IcsExportDeliveryChannel {
  const id = (options.id ?? 'ics-export').trim();
  if (id.length === 0) {
    throw new AgentSdkError('ERR_VALIDATION', 'ics-export channel id must be non-empty');
  }
  if (options.agentId.trim().length === 0) {
    throw new AgentSdkError('ERR_VALIDATION', 'ics-export agentId must be non-empty');
  }

  const uidDomain = (options.uidDomain ?? DEFAULT_ICS_UID_DOMAIN).trim();
  const outputPath = options.outputPath !== undefined ? path.resolve(options.outputPath) : null;
  const memoryEvents = new Map<string, IcsCalendarEvent>();

  const buildUid = (eventId: string): string =>
    `${sha256Hex(`${options.agentId}:${id}:${eventId}`).slice(0, 32)}@${uidDomain}`;

  const toIcsEventFromFeedRow = (row: DeliveryFeedRow): IcsCalendarEvent => ({
    uid: buildUid(row.eventId),
    summary: row.title,
    description: row.body,
    dtStampMs: row.occurredAtMs,
    ...(row.scheduledAtMs !== null ? { dtStartMs: row.scheduledAtMs } : {}),
    ...(row.scheduledEndAtMs !== null ? { dtEndMs: row.scheduledEndAtMs } : {}),
    ...(row.allDayDate !== null ? { allDayDate: row.allDayDate } : {}),
    ...(row.location !== null ? { location: row.location } : {}),
    categories: row.eventType,
  });

  const listCalendarEvents = (): readonly IcsCalendarEvent[] => {
    if (options.store !== undefined) {
      const rows = options.store.listDeliveryFeed({ channelId: id, limit: 10_000 });
      return Object.freeze(rows.map(toIcsEventFromFeedRow));
    }
    return Object.freeze([...memoryEvents.values()]);
  };

  const renderCalendar = (): string =>
    renderIcsCalendar(listCalendarEvents(), {
      ...(options.prodId !== undefined ? { prodId: options.prodId } : {}),
      ...(options.calendarName !== undefined ? { calendarName: options.calendarName } : {}),
    });

  return {
    id,
    kind: 'ics-export',
    outputPath,
    listCalendarEvents,
    renderCalendar,
    deliver(event: DeliveryEvent, nowMs: number): DeliveryChannelResult {
      const uid = buildUid(event.eventId);
      const occurredAtMs = event.occurredAtMs ?? nowMs;
      let inserted: boolean;

      if (options.store !== undefined) {
        const res = options.store.insertDeliveryFeedIfAbsent({
          channelId: id,
          channelKind: 'ics-export',
          eventId: event.eventId,
          eventType: event.eventType,
          title: event.title,
          body: event.body,
          occurredAtMs,
          scheduledAtMs: event.scheduledAtMs ?? null,
          scheduledEndAtMs: event.scheduledEndAtMs ?? null,
          allDayDate: event.allDayDate ?? null,
          location: event.location ?? null,
          metadata: event.metadata ?? null,
          createdAtMs: nowMs,
        });
        inserted = res.inserted;
      } else {
        inserted = !memoryEvents.has(event.eventId);
        if (inserted) {
          memoryEvents.set(event.eventId, {
            uid,
            summary: event.title,
            description: event.body,
            dtStampMs: occurredAtMs,
            ...(event.scheduledAtMs !== undefined ? { dtStartMs: event.scheduledAtMs } : {}),
            ...(event.scheduledEndAtMs !== undefined ? { dtEndMs: event.scheduledEndAtMs } : {}),
            ...(event.allDayDate !== undefined ? { allDayDate: event.allDayDate } : {}),
            ...(event.location !== undefined ? { location: event.location } : {}),
            categories: event.eventType,
          });
        }
      }

      if (outputPath !== null && (inserted || !fs.existsSync(outputPath))) {
        writeFileAtomic(outputPath, renderCalendar());
      }

      return {
        channelId: id,
        kind: 'ics-export',
        status: inserted ? 'dispatched' : 'deduplicated',
        idempotencyKey: uid,
        referenceId: outputPath ?? uid,
      };
    },
  };
}
