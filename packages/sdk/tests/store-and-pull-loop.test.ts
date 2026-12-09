import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AgentSdkError,
  createOutboxSender,
  createPullLoop,
  openAgentStore,
  type AgentMessage,
  type AgentStore,
  type GatewayMcpClient,
  type WaMessagesWaitOutput,
  type WaSendTextInput,
  type WaSendTextOutput,
} from '../src/index.js';

function makeInboundMessage(
  id: string,
  cursor: string,
  text: string,
  timestampIso: string,
  aliasId = 'alias-group-1',
): AgentMessage {
  return {
    messageId: id,
    accountId: 'acct-bot',
    aliasId,
    direction: 'inbound',
    origin: 'device',
    participantAliasId: 'alias-owner',
    timestamp: timestampIso,
    cursor,
    untrusted: true,
    fields: {
      untrusted: true,
      text: { untrusted: true, value: text, truncated: false },
      truncated: false,
    },
  };
}

function createFakeGatewayClient(
  overrides: Partial<GatewayMcpClient> = {},
): GatewayMcpClient {
  return {
    listAccounts: vi.fn().mockResolvedValue({ accounts: [] }),
    listAliases: vi.fn().mockResolvedValue({ accountId: 'acct-bot', aliases: [] }),
    listMessages: vi.fn().mockResolvedValue({
      accountId: 'acct-bot',
      messages: [],
      nextCursor: null,
      cursorExpired: false,
    }),
    waitMessages: vi.fn().mockResolvedValue({
      accountId: 'acct-bot',
      messages: [],
      cursor: null,
      timedOut: true,
      cursorExpired: false,
    }),
    sendText: vi.fn().mockResolvedValue({
      outboxId: 'gw-ob-1',
      status: 'queued',
      messageId: 'gw-msg-1',
      replayed: false,
    }),
    replyMenu: vi.fn().mockResolvedValue({
      outboxId: 'gw-ob-menu-1',
      status: 'queued',
      messageId: 'gw-msg-menu-1',
      replayed: false,
    }),
    downloadMedia: vi.fn().mockRejectedValue(new AgentSdkError('ERR_UNSUPPORTED_OPERATION')),
    listMandates: vi.fn().mockResolvedValue({ accountId: 'acct-bot', mandates: [] }),
    getOutboxStatus: vi.fn().mockRejectedValue(new AgentSdkError('ERR_NOT_FOUND')),
    ...overrides,
  };
}

describe('packages/sdk — single-SQLite store, pull loop & outbox sender', () => {
  const tempDirs: string[] = [];
  const openStores: AgentStore[] = [];

  function createTempDbPath(name = 'agent.sqlite'): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-sdk-store-'));
    tempDirs.push(dir);
    return path.join(dir, name);
  }

  afterEach(() => {
    for (const s of openStores.splice(0)) {
      s.close();
    }
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('enforces single-instance exclusive file lock and recovers stale dead-PID locks', () => {
    const dbPath = createTempDbPath();
    const store1 = openAgentStore({ dbPath });
    openStores.push(store1);

    try {
      openAgentStore({ dbPath });
      expect.unreachable('Second openAgentStore should have thrown ERR_INSTANCE_LOCKED');
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(AgentSdkError);
      expect((err as AgentSdkError).code).toBe('ERR_INSTANCE_LOCKED');
    }

    store1.close();
    const store2 = openAgentStore({ dbPath });
    openStores.push(store2);
    store2.close();

    const lockPath = `${dbPath}.lock`;
    fs.writeFileSync(
      lockPath,
      JSON.stringify({
        pid: 999_999_999,
        instanceId: 'crashed-instance',
        acquiredAt: '2026-01-01T00:00:00.000Z',
      }),
      { mode: 0o600 },
    );
    const store3 = openAgentStore({ dbPath });
    openStores.push(store3);
    expect(store3.lockPath).toBe(path.resolve(lockPath));
  });

  it('recovers stale same-PID container-restart lockfile while still rejecting active in-process duplicate opens', () => {
    const dbPath = createTempDbPath();
    const lockPath = `${dbPath}.lock`;

    fs.writeFileSync(
      lockPath,
      JSON.stringify({
        pid: process.pid,
        instanceId: 'previous-container-instance',
        acquiredAt: '2026-01-01T00:00:00.000Z',
      }),
      { mode: 0o600 },
    );

    const store1 = openAgentStore({ dbPath });
    openStores.push(store1);
    expect(store1.lockPath).toBe(path.resolve(lockPath));

    const reclaimed = JSON.parse(fs.readFileSync(lockPath, 'utf8')) as {
      pid: number;
      instanceId: string;
    };
    expect(reclaimed.pid).toBe(process.pid);
    expect(reclaimed.instanceId).not.toBe('previous-container-instance');

    try {
      openAgentStore({ dbPath });
      expect.unreachable('Second openAgentStore in same process should have thrown ERR_INSTANCE_LOCKED');
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(AgentSdkError);
      expect((err as AgentSdkError).code).toBe('ERR_INSTANCE_LOCKED');
    }

    store1.close();
    expect(fs.existsSync(lockPath)).toBe(false);

    const store2 = openAgentStore({ dbPath });
    openStores.push(store2);
    expect(store2.lockPath).toBe(path.resolve(lockPath));
  });

  it('maintains 1-TX atomicity across domain tables + sdk_inbox + sdk_outbox + sdk_cursor and enforces strict FIFO head-of-line blocking', async () => {
    const dbPath = createTempDbPath();
    const store = openAgentStore({ dbPath });
    openStores.push(store);

    store.db.exec(`
      CREATE TABLE domain_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        message_id TEXT NOT NULL UNIQUE,
        payload TEXT NOT NULL
      ) STRICT;
    `);

    const nowMs = Date.parse('2026-12-04T15:00:00.000Z');
    const m1 = makeInboundMessage('msg-1', 'cur-1', '/add 100 coffee', '2026-12-04T14:59:00.000Z');
    const m2 = makeInboundMessage('msg-2', 'cur-2', '/add 200 bread', '2026-12-04T14:59:10.000Z');
    const m3 = makeInboundMessage('msg-3', 'cur-3', '/approve', '2026-12-04T14:59:20.000Z');

    const waitMessages = vi
      .fn<GatewayMcpClient['waitMessages']>()
      .mockResolvedValueOnce({
        accountId: 'acct-bot',
        messages: [m1, m2, m3],
        cursor: 'cur-3',
        timedOut: false,
        cursorExpired: false,
      })
      .mockResolvedValueOnce({
        accountId: 'acct-bot',
        messages: [m2, m3],
        cursor: 'cur-3',
        timedOut: false,
        cursorExpired: false,
      });

    const gw = createFakeGatewayClient({ waitMessages });

    let failM2Once = true;
    const handledOrder: string[] = [];

    const pullLoop = createPullLoop({
      agentId: 'ledger-agent',
      accountId: 'acct-bot',
      aliasIds: ['alias-group-1'],
      gatewayClient: gw,
      store,
      nowMs: () => nowMs,
      onMessage(ctx) {
        handledOrder.push(ctx.message.messageId);
        ctx.db
          .prepare('INSERT INTO domain_events (message_id, payload) VALUES (?, ?)')
          .run(ctx.message.messageId, ctx.message.fields.text?.value ?? '');
        ctx.enqueueReply(`Ack ${ctx.message.messageId}`, {
          quotedMessageId: ctx.message.messageId,
        });

        if (ctx.message.messageId === 'msg-2' && failM2Once) {
          failM2Once = false;
          throw new Error('Simulated transient failure mid-transaction');
        }
        return 'processed';
      },
    });

    const res1 = await pullLoop.pollOnce();
    expect(res1.status).toBe('handler_error');
    expect(res1.processedCount).toBe(1);
    expect(res1.failedMessageId).toBe('msg-2');
    expect(res1.failedAliasId).toBe('alias-group-1');
    expect(handledOrder).toEqual(['msg-1', 'msg-2']);

    const eventsAfterFail = store.db
      .prepare('SELECT message_id FROM domain_events ORDER BY id ASC')
      .all() as { message_id: string }[];
    expect(eventsAfterFail.map((r) => r.message_id)).toEqual(['msg-1']);
    expect(store.getInboxRow('msg-1')?.status).toBe('processed');
    expect(store.getInboxRow('msg-2')).toBeNull();
    expect(store.getInboxRow('msg-3')).toBeNull();
    expect(store.listPendingOutbox()).toHaveLength(1);
    expect(store.getCursor('acct-bot')?.cursor).toBe('cur-1');

    const res2 = await pullLoop.pollOnce();
    expect(res2.status).toBe('ok');
    expect(res2.processedCount).toBe(2);
    expect(handledOrder).toEqual(['msg-1', 'msg-2', 'msg-2', 'msg-3']);
    expect(waitMessages).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ cursor: 'cur-1' }),
      undefined,
    );

    const eventsAfterRecovery = store.db
      .prepare('SELECT message_id FROM domain_events ORDER BY id ASC')
      .all() as { message_id: string }[];
    expect(eventsAfterRecovery.map((r) => r.message_id)).toEqual(['msg-1', 'msg-2', 'msg-3']);
    expect(store.listPendingOutbox()).toHaveLength(3);
    expect(store.getCursor('acct-bot')?.cursor).toBe('cur-3');

    waitMessages.mockResolvedValueOnce({
      accountId: 'acct-bot',
      messages: [m3],
      cursor: 'cur-3-dup',
      timedOut: false,
      cursorExpired: false,
    });
    const res3 = await pullLoop.pollOnce();
    expect(res3.status).toBe('ok');
    expect(res3.duplicateCount).toBe(1);
    expect(res3.processedCount).toBe(0);
    expect(handledOrder).toEqual(['msg-1', 'msg-2', 'msg-2', 'msg-3']);
    expect(store.listPendingOutbox()).toHaveLength(3);
    expect(store.getCursor('acct-bot')?.cursor).toBe('cur-3-dup');
  });

  it('enforces staleness TTL guard without running domain commit handler', async () => {
    const dbPath = createTempDbPath();
    const store = openAgentStore({ dbPath });
    openStores.push(store);

    const nowMs = Date.parse('2026-12-04T15:30:00.000Z');
    const staleMsg = makeInboundMessage(
      'msg-stale',
      'cur-stale',
      '/approve prop-old',
      '2026-12-04T15:00:00.000Z',
    );

    const gw = createFakeGatewayClient({
      waitMessages: vi.fn().mockResolvedValue({
        accountId: 'acct-bot',
        messages: [staleMsg],
        cursor: 'cur-stale',
        timedOut: false,
        cursorExpired: false,
      }),
    });

    const onMessage = vi.fn();
    const pullLoop = createPullLoop({
      agentId: 'ledger-agent',
      accountId: 'acct-bot',
      gatewayClient: gw,
      store,
      stalenessTtlMs: 10 * 60 * 1000,
      staleReplyText: 'Command expired. Please resend the request.',
      nowMs: () => nowMs,
      onMessage,
    });

    const res = await pullLoop.pollOnce();
    expect(res.status).toBe('ok');
    expect(res.staleCount).toBe(1);
    expect(res.processedCount).toBe(0);
    expect(onMessage).not.toHaveBeenCalled();

    expect(store.getInboxRow('msg-stale')?.status).toBe('stale');
    expect(store.getCursor('acct-bot')?.cursor).toBe('cur-stale');
    const outbox = store.listPendingOutbox();
    expect(outbox).toHaveLength(1);
    expect(outbox[0]?.text).toBe('Command expired. Please resend the request.');
    expect(outbox[0]?.quotedMessageId).toBe('msg-stale');
  });

  it('halts reactive processing on cursorExpired gap signal and invokes onCursorExpired callback', async () => {
    const dbPath = createTempDbPath();
    const store = openAgentStore({ dbPath });
    openStores.push(store);

    store.setCursor('acct-bot', 'cur-old-99', 1_000);

    const waitMessages = vi.fn<GatewayMcpClient['waitMessages']>().mockResolvedValue({
      accountId: 'acct-bot',
      messages: [
        makeInboundMessage('msg-after-gap', 'cur-200', 'hello', '2026-12-04T15:00:00.000Z'),
      ],
      cursor: 'cur-200',
      timedOut: false,
      cursorExpired: true,
    } satisfies WaMessagesWaitOutput);

    const gw = createFakeGatewayClient({ waitMessages });
    const onMessage = vi.fn();
    const onCursorExpired = vi.fn();

    const pullLoop = createPullLoop({
      agentId: 'ledger-agent',
      accountId: 'acct-bot',
      gatewayClient: gw,
      store,
      onMessage,
      onCursorExpired,
    });

    const res1 = await pullLoop.pollOnce();
    expect(res1.status).toBe('cursor_expired');
    expect(onMessage).not.toHaveBeenCalled();
    expect(onCursorExpired).toHaveBeenCalledWith({
      accountId: 'acct-bot',
      previousCursor: 'cur-old-99',
    });
    expect(store.getCursor('acct-bot')?.cursorExpired).toBe(true);
    expect(store.getCursor('acct-bot')?.cursor).toBe('cur-old-99');
    expect(pullLoop.isHaltedByCursorGap()).toBe(true);

    const res2 = await pullLoop.pollOnce();
    expect(res2.status).toBe('cursor_expired');
    expect(waitMessages).toHaveBeenCalledTimes(1);
  });

  it('supports outbox shadowMode dry-run, blocked_mandate non-retry, and strict proactive_send_only client isolation', async () => {
    const dbPath = createTempDbPath();
    const store = openAgentStore({ dbPath });
    openStores.push(store);

    store.enqueueOutbox({
      idemKey: 'idem-shadow-1',
      accountId: 'acct-bot',
      aliasId: 'alias-group-1',
      text: 'Shadow message',
      tokenRole: 'reactive',
    });
    const reactiveSendShadow = vi.fn();
    const shadowSender = createOutboxSender({
      store,
      reactiveClient: createFakeGatewayClient({ sendText: reactiveSendShadow }),
      shadowMode: true,
    });
    const shadowRes = await shadowSender.flushOnce();
    expect(shadowRes.dryRunCount).toBe(1);
    expect(reactiveSendShadow).not.toHaveBeenCalled();
    expect(store.getOutboxByIdemKey('idem-shadow-1')?.status).toBe('dry_run');

    store.enqueueOutbox({
      idemKey: 'idem-reactive-ok',
      accountId: 'acct-bot',
      aliasId: 'alias-group-1',
      text: 'Reactive reply',
      tokenRole: 'reactive',
    });
    store.enqueueOutbox({
      idemKey: 'idem-proactive-ok',
      accountId: 'acct-bot',
      aliasId: 'alias-group-1',
      text: 'Proactive scheduled digest',
      tokenRole: 'proactive_send_only',
    });
    store.enqueueOutbox({
      idemKey: 'idem-mandate-blocked',
      accountId: 'acct-bot',
      aliasId: 'alias-group-1',
      text: 'Blocked by expired mandate',
      tokenRole: 'reactive',
    });

    const reactiveSend = vi
      .fn<GatewayMcpClient['sendText']>()
      .mockImplementation((input: WaSendTextInput): Promise<WaSendTextOutput> => {
        if (input.idempotencyKey === 'idem-mandate-blocked') {
          return Promise.reject(new AgentSdkError('ERR_MANDATE_EXPIRED', 'Mandate expired'));
        }
        return Promise.resolve({
          outboxId: 'gw-ob-reactive',
          status: 'dispatched',
          messageId: 'gw-msg-reactive',
          replayed: false,
        });
      });

    const proactiveSend = vi.fn<GatewayMcpClient['sendText']>().mockResolvedValue({
      outboxId: 'gw-ob-proactive',
      status: 'queued',
      messageId: 'gw-msg-proactive',
      replayed: false,
    });

    const onMandateBlocked = vi.fn();
    const sender = createOutboxSender({
      store,
      reactiveClient: createFakeGatewayClient({ sendText: reactiveSend }),
      proactiveClient: createFakeGatewayClient({ sendText: proactiveSend }),
      onMandateBlocked,
    });

    const flush1 = await sender.flushOnce();
    expect(flush1.sentCount).toBe(2);
    expect(flush1.blockedMandateCount).toBe(1);
    expect(onMandateBlocked).toHaveBeenCalledTimes(1);

    expect(reactiveSend).toHaveBeenCalledTimes(2);
    expect(proactiveSend).toHaveBeenCalledTimes(1);
    expect(proactiveSend).toHaveBeenCalledWith(
      expect.objectContaining({ idempotencyKey: 'idem-proactive-ok' }),
      undefined,
    );

    expect(store.getOutboxByIdemKey('idem-reactive-ok')?.status).toBe('sent');
    expect(store.getOutboxByIdemKey('idem-proactive-ok')?.status).toBe('sent');
    expect(store.getOutboxByIdemKey('idem-mandate-blocked')?.status).toBe('blocked_mandate');

    const flush2 = await sender.flushOnce();
    expect(flush2.sentCount).toBe(0);
    expect(flush2.blockedMandateCount).toBe(0);
    expect(reactiveSend).toHaveBeenCalledTimes(2);

    store.enqueueOutbox({
      idemKey: 'idem-proactive-no-client',
      accountId: 'acct-bot',
      aliasId: 'alias-group-1',
      text: 'Should not use reactive client',
      tokenRole: 'proactive_send_only',
    });
    const noProactiveReactiveSend = vi.fn();
    const senderWithoutProactive = createOutboxSender({
      store,
      reactiveClient: createFakeGatewayClient({ sendText: noProactiveReactiveSend }),
    });
    const flush3 = await senderWithoutProactive.flushOnce();
    expect(flush3.failedPermanentCount).toBe(1);
    expect(noProactiveReactiveSend).not.toHaveBeenCalled();
    expect(store.getOutboxByIdemKey('idem-proactive-no-client')?.status).toBe('failed_permanent');
  });
});
