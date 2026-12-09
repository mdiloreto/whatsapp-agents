import type { DatabaseSync } from 'node:sqlite';
import type { Logger } from 'pino';
import type { GatewayMcpClient } from './gateway-client.js';
import { sha256Hex } from './security.js';
import type { AgentStore, OutboxRow, OutboxTokenRole } from './store.js';
import {
  isAgentSdkError,
  MANDATE_BLOCKING_ERROR_CODES,
  type AgentMessage,
  type AgentSdkError,
} from './types.js';

export const DEFAULT_STALENESS_TTL_MS = 10 * 60 * 1000;
export const DEFAULT_WAIT_TIMEOUT_SECONDS = 30;
export const DEFAULT_WAIT_LIMIT = 50;
export const DEFAULT_ERROR_BACKOFF_MS = 2_000;
export const DEFAULT_MAX_ERROR_BACKOFF_MS = 30_000;
export const DEFAULT_OUTBOX_POLL_INTERVAL_MS = 1_000;
export const DEFAULT_OUTBOX_BATCH_SIZE = 20;

function isSignalAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted || ms <= 0) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export interface EnqueueReplyOptions {
  readonly quotedMessageId?: string;
  readonly aliasId?: string;
  readonly accountId?: string;
  readonly idemKeyOverride?: string;
  readonly tokenRole?: OutboxTokenRole;
}

export interface PullMessageContext {
  readonly db: DatabaseSync;
  readonly store: AgentStore;
  readonly message: AgentMessage;
  readonly occurredAtMs: number;
  enqueueReply(
    text: string,
    opts?: EnqueueReplyOptions,
  ): { readonly inserted: boolean; readonly idemKey: string };
}

export type PullMessageOutcome = 'processed' | 'ignored' | undefined;

export interface PullLoopOptions {
  readonly agentId: string;
  readonly accountId: string;
  readonly aliasIds?: readonly string[];
  readonly gatewayClient: GatewayMcpClient;
  readonly store: AgentStore;
  readonly onMessage: (ctx: PullMessageContext) => PullMessageOutcome;
  readonly stalenessTtlMs?: number;
  readonly isStaleGuardActive?: (message: AgentMessage) => boolean;
  readonly staleReplyText?: string | ((message: AgentMessage) => string | null) | null;
  readonly quoteStaleReply?: boolean;
  readonly onCursorExpired?: (info: {
    readonly accountId: string;
    readonly previousCursor: string | null;
  }) => void | Promise<void>;
  readonly waitTimeoutSeconds?: number;
  readonly waitLimit?: number;
  readonly errorBackoffMs?: number;
  readonly maxErrorBackoffMs?: number;
  readonly nowMs?: () => number;
  readonly logger?: Logger;
}

export interface PullPollResult {
  readonly status: 'ok' | 'timed_out' | 'empty' | 'cursor_expired' | 'handler_error';
  readonly processedCount: number;
  readonly duplicateCount: number;
  readonly staleCount: number;
  readonly failedMessageId?: string;
  readonly failedAliasId?: string;
  readonly error?: unknown;
}

export interface PullLoop {
  pollOnce(signal?: AbortSignal): Promise<PullPollResult>;
  start(): void;
  stop(): Promise<void>;
  isRunning(): boolean;
  isHaltedByCursorGap(): boolean;
}

export function createPullLoop(options: PullLoopOptions): PullLoop {
  const {
    agentId,
    accountId,
    aliasIds,
    gatewayClient,
    store,
    onMessage,
    onCursorExpired,
    logger,
  } = options;

  const stalenessTtlMs = options.stalenessTtlMs ?? DEFAULT_STALENESS_TTL_MS;
  const isStaleGuardActive = options.isStaleGuardActive ?? (() => true);
  const staleReplyText = options.staleReplyText ?? null;
  const quoteStaleReply = options.quoteStaleReply ?? true;
  const waitTimeoutSeconds = options.waitTimeoutSeconds ?? DEFAULT_WAIT_TIMEOUT_SECONDS;
  const waitLimit = options.waitLimit ?? DEFAULT_WAIT_LIMIT;
  const baseErrorBackoffMs = options.errorBackoffMs ?? DEFAULT_ERROR_BACKOFF_MS;
  const maxErrorBackoffMs = options.maxErrorBackoffMs ?? DEFAULT_MAX_ERROR_BACKOFF_MS;
  const nowMs = options.nowMs ?? (() => Date.now());

  let running = false;
  let abortController: AbortController | null = null;
  let loopPromise: Promise<void> | null = null;
  let cursorExpiredHalted = store.getCursor(accountId)?.cursorExpired === true;

  async function pollOnce(signal?: AbortSignal): Promise<PullPollResult> {
    const existingCursor = store.getCursor(accountId);
    if (cursorExpiredHalted || existingCursor?.cursorExpired === true) {
      cursorExpiredHalted = true;
      return {
        status: 'cursor_expired',
        processedCount: 0,
        duplicateCount: 0,
        staleCount: 0,
      };
    }

    const currentCursor = existingCursor?.cursor ?? null;
    const waitResult = await gatewayClient.waitMessages(
      {
        accountId,
        ...(aliasIds !== undefined && aliasIds.length > 0 ? { aliasIds: [...aliasIds] } : {}),
        ...(currentCursor !== null ? { cursor: currentCursor } : {}),
        timeoutSeconds: waitTimeoutSeconds,
        limit: waitLimit,
      },
      signal,
    );

    if (waitResult.cursorExpired) {
      cursorExpiredHalted = true;
      store.markCursorExpired(accountId, nowMs());
      logger?.error(
        { event: 'pull_cursor_expired', agentId, accountId, previousCursor: currentCursor },
        'Gateway signaled cursorExpired; halting reactive pull loop to prevent silent message loss',
      );
      if (onCursorExpired !== undefined) {
        await onCursorExpired({ accountId, previousCursor: currentCursor });
      }
      return {
        status: 'cursor_expired',
        processedCount: 0,
        duplicateCount: 0,
        staleCount: 0,
      };
    }

    if (waitResult.messages.length === 0) {
      if (waitResult.cursor !== null && waitResult.cursor !== currentCursor) {
        store.setCursor(accountId, waitResult.cursor, nowMs());
      }
      return {
        status: waitResult.timedOut ? 'timed_out' : 'empty',
        processedCount: 0,
        duplicateCount: 0,
        staleCount: 0,
      };
    }

    let processedCount = 0;
    let duplicateCount = 0;
    let staleCount = 0;
    let lastCommittedCursor: string | null = currentCursor;

    for (const message of waitResult.messages) {
      try {
        const outcome = store.inTransaction((): 'duplicate' | 'stale' | 'processed' => {
          const now = nowMs();
          const parsedTs = Date.parse(message.timestamp);
          const occurredAtMs = Number.isFinite(parsedTs) ? parsedTs : now;
          const isStale =
            stalenessTtlMs > 0 &&
            Number.isFinite(parsedTs) &&
            now - occurredAtMs > stalenessTtlMs &&
            isStaleGuardActive(message);

          const inserted = store.insertInboxIfAbsent({
            messageId: message.messageId,
            aliasId: message.aliasId,
            occurredAtMs,
            status: isStale ? 'stale' : 'processed',
            createdAtMs: now,
          });

          if (!inserted) {
            store.setCursor(accountId, message.cursor, now);
            return 'duplicate';
          }

          if (isStale) {
            const reply =
              typeof staleReplyText === 'function' ? staleReplyText(message) : staleReplyText;
            if (typeof reply === 'string' && reply.length > 0) {
              const staleIdemKey = sha256Hex(`${agentId}:${message.messageId}:stale`);
              store.enqueueOutbox({
                idemKey: staleIdemKey,
                accountId: message.accountId,
                aliasId: message.aliasId,
                text: reply,
                quotedMessageId: quoteStaleReply ? message.messageId : null,
                tokenRole: 'reactive',
                nowMs: now,
              });
            }
            store.setCursor(accountId, message.cursor, now);
            return 'stale';
          }

          let replyIndex = 0;
          const ctx: PullMessageContext = {
            db: store.db,
            store,
            message,
            occurredAtMs,
            enqueueReply(text, replyOpts) {
              const idx = replyIndex++;
              const idemKey =
                replyOpts?.idemKeyOverride ??
                sha256Hex(`${agentId}:${message.messageId}:reply:${idx}`);
              const res = store.enqueueOutbox({
                idemKey,
                accountId: replyOpts?.accountId ?? message.accountId,
                aliasId: replyOpts?.aliasId ?? message.aliasId,
                text,
                quotedMessageId: replyOpts?.quotedMessageId ?? null,
                tokenRole: replyOpts?.tokenRole ?? 'reactive',
                nowMs: now,
              });
              return { inserted: res.inserted, idemKey };
            },
          };

          const handlerOutcome = onMessage(ctx);
          if (handlerOutcome === 'ignored') {
            store.updateInboxStatus(message.messageId, 'ignored');
          }
          store.setCursor(accountId, message.cursor, now);
          return 'processed';
        });

        lastCommittedCursor = message.cursor;
        if (outcome === 'duplicate') {
          duplicateCount += 1;
        } else if (outcome === 'stale') {
          staleCount += 1;
        } else {
          processedCount += 1;
        }
      } catch (err: unknown) {
        // Strict per-alias FIFO with head-of-line blocking: stop batch immediately without
        // advancing sdk_cursor past the failed message so subsequent messages never overtake it.
        logger?.error(
          {
            event: 'pull_handler_error',
            agentId,
            accountId,
            aliasId: message.aliasId,
            messageId: message.messageId,
            error: err instanceof Error ? err.message : String(err),
          },
          'Message handler failed; rolled back transaction and halted batch for FIFO head-of-line safety',
        );
        return {
          status: 'handler_error',
          processedCount,
          duplicateCount,
          staleCount,
          failedMessageId: message.messageId,
          failedAliasId: message.aliasId,
          error: err,
        };
      }
    }

    if (waitResult.cursor !== null && waitResult.cursor !== lastCommittedCursor) {
      store.setCursor(accountId, waitResult.cursor, nowMs());
    }

    return {
      status: 'ok',
      processedCount,
      duplicateCount,
      staleCount,
    };
  }

  async function runBackgroundLoop(signal: AbortSignal): Promise<void> {
    let consecutiveErrors = 0;

    while (!signal.aborted) {
      try {
        const result = await pollOnce(signal);
        if (result.status === 'cursor_expired') {
          // Remain halted until operator resolves the cursor gap.
          break;
        }
        if (result.status === 'handler_error') {
          consecutiveErrors += 1;
          const delay = Math.min(
            baseErrorBackoffMs * 2 ** (consecutiveErrors - 1),
            maxErrorBackoffMs,
          );
          await sleepAbortable(delay, signal);
        } else {
          consecutiveErrors = 0;
        }
      } catch (err: unknown) {
        if (isSignalAborted(signal)) {
          break;
        }
        consecutiveErrors += 1;
        const delay = Math.min(
          baseErrorBackoffMs * 2 ** (consecutiveErrors - 1),
          maxErrorBackoffMs,
        );
        logger?.warn(
          {
            event: 'pull_poll_error',
            agentId,
            accountId,
            consecutiveErrors,
            backoffMs: delay,
            error: err instanceof Error ? err.message : String(err),
          },
          'Gateway waitMessages failed; backing off before retry',
        );
        await sleepAbortable(delay, signal);
      }
    }
  }

  return {
    pollOnce,
    start(): void {
      if (running) {
        return;
      }
      running = true;
      abortController = new AbortController();
      const { signal } = abortController;
      loopPromise = runBackgroundLoop(signal).finally(() => {
        running = false;
      });
    },
    async stop(): Promise<void> {
      if (abortController !== null && !abortController.signal.aborted) {
        abortController.abort();
      }
      if (loopPromise !== null) {
        await loopPromise;
        loopPromise = null;
      }
      abortController = null;
      running = false;
    },
    isRunning(): boolean {
      return running;
    },
    isHaltedByCursorGap(): boolean {
      return cursorExpiredHalted || store.getCursor(accountId)?.cursorExpired === true;
    },
  };
}

export interface OutboxSenderOptions {
  readonly store: AgentStore;
  readonly reactiveClient: GatewayMcpClient;
  readonly proactiveClient?: GatewayMcpClient;
  readonly shadowMode?: boolean;
  readonly pollIntervalMs?: number;
  readonly batchSize?: number;
  readonly maxAttempts?: number;
  readonly nowMs?: () => number;
  readonly logger?: Logger;
  readonly onMandateBlocked?: (row: OutboxRow, error: AgentSdkError) => void;
}

export interface OutboxFlushResult {
  readonly sentCount: number;
  readonly dryRunCount: number;
  readonly blockedMandateCount: number;
  readonly failedPermanentCount: number;
  readonly transientErrorCount: number;
}

export interface OutboxSender {
  flushOnce(signal?: AbortSignal): Promise<OutboxFlushResult>;
  start(): void;
  stop(): Promise<void>;
  isRunning(): boolean;
}

export function createOutboxSender(options: OutboxSenderOptions): OutboxSender {
  const {
    store,
    reactiveClient,
    proactiveClient,
    logger,
    onMandateBlocked,
  } = options;

  const shadowMode = options.shadowMode ?? false;
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_OUTBOX_POLL_INTERVAL_MS;
  const batchSize = options.batchSize ?? DEFAULT_OUTBOX_BATCH_SIZE;
  const maxAttempts = options.maxAttempts ?? 10;
  const nowMs = options.nowMs ?? (() => Date.now());

  let running = false;
  let abortController: AbortController | null = null;
  let loopPromise: Promise<void> | null = null;

  async function flushOnce(signal?: AbortSignal): Promise<OutboxFlushResult> {
    const pendingRows = store.listPendingOutbox(batchSize);
    let sentCount = 0;
    let dryRunCount = 0;
    let blockedMandateCount = 0;
    let failedPermanentCount = 0;
    let transientErrorCount = 0;

    for (const row of pendingRows) {
      if (isSignalAborted(signal)) {
        break;
      }

      if (shadowMode) {
        store.markOutboxDryRun(row.id, nowMs());
        dryRunCount += 1;
        logger?.info(
          {
            event: 'outbox_shadow_dry_run',
            outboxId: row.id,
            idemKey: row.idemKey,
            accountId: row.accountId,
            aliasId: row.aliasId,
            tokenRole: row.tokenRole,
            textPreview: row.text.slice(0, 120),
          },
          'Shadow mode enabled: recorded outbox message as dry_run without calling wa_send_text',
        );
        continue;
      }

      let client: GatewayMcpClient;
      if (row.tokenRole === 'proactive_send_only') {
        if (proactiveClient === undefined) {
          const msg =
            'ERR_PROACTIVE_CLIENT_MISSING: proactive_send_only client is required for proactive outbox messages';
          store.markOutboxFailedPermanent(row.id, msg, nowMs());
          failedPermanentCount += 1;
          logger?.error(
            { event: 'outbox_proactive_client_missing', outboxId: row.id, idemKey: row.idemKey },
            msg,
          );
          continue;
        }
        client = proactiveClient;
      } else {
        client = reactiveClient;
      }

      try {
        const res = await client.sendText(
          {
            accountId: row.accountId,
            aliasId: row.aliasId,
            text: row.text,
            idempotencyKey: row.idemKey,
            ...(row.quotedMessageId !== null ? { quotedMessageId: row.quotedMessageId } : {}),
          },
          signal,
        );
        store.markOutboxSent(row.id, {
          gatewayOutboxId: res.outboxId,
          gatewayMessageId: res.messageId ?? null,
          updatedAtMs: nowMs(),
        });
        sentCount += 1;
      } catch (err: unknown) {
        if (isSignalAborted(signal)) {
          break;
        }

        if (isAgentSdkError(err)) {
          const formatted = `${err.code}: ${err.message}`;
          if (MANDATE_BLOCKING_ERROR_CODES.has(err.code)) {
            store.markOutboxBlockedMandate(row.id, formatted, nowMs());
            blockedMandateCount += 1;
            logger?.error(
              {
                event: 'outbox_blocked_mandate',
                outboxId: row.id,
                idemKey: row.idemKey,
                code: err.code,
                tokenRole: row.tokenRole,
              },
              'Outbox send blocked by mandate or policy; halting retries for this message',
            );
            onMandateBlocked?.(row, err);
            continue;
          }

          if (!err.retryable) {
            store.markOutboxFailedPermanent(row.id, formatted, nowMs());
            failedPermanentCount += 1;
            logger?.error(
              {
                event: 'outbox_failed_permanent',
                outboxId: row.id,
                idemKey: row.idemKey,
                code: err.code,
              },
              'Outbox send failed permanently',
            );
            continue;
          }

          if (maxAttempts > 0 && row.attemptCount + 1 >= maxAttempts) {
            store.markOutboxFailedPermanent(row.id, formatted, nowMs());
            failedPermanentCount += 1;
          } else {
            store.recordOutboxAttemptFailure(row.id, formatted, nowMs());
            transientErrorCount += 1;
          }
          logger?.warn(
            {
              event: 'outbox_transient_error',
              outboxId: row.id,
              idemKey: row.idemKey,
              code: err.code,
              attemptCount: row.attemptCount + 1,
            },
            'Outbox send encountered transient error',
          );
          continue;
        }

        const msg = err instanceof Error ? err.message : String(err);
        if (maxAttempts > 0 && row.attemptCount + 1 >= maxAttempts) {
          store.markOutboxFailedPermanent(row.id, msg, nowMs());
          failedPermanentCount += 1;
        } else {
          store.recordOutboxAttemptFailure(row.id, msg, nowMs());
          transientErrorCount += 1;
        }
      }
    }

    return {
      sentCount,
      dryRunCount,
      blockedMandateCount,
      failedPermanentCount,
      transientErrorCount,
    };
  }

  async function runLoop(signal: AbortSignal): Promise<void> {
    let consecutiveTransient = 0;

    while (!isSignalAborted(signal)) {
      const result = await flushOnce(signal);
      if (isSignalAborted(signal)) {
        break;
      }
      if (result.transientErrorCount > 0) {
        consecutiveTransient += 1;
        const delay = Math.min(
          pollIntervalMs * 2 ** Math.min(consecutiveTransient, 5),
          DEFAULT_MAX_ERROR_BACKOFF_MS,
        );
        await sleepAbortable(delay, signal);
      } else {
        consecutiveTransient = 0;
        await sleepAbortable(pollIntervalMs, signal);
      }
    }
  }

  return {
    flushOnce,
    start(): void {
      if (running) {
        return;
      }
      running = true;
      abortController = new AbortController();
      const { signal } = abortController;
      loopPromise = runLoop(signal).finally(() => {
        running = false;
      });
    },
    async stop(): Promise<void> {
      if (abortController !== null && !abortController.signal.aborted) {
        abortController.abort();
      }
      if (loopPromise !== null) {
        await loopPromise;
        loopPromise = null;
      }
      abortController = null;
      running = false;
    },
    isRunning(): boolean {
      return running;
    },
  };
}
