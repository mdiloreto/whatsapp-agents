import type { DatabaseSync } from 'node:sqlite';
import type { Logger } from 'pino';
import { z } from 'zod';
import { sha256Hex } from './security.js';
import type { AgentStore, OutboxTokenRole } from './store.js';
import { AgentSdkError } from './types.js';

export const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;
export type Weekday = (typeof WEEKDAYS)[number];

const JS_DAY_TO_WEEKDAY: readonly Weekday[] = [
  'Sun',
  'Mon',
  'Tue',
  'Wed',
  'Thu',
  'Fri',
  'Sat',
] as const;

export const DEFAULT_SCHEDULER_TICK_INTERVAL_MS = 60_000;

export interface CalendarSlotSpec {
  readonly days: readonly Weekday[];
  readonly hour: number;
  readonly minute: number;
  readonly tz: string;
}

export interface ComputedSlot {
  readonly slotIso: string;
  readonly slotMs: number;
}

interface ZonedParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
}

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function getZonedFormatter(tz: string): Intl.DateTimeFormat {
  let formatter = formatterCache.get(tz);
  if (formatter === undefined) {
    try {
      formatter = new Intl.DateTimeFormat('en-CA', {
        timeZone: tz,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23',
      });
    } catch (err: unknown) {
      throw new AgentSdkError('ERR_VALIDATION', `Invalid IANA timezone '${tz}'`, {
        details: { tz },
        cause: err,
      });
    }
    formatterCache.set(tz, formatter);
  }
  return formatter;
}

function getZonedParts(epochMs: number, tz: string): ZonedParts {
  const formatter = getZonedFormatter(tz);
  const parts = formatter.formatToParts(new Date(epochMs));

  let year = 0;
  let month = 0;
  let day = 0;
  let hour = 0;
  let minute = 0;
  let second = 0;

  for (const part of parts) {
    switch (part.type) {
      case 'year':
        year = Number(part.value);
        break;
      case 'month':
        month = Number(part.value);
        break;
      case 'day':
        day = Number(part.value);
        break;
      case 'hour':
        hour = Number(part.value) % 24;
        break;
      case 'minute':
        minute = Number(part.value);
        break;
      case 'second':
        second = Number(part.value);
        break;
    }
  }

  return { year, month, day, hour, minute, second };
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function pad4(n: number): string {
  return String(n).padStart(4, '0');
}

function formatSlotIso(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  tz: string,
): string {
  return `${pad4(year)}-${pad2(month)}-${pad2(day)}T${pad2(hour)}:${pad2(minute)}@${tz}`;
}

function addCalendarDays(
  year: number,
  month: number,
  day: number,
  deltaDays: number,
): { readonly year: number; readonly month: number; readonly day: number } {
  const d = new Date(Date.UTC(year, month - 1, day + deltaDays));
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
  };
}

function weekdayOfCalendarDate(year: number, month: number, day: number): Weekday {
  const dow = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  const weekday = JS_DAY_TO_WEEKDAY[dow];
  if (weekday === undefined) {
    throw new AgentSdkError('ERR_INTERNAL', `Invalid weekday index: ${dow}`);
  }
  return weekday;
}

/**
 * Converts a wall-clock date/time in an IANA timezone to its exact UTC epoch milliseconds.
 *
 * - Converges across DST offsets via fixed-point iteration.
 * - For ambiguous fall-back wall times, deterministically selects the earlier occurrence.
 * - For non-existent spring-forward gap wall times, selects the post-transition instant.
 */
export function zonedWallTimeToUtcMs(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  tz: string,
): number {
  const targetAsUtc = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  let utcGuess = targetAsUtc;

  for (let i = 0; i < 4; i += 1) {
    const actual = getZonedParts(utcGuess, tz);
    const actualAsUtc = Date.UTC(
      actual.year,
      actual.month - 1,
      actual.day,
      actual.hour,
      actual.minute,
      actual.second,
      0,
    );
    const diff = targetAsUtc - actualAsUtc;
    if (diff === 0) {
      break;
    }
    utcGuess += diff;
  }

  // Handle ambiguous fall-back times: check if 1 hour earlier yields the exact same wall time.
  const earlierCandidate = utcGuess - 3_600_000;
  const earlierParts = getZonedParts(earlierCandidate, tz);
  if (
    earlierParts.year === year &&
    earlierParts.month === month &&
    earlierParts.day === day &&
    earlierParts.hour === hour &&
    earlierParts.minute === minute &&
    earlierParts.second === 0
  ) {
    return earlierCandidate;
  }

  return utcGuess;
}

function validateCalendarSlotSpec(spec: CalendarSlotSpec): void {
  if (spec.days.length === 0) {
    throw new AgentSdkError('ERR_VALIDATION', 'CalendarSlotSpec.days must be non-empty');
  }
  for (const day of spec.days) {
    if (!WEEKDAYS.includes(day)) {
      throw new AgentSdkError('ERR_VALIDATION', `Invalid weekday '${day}' in schedule spec`);
    }
  }
  if (!Number.isInteger(spec.hour) || spec.hour < 0 || spec.hour > 23) {
    throw new AgentSdkError('ERR_VALIDATION', `Invalid hour '${spec.hour}' (expected 0..23)`);
  }
  if (!Number.isInteger(spec.minute) || spec.minute < 0 || spec.minute > 59) {
    throw new AgentSdkError('ERR_VALIDATION', `Invalid minute '${spec.minute}' (expected 0..59)`);
  }
  // Validates IANA timezone eagerly.
  getZonedFormatter(spec.tz);
}

/**
 * Pure function returning the latest calendar slot <= `nowMs` in `spec.tz`.
 */
export function computeLatestDueSlot(spec: CalendarSlotSpec, nowMs: number): ComputedSlot {
  validateCalendarSlotSpec(spec);
  if (!Number.isFinite(nowMs)) {
    throw new AgentSdkError('ERR_VALIDATION', 'nowMs must be a finite epoch timestamp');
  }

  const nowParts = getZonedParts(nowMs, spec.tz);
  const allowedDays = new Set<Weekday>(spec.days);

  for (let delta = 0; delta >= -8; delta -= 1) {
    const candidateDate = addCalendarDays(nowParts.year, nowParts.month, nowParts.day, delta);
    const weekday = weekdayOfCalendarDate(
      candidateDate.year,
      candidateDate.month,
      candidateDate.day,
    );
    if (!allowedDays.has(weekday)) {
      continue;
    }
    const slotMs = zonedWallTimeToUtcMs(
      candidateDate.year,
      candidateDate.month,
      candidateDate.day,
      spec.hour,
      spec.minute,
      spec.tz,
    );
    if (slotMs <= nowMs) {
      return {
        slotIso: formatSlotIso(
          candidateDate.year,
          candidateDate.month,
          candidateDate.day,
          spec.hour,
          spec.minute,
          spec.tz,
        ),
        slotMs,
      };
    }
  }

  throw new AgentSdkError('ERR_INTERNAL', 'Unable to compute latest due slot within 8-day window');
}

/**
 * Pure function returning the next calendar slot strictly > `nowMs` in `spec.tz`.
 */
export function computeNextSlot(spec: CalendarSlotSpec, nowMs: number): ComputedSlot {
  validateCalendarSlotSpec(spec);
  if (!Number.isFinite(nowMs)) {
    throw new AgentSdkError('ERR_VALIDATION', 'nowMs must be a finite epoch timestamp');
  }

  const nowParts = getZonedParts(nowMs, spec.tz);
  const allowedDays = new Set<Weekday>(spec.days);

  for (let delta = 0; delta <= 8; delta += 1) {
    const candidateDate = addCalendarDays(nowParts.year, nowParts.month, nowParts.day, delta);
    const weekday = weekdayOfCalendarDate(
      candidateDate.year,
      candidateDate.month,
      candidateDate.day,
    );
    if (!allowedDays.has(weekday)) {
      continue;
    }
    const slotMs = zonedWallTimeToUtcMs(
      candidateDate.year,
      candidateDate.month,
      candidateDate.day,
      spec.hour,
      spec.minute,
      spec.tz,
    );
    if (slotMs > nowMs) {
      return {
        slotIso: formatSlotIso(
          candidateDate.year,
          candidateDate.month,
          candidateDate.day,
          spec.hour,
          spec.minute,
          spec.tz,
        ),
        slotMs,
      };
    }
  }

  throw new AgentSdkError('ERR_INTERNAL', 'Unable to compute next slot within 8-day window');
}

// ============================================================================
// Schedule & Condition Monitor Definitions
// ============================================================================

export interface ScheduleRenderContext {
  readonly slotIso: string;
  readonly slotMs: number;
  readonly nowMs: number;
  readonly db: DatabaseSync;
}

export interface ScheduleRenderOutput {
  readonly text: string;
  readonly aliasId: string;
  readonly accountId: string;
  readonly idemKeyOverride?: string;
}

export interface ScheduleDefinition {
  readonly id: string;
  readonly spec: CalendarSlotSpec;
  readonly ttlMs: number;
  readonly tokenRole?: OutboxTokenRole;
  readonly render: (ctx: ScheduleRenderContext) => ScheduleRenderOutput | null;
}

export interface ConditionMonitorCheckContext {
  readonly nowMs: number;
  readonly db: DatabaseSync;
}

export interface ConditionMonitorAlert {
  readonly incidentKey: string;
  readonly text: string;
  readonly accountId: string;
  readonly aliasId: string;
  readonly idemKeyOverride?: string;
}

export interface ConditionMonitorDefinition {
  readonly id: string;
  readonly tokenRole?: OutboxTokenRole;
  readonly check: (ctx: ConditionMonitorCheckContext) => ConditionMonitorAlert | null;
}

export function defineSchedule(def: ScheduleDefinition): ScheduleDefinition {
  if (def.id.trim().length === 0) {
    throw new AgentSdkError('ERR_VALIDATION', 'Schedule id must be non-empty');
  }
  validateCalendarSlotSpec(def.spec);
  if (!Number.isFinite(def.ttlMs) || def.ttlMs < 0) {
    throw new AgentSdkError('ERR_VALIDATION', 'Schedule ttlMs must be a non-negative finite number');
  }
  return def;
}

export function defineConditionMonitor(
  def: ConditionMonitorDefinition,
): ConditionMonitorDefinition {
  if (def.id.trim().length === 0) {
    throw new AgentSdkError('ERR_VALIDATION', 'Condition monitor id must be non-empty');
  }
  return def;
}

// ============================================================================
// Schedule Status Schema (auto-registered `schedule_status` MCP tool)
// ============================================================================

export const ScheduleLastRunViewSchema = z.strictObject({
  slotIso: z.string().min(1),
  status: z.enum(['queued', 'expired', 'skipped', 'error']),
  outboxIdemKey: z.string().min(1).nullable(),
  error: z.string().nullable(),
  recordedAt: z.string().min(1),
});

export const ScheduleStatusEntrySchema = z.strictObject({
  id: z.string().min(1),
  tz: z.string().min(1),
  nextSlotIso: z.string().min(1),
  nextSlotAt: z.string().min(1),
  lastRun: ScheduleLastRunViewSchema.nullable(),
  expiredRunCount: z.number().int().min(0),
  queuedRunCount: z.number().int().min(0),
  skippedRunCount: z.number().int().min(0),
  errorRunCount: z.number().int().min(0),
});

export const ConditionMonitorStatusEntrySchema = z.strictObject({
  monitorId: z.string().min(1),
  incidentKey: z.string().min(1),
  status: z.enum(['fired', 'resolved', 'error']),
  outboxIdemKey: z.string().min(1).nullable(),
  recordedAt: z.string().min(1),
});

export const ScheduleStatusOutputSchema = z.strictObject({
  agentId: z.string().min(1),
  checkedAt: z.string().min(1),
  schedules: z.array(ScheduleStatusEntrySchema),
  recentConditionMonitors: z.array(ConditionMonitorStatusEntrySchema),
  alerts: z.strictObject({
    blockedMandateCount: z.number().int().min(0),
    cursorExpired: z.boolean(),
    pendingOutboxCount: z.number().int().min(0),
  }),
});
export type ScheduleStatusOutput = z.infer<typeof ScheduleStatusOutputSchema>;

export interface AgentSchedulerOptions {
  readonly agentId: string;
  readonly store: AgentStore;
  readonly schedules?: readonly ScheduleDefinition[];
  readonly conditionMonitors?: readonly ConditionMonitorDefinition[];
  readonly tickIntervalMs?: number;
  readonly nowMs?: () => number;
  readonly logger?: Logger;
}

export interface SchedulerTickSummary {
  readonly queuedSchedules: number;
  readonly expiredSchedules: number;
  readonly skippedSchedules: number;
  readonly erroredSchedules: number;
  readonly firedMonitors: number;
  readonly erroredMonitors: number;
}

export interface AgentScheduler {
  defineSchedule(def: ScheduleDefinition): void;
  defineConditionMonitor(def: ConditionMonitorDefinition): void;
  tickOnce(overrideNowMs?: number): SchedulerTickSummary;
  getScheduleStatus(overrideNowMs?: number): ScheduleStatusOutput;
  start(): void;
  stop(): void;
  isRunning(): boolean;
}

export function buildScheduleStatusFromStore(
  agentId: string,
  store: AgentStore,
  schedules: readonly ScheduleDefinition[],
  now: number,
): ScheduleStatusOutput {
  const scheduleEntries = schedules.map((schedule) => {
    const nextSlot = computeNextSlot(schedule.spec, now);
    const summary = store.getScheduleRunSummary(schedule.id);
    return {
      id: schedule.id,
      tz: schedule.spec.tz,
      nextSlotIso: nextSlot.slotIso,
      nextSlotAt: new Date(nextSlot.slotMs).toISOString(),
      lastRun:
        summary.lastRun !== null
          ? {
              slotIso: summary.lastRun.slotIso,
              status: summary.lastRun.status,
              outboxIdemKey: summary.lastRun.outboxIdemKey,
              error: summary.lastRun.error,
              recordedAt: new Date(summary.lastRun.recordedAtMs).toISOString(),
            }
          : null,
      expiredRunCount: summary.expiredCount,
      queuedRunCount: summary.queuedCount,
      skippedRunCount: summary.skippedCount,
      errorRunCount: summary.errorCount,
    };
  });

  const recentMonitors = store.listRecentConditionMonitors(20).map((row) => ({
    monitorId: row.monitorId,
    incidentKey: row.incidentKey,
    status: row.status,
    outboxIdemKey: row.outboxIdemKey,
    recordedAt: new Date(row.recordedAtMs).toISOString(),
  }));

  return {
    agentId,
    checkedAt: new Date(now).toISOString(),
    schedules: scheduleEntries,
    recentConditionMonitors: recentMonitors,
    alerts: {
      blockedMandateCount: store.countOutboxByStatus('blocked_mandate'),
      cursorExpired: store.hasAnyCursorExpired(),
      pendingOutboxCount: store.countOutboxByStatus('pending'),
    },
  };
}

export function createAgentScheduler(options: AgentSchedulerOptions): AgentScheduler {
  const { agentId, store, logger } = options;
  const tickIntervalMs = options.tickIntervalMs ?? DEFAULT_SCHEDULER_TICK_INTERVAL_MS;
  const nowMs = options.nowMs ?? (() => Date.now());

  const schedules: ScheduleDefinition[] = [];
  const scheduleIds = new Set<string>();
  const conditionMonitors: ConditionMonitorDefinition[] = [];
  const monitorIds = new Set<string>();

  function registerSchedule(def: ScheduleDefinition): void {
    const validated = defineSchedule(def);
    if (scheduleIds.has(validated.id)) {
      throw new AgentSdkError('ERR_VALIDATION', `Duplicate schedule id '${validated.id}'`);
    }
    scheduleIds.add(validated.id);
    schedules.push(validated);
  }

  function registerConditionMonitor(def: ConditionMonitorDefinition): void {
    const validated = defineConditionMonitor(def);
    if (monitorIds.has(validated.id)) {
      throw new AgentSdkError(
        'ERR_VALIDATION',
        `Duplicate condition monitor id '${validated.id}'`,
      );
    }
    monitorIds.add(validated.id);
    conditionMonitors.push(validated);
  }

  for (const s of options.schedules ?? []) {
    registerSchedule(s);
  }
  for (const m of options.conditionMonitors ?? []) {
    registerConditionMonitor(m);
  }

  let timer: ReturnType<typeof setInterval> | null = null;

  function tickOnce(overrideNowMs?: number): SchedulerTickSummary {
    const now = overrideNowMs ?? nowMs();
    let queuedSchedules = 0;
    let expiredSchedules = 0;
    let skippedSchedules = 0;
    let erroredSchedules = 0;
    let firedMonitors = 0;
    let erroredMonitors = 0;

    for (const schedule of schedules) {
      const slot = computeLatestDueSlot(schedule.spec, now);
      const tokenRole: OutboxTokenRole = schedule.tokenRole ?? 'proactive_send_only';

      const outcome = store.inTransaction(
        (): 'noop' | 'queued' | 'expired' | 'skipped' | 'error' => {
          const existing = store.getScheduleRun(schedule.id, slot.slotIso);
          if (existing !== null) {
            return 'noop';
          }

          if (now > slot.slotMs + schedule.ttlMs) {
            store.insertScheduleRunIfAbsent({
              scheduleId: schedule.id,
              slotIso: slot.slotIso,
              status: 'expired',
              recordedAtMs: now,
            });
            return 'expired';
          }

          try {
            // Run render inside a nested savepoint so if it throws, any partial DB writes roll back
            // while we still durably record status='error' in sdk_schedule_runs.
            const output = store.inTransaction(() =>
              schedule.render({
                slotIso: slot.slotIso,
                slotMs: slot.slotMs,
                nowMs: now,
                db: store.db,
              }),
            );

            if (output === null) {
              store.insertScheduleRunIfAbsent({
                scheduleId: schedule.id,
                slotIso: slot.slotIso,
                status: 'skipped',
                recordedAtMs: now,
              });
              return 'skipped';
            }

            const idemKey =
              output.idemKeyOverride ?? sha256Hex(`${agentId}:${schedule.id}:${slot.slotIso}`);
            store.enqueueOutbox({
              idemKey,
              accountId: output.accountId,
              aliasId: output.aliasId,
              text: output.text,
              tokenRole,
              nowMs: now,
            });
            store.insertScheduleRunIfAbsent({
              scheduleId: schedule.id,
              slotIso: slot.slotIso,
              status: 'queued',
              outboxIdemKey: idemKey,
              recordedAtMs: now,
            });
            return 'queued';
          } catch (err: unknown) {
            const errorMsg = err instanceof Error ? err.message : String(err);
            store.insertScheduleRunIfAbsent({
              scheduleId: schedule.id,
              slotIso: slot.slotIso,
              status: 'error',
              error: errorMsg,
              recordedAtMs: now,
            });
            logger?.error(
              {
                event: 'scheduler_render_error',
                agentId,
                scheduleId: schedule.id,
                slotIso: slot.slotIso,
                error: errorMsg,
              },
              'Scheduled render threw an error',
            );
            return 'error';
          }
        },
      );

      switch (outcome) {
        case 'queued':
          queuedSchedules += 1;
          break;
        case 'expired':
          expiredSchedules += 1;
          logger?.info(
            { event: 'scheduler_slot_expired', agentId, scheduleId: schedule.id, slotIso: slot.slotIso },
            'Scheduled slot exceeded TTL and was marked expired without enqueuing backlog',
          );
          break;
        case 'skipped':
          skippedSchedules += 1;
          break;
        case 'error':
          erroredSchedules += 1;
          break;
        case 'noop':
          break;
      }
    }

    for (const monitor of conditionMonitors) {
      const tokenRole: OutboxTokenRole = monitor.tokenRole ?? 'proactive_send_only';
      try {
        const fired = store.inTransaction((): boolean => {
          const alert = monitor.check({ nowMs: now, db: store.db });
          if (alert === null) {
            return false;
          }
          const idemKey =
            alert.idemKeyOverride ??
            sha256Hex(`${agentId}:monitor:${monitor.id}:${alert.incidentKey}`);
          const inserted = store.insertConditionMonitorIfAbsent({
            monitorId: monitor.id,
            incidentKey: alert.incidentKey,
            status: 'fired',
            outboxIdemKey: idemKey,
            recordedAtMs: now,
          });
          if (!inserted) {
            return false;
          }
          store.enqueueOutbox({
            idemKey,
            accountId: alert.accountId,
            aliasId: alert.aliasId,
            text: alert.text,
            tokenRole,
            nowMs: now,
          });
          return true;
        });

        if (fired) {
          firedMonitors += 1;
        }
      } catch (err: unknown) {
        erroredMonitors += 1;
        logger?.error(
          {
            event: 'condition_monitor_error',
            agentId,
            monitorId: monitor.id,
            error: err instanceof Error ? err.message : String(err),
          },
          'Condition monitor check threw an error',
        );
      }
    }

    return {
      queuedSchedules,
      expiredSchedules,
      skippedSchedules,
      erroredSchedules,
      firedMonitors,
      erroredMonitors,
    };
  }

  return {
    defineSchedule: registerSchedule,
    defineConditionMonitor: registerConditionMonitor,
    tickOnce,
    getScheduleStatus(overrideNowMs?: number): ScheduleStatusOutput {
      return buildScheduleStatusFromStore(agentId, store, schedules, overrideNowMs ?? nowMs());
    },
    start(): void {
      if (timer !== null) {
        return;
      }
      // Startup evaluation immediately catches due slots within TTL or expires stale slots.
      tickOnce();
      timer = setInterval(() => {
        tickOnce();
      }, tickIntervalMs);
    },
    stop(): void {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    },
    isRunning(): boolean {
      return timer !== null;
    },
  };
}
