import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AccountRoleSchema,
  AgentSdkError,
  createBotDmDeliveryChannel,
  createBotGroupDeliveryChannel,
  createDashboardDeliveryChannel,
  createDeliveryDispatcher,
  createIcsExportDeliveryChannel,
  createMcpPullDeliveryChannel,
  DEFAULT_ACCOUNT_ROLE,
  DEFAULT_PERSONAL_HUMAN_PACING,
  escapeIcsText,
  foldIcsLine,
  formatIcsUtcDateTime,
  normalizeAccountRole,
  openAgentStore,
  renderIcsCalendar,
  validateAccountRolePolicy,
  type AgentStore,
  type DeliveryEvent,
} from '../src/index.js';

describe('packages/sdk — formal bot vs personal account-role policy', () => {
  it('defaults to bot role and validates bot channels cleanly with zero warnings', () => {
    expect(DEFAULT_ACCOUNT_ROLE).toBe('bot');
    expect(AccountRoleSchema.parse('bot')).toBe('bot');
    expect(AccountRoleSchema.parse('personal')).toBe('personal');
    expect(AccountRoleSchema.safeParse('admin').success).toBe(false);
    expect(normalizeAccountRole()).toBe('bot');
    expect(normalizeAccountRole(null)).toBe('bot');
    expect(normalizeAccountRole('personal')).toBe('personal');

    const res = validateAccountRolePolicy({
      accountId: 'acct-bot',
      usage: 'digest',
      aliasIds: ['alias-savings-group'],
    });
    expect(res.role).toBe('bot');
    expect(res.allowed).toBe(true);
    expect(res.humanPacing).toBeNull();
    expect(res.warnings).toEqual([]);
    expect(res.guidance).toEqual([]);
  });

  it('rejects recurring digest/notification/group channel on a personal account without explicit override', () => {
    for (const usage of ['digest', 'recurring_notification', 'group_channel'] as const) {
      try {
        validateAccountRolePolicy({
          accountId: 'acct-personal',
          role: 'personal',
          usage,
          aliasIds: ['alias-group-1'],
        });
        expect.unreachable(`Expected ERR_PERSONAL_ACCOUNT_POLICY for ${usage}`);
      } catch (err: unknown) {
        expect(err).toBeInstanceOf(AgentSdkError);
        const sdkErr = err as AgentSdkError;
        expect(sdkErr.code).toBe('ERR_PERSONAL_ACCOUNT_POLICY');
        expect(sdkErr.message).toContain("dedicated 'bot' account");
        expect(sdkErr.details).toMatchObject({
          accountId: 'acct-personal',
          role: 'personal',
          usage,
          recommendedRole: 'bot',
        });
      }
    }
  });

  it('allows recurring digest on personal account only with allowPersonalRecurringOverride=true and emits warnings + human pacing', () => {
    const res = validateAccountRolePolicy({
      accountId: 'acct-personal',
      role: 'personal',
      usage: 'digest',
      aliasIds: ['alias-group-1'],
      allowPersonalRecurringOverride: true,
    });
    expect(res.allowed).toBe(true);
    expect(res.role).toBe('personal');
    expect(res.humanPacing).toEqual(DEFAULT_PERSONAL_HUMAN_PACING);
    expect(res.warnings.map((w) => w.code)).toContain('PERSONAL_RECURRING_OVERRIDE_ACTIVE');
    expect(res.warnings.map((w) => w.code)).toContain('PERSONAL_ACCOUNT_HUMAN_PACING_REQUIRED');
    expect(res.guidance.length).toBeGreaterThan(0);
  });

  it('enforces single-alias scoping, opt-in, temporary mandate, and human pacing for personal interactive/negotiation tasks', () => {
    // Missing aliasIds -> fails closed
    expect(() =>
      validateAccountRolePolicy({
        accountId: 'acct-personal',
        role: 'personal',
        usage: 'negotiation',
      }),
    ).toThrow(expect.objectContaining({ code: 'ERR_PERSONAL_ACCOUNT_POLICY' }));

    // Multiple aliases without override -> fails closed
    expect(() =>
      validateAccountRolePolicy({
        accountId: 'acct-personal',
        role: 'personal',
        usage: 'negotiation',
        aliasIds: ['alias-provider-a', 'alias-provider-b'],
      }),
    ).toThrow(expect.objectContaining({ code: 'ERR_PERSONAL_ACCOUNT_POLICY' }));

    // Unsafe pacing (too fast or too many messages/hour) -> fails closed
    expect(() =>
      validateAccountRolePolicy({
        accountId: 'acct-personal',
        role: 'personal',
        usage: 'negotiation',
        aliasIds: ['alias-provider-a'],
        humanPacing: { minDelayBetweenMessagesMs: 500, maxMessagesPerHour: 5 },
      }),
    ).toThrow(expect.objectContaining({ code: 'ERR_PERSONAL_ACCOUNT_POLICY' }));

    expect(() =>
      validateAccountRolePolicy({
        accountId: 'acct-personal',
        role: 'personal',
        usage: 'interactive',
        aliasIds: ['alias-provider-a'],
        humanPacing: { minDelayBetweenMessagesMs: 10_000, maxMessagesPerHour: 50 },
      }),
    ).toThrow(expect.objectContaining({ code: 'ERR_PERSONAL_ACCOUNT_POLICY' }));

    // Explicit opt-in false or unverified temporary mandate -> fails closed
    expect(() =>
      validateAccountRolePolicy({
        accountId: 'acct-personal',
        role: 'personal',
        usage: 'negotiation',
        aliasIds: ['alias-provider-a'],
        personalAccountOptIn: false,
      }),
    ).toThrow(expect.objectContaining({ code: 'ERR_PERSONAL_ACCOUNT_POLICY' }));

    expect(() =>
      validateAccountRolePolicy({
        accountId: 'acct-personal',
        role: 'personal',
        usage: 'negotiation',
        aliasIds: ['alias-provider-a'],
        temporaryMandateVerified: false,
      }),
    ).toThrow(expect.objectContaining({ code: 'ERR_PERSONAL_ACCOUNT_POLICY' }));

    // Single alias + valid pacing + temporary mandate -> allowed with structured warnings & guidance
    const ok = validateAccountRolePolicy({
      accountId: 'acct-personal',
      role: 'personal',
      usage: 'negotiation',
      aliasIds: ['alias-provider-a'],
      personalAccountOptIn: true,
      temporaryMandateVerified: true,
      humanPacing: { minDelayBetweenMessagesMs: 20_000, maxMessagesPerHour: 4 },
    });
    expect(ok.allowed).toBe(true);
    expect(ok.humanPacing).toEqual({
      minDelayBetweenMessagesMs: 20_000,
      maxMessagesPerHour: 4,
    });
    expect(ok.warnings.some((w) => w.code === 'PERSONAL_ACCOUNT_HUMAN_PACING_REQUIRED')).toBe(true);
    expect(ok.guidance.some((g) => g.includes('20000ms'))).toBe(true);
  });
});

describe('packages/sdk — pluggable output delivery channels & RFC 5545 ICS export', () => {
  const openStores: AgentStore[] = [];
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const s of openStores.splice(0)) {
      s.close();
    }
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects creating bot-group or bot-dm channels on personal accounts without explicit override', () => {
    const store = openAgentStore({ dbPath: ':memory:' });
    openStores.push(store);

    expect(() =>
      createBotGroupDeliveryChannel({
        agentId: 'cost-saver',
        store,
        accountId: 'acct-personal',
        aliasId: 'alias-savings-group',
        accountRole: 'personal',
      }),
    ).toThrow(expect.objectContaining({ code: 'ERR_PERSONAL_ACCOUNT_POLICY' }));

    expect(() =>
      createBotDmDeliveryChannel({
        agentId: 'cost-saver',
        store,
        accountId: 'acct-personal',
        aliasId: 'alias-owner-dm',
        accountRole: 'personal',
      }),
    ).toThrow(expect.objectContaining({ code: 'ERR_PERSONAL_ACCOUNT_POLICY' }));
  });

  it('dispatches one domain event across bot-group, bot-dm, mcp-pull, dashboard, and ics-export idempotently', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-sdk-delivery-'));
    tempDirs.push(dir);
    const icsPath = path.join(dir, 'reminders.ics');

    const store = openAgentStore({ dbPath: ':memory:' });
    openStores.push(store);

    const botGroup = createBotGroupDeliveryChannel({
      agentId: 'cost-saver',
      store,
      accountId: 'acct-bot',
      aliasId: 'alias-savings-group',
      accountRole: 'bot',
    });
    const botDm = createBotDmDeliveryChannel({
      agentId: 'cost-saver',
      store,
      accountId: 'acct-bot',
      aliasId: 'alias-owner-dm',
      accountRole: 'bot',
    });
    const mcpPull = createMcpPullDeliveryChannel({ store });
    const dashboard = createDashboardDeliveryChannel({ store });
    const icsExport = createIcsExportDeliveryChannel({
      agentId: 'cost-saver',
      store,
      outputPath: icsPath,
      calendarName: 'Savings Reminders',
    });

    const dispatcher = createDeliveryDispatcher({
      channels: [botGroup, botDm, mcpPull, dashboard, icsExport],
    });

    const event: DeliveryEvent = {
      eventId: 'expiry:fiber-internet:2026-12-20',
      eventType: 'expiry_reminder',
      title: 'Fiber Internet promo expires in 7 days',
      body: 'Current 40% discount ends on Dec 20.\nContact provider retention to renew; avoid list-price jump, save $25/mo.',
      occurredAtMs: Date.parse('2026-12-13T12:00:00.000Z'),
      scheduledAtMs: Date.parse('2026-12-20T14:00:00.000Z'),
      scheduledEndAtMs: Date.parse('2026-12-20T14:30:00.000Z'),
      location: 'FiberCo Support',
      metadata: { provider: 'fiberco', monthlySavingsUsd: 25 },
    };

    const first = await dispatcher.dispatch(event, Date.parse('2026-12-13T12:00:00.000Z'));
    expect(first.dispatchedCount).toBe(5);
    expect(first.deduplicatedCount).toBe(0);
    expect(first.errorCount).toBe(0);

    // Outbox contains ONLY bot-group and bot-dm rows (2 rows) — mcp-pull/dashboard/ics produce ZERO push messages!
    const pendingOutbox = store.listPendingOutbox();
    expect(pendingOutbox).toHaveLength(2);
    expect(pendingOutbox.map((r) => r.aliasId)).toEqual(['alias-savings-group', 'alias-owner-dm']);
    expect(pendingOutbox.every((r) => r.tokenRole === 'proactive_send_only')).toBe(true);

    // mcp-pull feed stores the event for pull-only Domain MCP consumption
    const pullEvents = mcpPull.listEvents();
    expect(pullEvents).toHaveLength(1);
    expect(pullEvents[0]?.eventId).toBe(event.eventId);
    expect(pullEvents[0]?.metadata).toEqual({ provider: 'fiberco', monthlySavingsUsd: 25 });

    // dashboard feed persists structured entries and supports markRead
    expect(dashboard.listEntries({ unreadOnly: true })).toHaveLength(1);
    expect(dashboard.markRead(event.eventId, Date.parse('2026-12-13T13:00:00.000Z'))).toBe(true);
    expect(dashboard.listEntries({ unreadOnly: true })).toHaveLength(0);
    expect(dashboard.getEntry(event.eventId)?.readAtMs).toBe(
      Date.parse('2026-12-13T13:00:00.000Z'),
    );

    // ics-export writes deterministic RFC 5545 calendar file
    expect(fs.existsSync(icsPath)).toBe(true);
    const fileContent = fs.readFileSync(icsPath, 'utf8');
    expect(fileContent).toBe(icsExport.renderCalendar());
    expect(fileContent).toContain('BEGIN:VCALENDAR\r\n');
    expect(fileContent).toContain('VERSION:2.0\r\n');
    expect(fileContent).toContain('X-WR-CALNAME:Savings Reminders\r\n');
    expect(fileContent).toContain('BEGIN:VEVENT\r\n');
    expect(fileContent).toContain('DTSTAMP:20261213T120000Z\r\n');
    expect(fileContent).toContain('DTSTART:20261220T140000Z\r\n');
    expect(fileContent).toContain('DTEND:20261220T143000Z\r\n');
    expect(fileContent).toContain('LOCATION:FiberCo Support\r\n');
    expect(fileContent).toContain('END:VEVENT\r\nEND:VCALENDAR\r\n');

    // Re-dispatching the exact same event is 100% idempotent across all 5 channels
    const second = await dispatcher.dispatch(event, Date.parse('2026-12-13T12:05:00.000Z'));
    expect(second.dispatchedCount).toBe(0);
    expect(second.deduplicatedCount).toBe(5);
    expect(second.errorCount).toBe(0);
    expect(store.listPendingOutbox()).toHaveLength(2);
    expect(mcpPull.listEvents()).toHaveLength(1);
    expect(dashboard.listEntries()).toHaveLength(1);
  });

  it('enforces RFC 5545 escaping, CRLF endings, 75-octet UTF-8 folding, and all-day DATE values', () => {
    expect(escapeIcsText('a\\b;c,d\ne\r\nf')).toBe('a\\\\b\\;c\\,d\\ne\\nf');
    expect(formatIcsUtcDateTime(Date.parse('2026-12-20T09:05:03.000Z'))).toBe('20261220T090503Z');

    // Fold a long line containing multi-byte UTF-8 emoji without breaking code points or exceeding 75 octets
    const longLine = `DESCRIPTION:${'📅Renewal '.repeat(15)}`;
    const folded = foldIcsLine(longLine);
    const physicalLines = folded.split('\r\n');
    expect(physicalLines.length).toBeGreaterThan(1);
    for (let i = 0; i < physicalLines.length; i += 1) {
      const segment = physicalLines[i] ?? '';
      expect(Buffer.byteLength(segment, 'utf8')).toBeLessThanOrEqual(75);
      expect(segment.isWellFormed()).toBe(true);
      if (i > 0) {
        expect(segment.startsWith(' ')).toBe(true);
      }
    }

    // Unfolding (removing CRLF + single space) must reconstruct the original logical line identically
    expect(folded.replace(/\r\n /g, '')).toBe(longLine);

    const ics = renderIcsCalendar([
      {
        uid: 'evt-all-day@whatsapp-agents.local',
        summary: 'Renew plan, check terms; verify \\ rebate',
        description: 'Line 1\nLine 2 with emoji 🔔 and long detail '.repeat(4),
        dtStampMs: Date.parse('2026-12-01T00:00:00.000Z'),
        allDayDate: '2026-12-31',
        categories: 'expiry_reminder',
      },
    ]);

    // Every line terminator must be CRLF (zero bare LF)
    expect(ics.endsWith('\r\n')).toBe(true);
    expect(ics.replace(/\r\n/g, '')).not.toContain('\n');
    expect(ics).toContain('DTSTART;VALUE=DATE:20261231\r\n');

    const unfolded = ics.replace(/\r\n /g, '');
    expect(unfolded).toContain('SUMMARY:Renew plan\\, check terms\\; verify \\\\ rebate\r\n');
    for (const rawLine of ics.slice(0, -2).split('\r\n')) {
      expect(Buffer.byteLength(rawLine, 'utf8')).toBeLessThanOrEqual(75);
    }
  });
});
