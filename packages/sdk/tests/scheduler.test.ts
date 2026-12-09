import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  computeLatestDueSlot,
  computeNextSlot,
  createAgentScheduler,
  createOutboxSender,
  defineConditionMonitor,
  defineSchedule,
  openAgentStore,
  sha256Hex,
  type AgentStore,
  type CalendarSlotSpec,
  type GatewayMcpClient,
} from '../src/index.js';

const BA_TZ = 'America/Argentina/Buenos_Aires';
const NY_TZ = 'America/New_York';
const TOKYO_TZ = 'Asia/Tokyo';

describe('packages/sdk — IANA calendar-slot scheduler & condition monitors', () => {
  const openStores: AgentStore[] = [];

  function createMemStore(): AgentStore {
    const store = openAgentStore({ dbPath: ':memory:' });
    openStores.push(store);
    return store;
  }

  afterEach(() => {
    for (const s of openStores.splice(0)) {
      s.close();
    }
  });

  describe('IANA timezone slot math (host-TZ independent)', () => {
    it('computes Mon 08:00 America/Argentina/Buenos_Aires (UTC-3) across week and midnight boundaries', () => {
      const spec: CalendarSlotSpec = {
        days: ['Mon'],
        hour: 8,
        minute: 0,
        tz: BA_TZ,
      };

      const sundayLateBa = Date.parse('2026-12-07T02:30:00.000Z');
      const dueSunday = computeLatestDueSlot(spec, sundayLateBa);
      expect(dueSunday.slotIso).toBe(`2026-11-30T08:00@${BA_TZ}`);
      expect(new Date(dueSunday.slotMs).toISOString()).toBe('2026-11-30T11:00:00.000Z');

      const nextFromSunday = computeNextSlot(spec, sundayLateBa);
      expect(nextFromSunday.slotIso).toBe(`2026-12-07T08:00@${BA_TZ}`);
      expect(new Date(nextFromSunday.slotMs).toISOString()).toBe('2026-12-07T11:00:00.000Z');

      const exactMon = Date.parse('2026-12-07T11:00:00.000Z');
      expect(computeLatestDueSlot(spec, exactMon).slotIso).toBe(`2026-12-07T08:00@${BA_TZ}`);
      expect(computeNextSlot(spec, exactMon).slotIso).toBe(`2026-12-14T08:00@${BA_TZ}`);
    });

    it('computes Mon/Wed/Fri 09:00 and Daily 18:00 in America/Argentina/Buenos_Aires', () => {
      const mwfSpec: CalendarSlotSpec = {
        days: ['Mon', 'Wed', 'Fri'],
        hour: 9,
        minute: 0,
        tz: BA_TZ,
      };

      const thursdayBa = Date.parse('2026-12-03T13:00:00.000Z');
      expect(computeLatestDueSlot(mwfSpec, thursdayBa).slotIso).toBe(`2026-12-02T09:00@${BA_TZ}`);
      expect(computeNextSlot(mwfSpec, thursdayBa).slotIso).toBe(`2026-12-04T09:00@${BA_TZ}`);

      const daily18Spec: CalendarSlotSpec = {
        days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
        hour: 18,
        minute: 0,
        tz: BA_TZ,
      };

      const beforeDigest = Date.parse('2026-12-04T20:59:00.000Z');
      expect(computeLatestDueSlot(daily18Spec, beforeDigest).slotIso).toBe(
        `2026-12-03T18:00@${BA_TZ}`,
      );
      expect(computeNextSlot(daily18Spec, beforeDigest).slotIso).toBe(
        `2026-12-04T18:00@${BA_TZ}`,
      );

      const afterDigest = Date.parse('2026-12-04T21:05:00.000Z');
      expect(computeLatestDueSlot(daily18Spec, afterDigest).slotIso).toBe(
        `2026-12-04T18:00@${BA_TZ}`,
      );
      expect(computeNextSlot(daily18Spec, afterDigest).slotIso).toBe(
        `2026-12-05T18:00@${BA_TZ}`,
      );
    });

    it('handles DST transitions (America/New_York) and positive UTC offsets (Asia/Tokyo)', () => {
      const nyDaily9: CalendarSlotSpec = {
        days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
        hour: 9,
        minute: 0,
        tz: NY_TZ,
      };
      const satEst = Date.parse('2026-03-07T15:00:00.000Z');
      const satSlot = computeLatestDueSlot(nyDaily9, satEst);
      expect(satSlot.slotIso).toBe(`2026-03-07T09:00@${NY_TZ}`);
      expect(new Date(satSlot.slotMs).toISOString()).toBe('2026-03-07T14:00:00.000Z');

      const sunSlot = computeNextSlot(nyDaily9, satEst);
      expect(sunSlot.slotIso).toBe(`2026-03-08T09:00@${NY_TZ}`);
      expect(new Date(sunSlot.slotMs).toISOString()).toBe('2026-03-08T13:00:00.000Z');

      const satEdt = Date.parse('2026-10-31T14:00:00.000Z');
      const sunEstNext = computeNextSlot(nyDaily9, satEdt);
      expect(sunEstNext.slotIso).toBe(`2026-11-01T09:00@${NY_TZ}`);
      expect(new Date(sunEstNext.slotMs).toISOString()).toBe('2026-11-01T14:00:00.000Z');

      const tokyoMidnight: CalendarSlotSpec = {
        days: ['Sat'],
        hour: 0,
        minute: 30,
        tz: TOKYO_TZ,
      };
      const tokyoDue = computeLatestDueSlot(tokyoMidnight, Date.parse('2026-12-04T16:00:00.000Z'));
      expect(tokyoDue.slotIso).toBe(`2026-12-05T00:30@${TOKYO_TZ}`);
      expect(new Date(tokyoDue.slotMs).toISOString()).toBe('2026-12-04T15:30:00.000Z');
    });
  });

  describe('TTL expiry, single-TX schedule dedupe, condition monitors & proactive_send_only routing', () => {
    it('expires overdue slots after multi-day laptop sleep without calling render or enqueuing backlog', () => {
      const store = createMemStore();
      const render = vi.fn().mockReturnValue({
        accountId: 'acct-bot',
        aliasId: 'alias-reminders',
        text: 'Weekly agenda',
      });

      const scheduler = createAgentScheduler({
        agentId: 'reminder-agent',
        store,
        schedules: [
          defineSchedule({
            id: 'weekly_agenda',
            spec: { days: ['Mon'], hour: 8, minute: 0, tz: BA_TZ },
            ttlMs: 6 * 60 * 60 * 1000,
            render,
          }),
        ],
      });

      const wakeMs = Date.parse('2026-12-03T14:00:00.000Z');
      const tick1 = scheduler.tickOnce(wakeMs);
      expect(tick1.expiredSchedules).toBe(1);
      expect(tick1.queuedSchedules).toBe(0);
      expect(render).not.toHaveBeenCalled();
      expect(store.listPendingOutbox()).toHaveLength(0);

      const run = store.getScheduleRun('weekly_agenda', `2026-11-30T08:00@${BA_TZ}`);
      expect(run?.status).toBe('expired');

      const tick2 = scheduler.tickOnce(wakeMs + 60_000);
      expect(tick2.expiredSchedules).toBe(0);
      expect(tick2.queuedSchedules).toBe(0);

      const status = scheduler.getScheduleStatus(wakeMs + 60_000);
      expect(status.schedules[0]?.expiredRunCount).toBe(1);
      expect(status.schedules[0]?.lastRun?.status).toBe('expired');
      expect(status.schedules[0]?.nextSlotIso).toBe(`2026-12-07T08:00@${BA_TZ}`);
    });

    it('dedupes scheduled slots atomically and routes proactive messages strictly via proactive_send_only client', async () => {
      const store = createMemStore();
      const slotIso = `2026-12-04T18:00@${BA_TZ}`;
      const expectedIdemKey = sha256Hex(`digest-agent:daily_digest:${slotIso}`);

      const scheduler = createAgentScheduler({
        agentId: 'digest-agent',
        store,
        schedules: [
          defineSchedule({
            id: 'daily_digest',
            spec: {
              days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
              hour: 18,
              minute: 0,
              tz: BA_TZ,
            },
            ttlMs: 3 * 60 * 60 * 1000,
            render: (ctx) => ({
              accountId: 'acct-bot',
              aliasId: 'alias-alerts-group',
              text: `Digest for ${ctx.slotIso}`,
            }),
          }),
        ],
      });

      const now = Date.parse('2026-12-04T21:10:00.000Z');
      const tick1 = scheduler.tickOnce(now);
      expect(tick1.queuedSchedules).toBe(1);

      const tick2 = scheduler.tickOnce(now + 60_000);
      expect(tick2.queuedSchedules).toBe(0);

      const pending = store.listPendingOutbox();
      expect(pending).toHaveLength(1);
      expect(pending[0]?.idemKey).toBe(expectedIdemKey);
      expect(pending[0]?.tokenRole).toBe('proactive_send_only');

      const reactiveSend = vi.fn();
      const proactiveSend = vi.fn().mockResolvedValue({
        outboxId: 'gw-ob-digest',
        status: 'queued',
        messageId: 'gw-msg-digest',
        replayed: false,
      });

      const fakeBase = {
        listAccounts: vi.fn(),
        listAliases: vi.fn(),
        listMessages: vi.fn(),
        waitMessages: vi.fn(),
        replyMenu: vi.fn(),
        downloadMedia: vi.fn(),
        listMandates: vi.fn(),
        getOutboxStatus: vi.fn(),
      } as unknown as GatewayMcpClient;

      const sender = createOutboxSender({
        store,
        reactiveClient: { ...fakeBase, sendText: reactiveSend },
        proactiveClient: { ...fakeBase, sendText: proactiveSend },
      });

      const flush = await sender.flushOnce();
      expect(flush.sentCount).toBe(1);
      expect(reactiveSend).not.toHaveBeenCalled();
      expect(proactiveSend).toHaveBeenCalledTimes(1);
    });

    it('fires condition monitors strictly once per incidentKey and surfaces them in schedule_status', () => {
      const store = createMemStore();
      let currentIncident: string | null = 'outage:2026-12-04T12:00Z';

      const scheduler = createAgentScheduler({
        agentId: 'monitor-agent',
        store,
        conditionMonitors: [
          defineConditionMonitor({
            id: 'auth_health_monitor',
            check: () =>
              currentIncident !== null
                ? {
                    incidentKey: currentIncident,
                    accountId: 'acct-bot',
                    aliasId: 'alias-alerts',
                    text: `AUTH_REFRESH_REQUIRED (${currentIncident})`,
                  }
                : null,
          }),
        ],
      });

      const t0 = Date.parse('2026-12-04T12:05:00.000Z');
      expect(scheduler.tickOnce(t0).firedMonitors).toBe(1);
      expect(scheduler.tickOnce(t0 + 60_000).firedMonitors).toBe(0);
      expect(scheduler.tickOnce(t0 + 120_000).firedMonitors).toBe(0);
      expect(store.listPendingOutbox()).toHaveLength(1);
      expect(store.listPendingOutbox()[0]?.tokenRole).toBe('proactive_send_only');

      currentIncident = 'outage:2026-12-05T09:00Z';
      expect(scheduler.tickOnce(t0 + 86_400_000).firedMonitors).toBe(1);
      expect(store.listPendingOutbox()).toHaveLength(2);

      store.markCursorExpired('acct-bot', t0 + 86_400_000);
      const firstRow = store.listPendingOutbox()[0];
      if (firstRow !== undefined) {
        store.markOutboxBlockedMandate(firstRow.id, 'ERR_MANDATE_EXPIRED: expired');
      }

      const status = scheduler.getScheduleStatus(t0 + 86_400_000);
      expect(status.recentConditionMonitors).toHaveLength(2);
      expect(status.alerts.blockedMandateCount).toBe(1);
      expect(status.alerts.cursorExpired).toBe(true);
      expect(status.alerts.pendingOutboxCount).toBe(1);
    });

    it('rolls back partial DB writes when schedule render throws and records status=error', () => {
      const store = createMemStore();
      store.db.exec('CREATE TABLE sched_scratch (k TEXT PRIMARY KEY) STRICT;');

      const scheduler = createAgentScheduler({
        agentId: 'reminder-agent',
        store,
        schedules: [
          defineSchedule({
            id: 'flaky_job',
            spec: { days: ['Fri'], hour: 10, minute: 0, tz: BA_TZ },
            ttlMs: 3600_000,
            render: (ctx) => {
              ctx.db.prepare('INSERT INTO sched_scratch (k) VALUES (?)').run('partial-write');
              throw new Error('render boom');
            },
          }),
        ],
      });

      const now = Date.parse('2026-12-04T13:15:00.000Z');
      const summary = scheduler.tickOnce(now);
      expect(summary.erroredSchedules).toBe(1);
      expect(store.listPendingOutbox()).toHaveLength(0);

      const scratchRows = store.db.prepare('SELECT k FROM sched_scratch').all();
      expect(scratchRows).toHaveLength(0);

      const run = store.getScheduleRun('flaky_job', `2026-12-04T10:00@${BA_TZ}`);
      expect(run?.status).toBe('error');
      expect(run?.error).toContain('render boom');
    });
  });
});
