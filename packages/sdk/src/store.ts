import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { AgentSdkError } from './types.js';

export type InboxStatus = 'processed' | 'stale' | 'ignored' | 'error';
export type OutboxTokenRole = 'reactive' | 'proactive_send_only';
export type SdkOutboxStatus =
  | 'pending'
  | 'sent'
  | 'dry_run'
  | 'blocked_mandate'
  | 'failed_permanent';
export type ScheduleRunStatus = 'queued' | 'expired' | 'skipped' | 'error';
export type ConditionMonitorStatus = 'fired' | 'resolved' | 'error';
export type DeliveryFeedChannelKind = 'mcp-pull' | 'dashboard' | 'ics-export';

export interface InboxRow {
  readonly messageId: string;
  readonly aliasId: string;
  readonly occurredAtMs: number;
  readonly status: InboxStatus;
  readonly createdAtMs: number;
}

export interface OutboxRow {
  readonly id: number;
  readonly idemKey: string;
  readonly accountId: string;
  readonly aliasId: string;
  readonly text: string;
  readonly quotedMessageId: string | null;
  readonly tokenRole: OutboxTokenRole;
  readonly status: SdkOutboxStatus;
  readonly gatewayOutboxId: string | null;
  readonly gatewayMessageId: string | null;
  readonly attemptCount: number;
  readonly lastError: string | null;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
}

export interface CursorRow {
  readonly accountId: string;
  readonly cursor: string | null;
  readonly cursorExpired: boolean;
  readonly updatedAtMs: number;
}

export interface ScheduleRunRow {
  readonly scheduleId: string;
  readonly slotIso: string;
  readonly status: ScheduleRunStatus;
  readonly outboxIdemKey: string | null;
  readonly error: string | null;
  readonly recordedAtMs: number;
}

export interface ScheduleRunSummary {
  readonly lastRun: ScheduleRunRow | null;
  readonly queuedCount: number;
  readonly expiredCount: number;
  readonly skippedCount: number;
  readonly errorCount: number;
}

export interface ConditionMonitorRow {
  readonly monitorId: string;
  readonly incidentKey: string;
  readonly status: ConditionMonitorStatus;
  readonly outboxIdemKey: string | null;
  readonly recordedAtMs: number;
}

export interface DeliveryFeedRow {
  readonly id: number;
  readonly channelId: string;
  readonly channelKind: DeliveryFeedChannelKind;
  readonly eventId: string;
  readonly eventType: string;
  readonly title: string;
  readonly body: string;
  readonly occurredAtMs: number;
  readonly scheduledAtMs: number | null;
  readonly scheduledEndAtMs: number | null;
  readonly allDayDate: string | null;
  readonly location: string | null;
  readonly metadata: Readonly<Record<string, unknown>> | null;
  readonly readAtMs: number | null;
  readonly createdAtMs: number;
}

export interface InsertDeliveryFeedInput {
  readonly channelId: string;
  readonly channelKind: DeliveryFeedChannelKind;
  readonly eventId: string;
  readonly eventType: string;
  readonly title: string;
  readonly body: string;
  readonly occurredAtMs: number;
  readonly scheduledAtMs?: number | null;
  readonly scheduledEndAtMs?: number | null;
  readonly allDayDate?: string | null;
  readonly location?: string | null;
  readonly metadata?: Readonly<Record<string, unknown>> | null;
  readonly createdAtMs?: number;
}

export interface ListDeliveryFeedOptions {
  readonly channelId: string;
  readonly limit?: number;
  readonly sinceMs?: number;
  readonly eventType?: string;
  readonly unreadOnly?: boolean;
}

export interface EnqueueOutboxInput {
  readonly idemKey: string;
  readonly accountId: string;
  readonly aliasId: string;
  readonly text: string;
  readonly quotedMessageId?: string | null;
  readonly tokenRole: OutboxTokenRole;
  readonly nowMs?: number;
}

export interface OpenAgentStoreOptions {
  readonly dbPath: string;
  readonly lockPath?: string;
  readonly busyTimeoutMs?: number;
}

export interface AgentStore {
  readonly db: DatabaseSync;
  readonly dbPath: string;
  readonly lockPath: string | null;
  inTransaction<T>(fn: () => T): T;
  close(): void;

  // sdk_inbox
  insertInboxIfAbsent(row: {
    readonly messageId: string;
    readonly aliasId: string;
    readonly occurredAtMs: number;
    readonly status: InboxStatus;
    readonly createdAtMs?: number;
  }): boolean;
  updateInboxStatus(messageId: string, status: InboxStatus): void;
  getInboxRow(messageId: string): InboxRow | null;

  // sdk_outbox
  enqueueOutbox(input: EnqueueOutboxInput): { readonly inserted: boolean; readonly row: OutboxRow };
  listPendingOutbox(limit?: number): OutboxRow[];
  listOutboxByStatus(status: SdkOutboxStatus, limit?: number): OutboxRow[];
  getOutboxByIdemKey(idemKey: string): OutboxRow | null;
  countOutboxByStatus(status: SdkOutboxStatus): number;
  markOutboxSent(
    id: number,
    meta: {
      readonly gatewayOutboxId?: string | null;
      readonly gatewayMessageId?: string | null;
      readonly updatedAtMs?: number;
    },
  ): void;
  markOutboxDryRun(id: number, updatedAtMs?: number): void;
  markOutboxBlockedMandate(id: number, errorMessage: string, updatedAtMs?: number): void;
  markOutboxFailedPermanent(id: number, errorMessage: string, updatedAtMs?: number): void;
  recordOutboxAttemptFailure(id: number, errorMessage: string, updatedAtMs?: number): void;

  // sdk_cursor
  getCursor(accountId: string): CursorRow | null;
  setCursor(accountId: string, cursor: string | null, updatedAtMs?: number): void;
  markCursorExpired(accountId: string, updatedAtMs?: number): void;
  hasAnyCursorExpired(): boolean;

  // sdk_schedule_runs
  getScheduleRun(scheduleId: string, slotIso: string): ScheduleRunRow | null;
  insertScheduleRunIfAbsent(row: {
    readonly scheduleId: string;
    readonly slotIso: string;
    readonly status: ScheduleRunStatus;
    readonly outboxIdemKey?: string | null;
    readonly error?: string | null;
    readonly recordedAtMs?: number;
  }): boolean;
  listScheduleRuns(scheduleId?: string, limit?: number): ScheduleRunRow[];
  getScheduleRunSummary(scheduleId: string): ScheduleRunSummary;

  // sdk_condition_monitors
  insertConditionMonitorIfAbsent(row: {
    readonly monitorId: string;
    readonly incidentKey: string;
    readonly status: ConditionMonitorStatus;
    readonly outboxIdemKey?: string | null;
    readonly recordedAtMs?: number;
  }): boolean;
  listRecentConditionMonitors(limit?: number): ConditionMonitorRow[];

  // sdk_delivery_feed
  insertDeliveryFeedIfAbsent(input: InsertDeliveryFeedInput): {
    readonly inserted: boolean;
    readonly row: DeliveryFeedRow;
  };
  getDeliveryFeedEntry(channelId: string, eventId: string): DeliveryFeedRow | null;
  listDeliveryFeed(options: ListDeliveryFeedOptions): DeliveryFeedRow[];
  markDeliveryFeedRead(channelId: string, eventId: string, readAtMs?: number): boolean;
}

const activeInProcessLocks = new Set<string>();

interface LockPayload {
  readonly pid: number;
  readonly instanceId: string;
  readonly acquiredAt: string;
}

function isErrnoException(err: unknown): err is NodeJS.ErrnoException {
  return err instanceof Error && 'code' in err;
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: unknown) {
    if (isErrnoException(err) && err.code === 'ESRCH') {
      return false;
    }
    // EPERM or other error implies the PID exists.
    return true;
  }
}

function parseLockFile(lockPath: string): LockPayload | null {
  try {
    const raw = fs.readFileSync(lockPath, 'utf8');
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      typeof (parsed as { pid?: unknown }).pid === 'number' &&
      typeof (parsed as { instanceId?: unknown }).instanceId === 'string' &&
      typeof (parsed as { acquiredAt?: unknown }).acquiredAt === 'string'
    ) {
      return parsed as LockPayload;
    }
    return null;
  } catch {
    return null;
  }
}

function acquireInstanceLock(lockPath: string): { resolvedPath: string; instanceId: string } {
  const resolvedPath = path.resolve(lockPath);
  if (activeInProcessLocks.has(resolvedPath)) {
    throw new AgentSdkError(
      'ERR_INSTANCE_LOCKED',
      `Agent store lock '${resolvedPath}' is already held by another active instance in this process`,
      { details: { lockPath: resolvedPath, pid: process.pid } },
    );
  }

  fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });
  const instanceId = randomUUID();
  const payload: LockPayload = {
    pid: process.pid,
    instanceId,
    acquiredAt: new Date().toISOString(),
  };

  const tryCreate = (): boolean => {
    let fd: number | undefined;
    try {
      fd = fs.openSync(
        resolvedPath,
        fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY,
        0o600,
      );
      fs.writeFileSync(fd, JSON.stringify(payload), 'utf8');
      return true;
    } catch (err: unknown) {
      if (isErrnoException(err) && err.code === 'EEXIST') {
        return false;
      }
      throw new AgentSdkError(
        'ERR_INSTANCE_LOCKED',
        `Failed to create agent store lock '${resolvedPath}'`,
        { details: { lockPath: resolvedPath }, cause: err },
      );
    } finally {
      if (fd !== undefined) {
        fs.closeSync(fd);
      }
    }
  };

  if (!tryCreate()) {
    const existing = parseLockFile(resolvedPath);
    const isStaleSamePidRestart =
      existing !== null &&
      existing.pid === process.pid &&
      !activeInProcessLocks.has(resolvedPath);
    const isStaleDeadPid =
      existing !== null && existing.pid !== process.pid && !isProcessAlive(existing.pid);
    if (isStaleSamePidRestart || isStaleDeadPid) {
      // Stale lock from a dead process or a container restart reusing our PID — reclaim cleanly.
      try {
        fs.unlinkSync(resolvedPath);
      } catch {
        // Ignore race; next tryCreate will decide winner.
      }
      if (!tryCreate()) {
        throw new AgentSdkError(
          'ERR_INSTANCE_LOCKED',
          `Agent store lock '${resolvedPath}' is held by another active instance`,
          { details: { lockPath: resolvedPath } },
        );
      }
    } else {
      throw new AgentSdkError(
        'ERR_INSTANCE_LOCKED',
        `Agent store lock '${resolvedPath}' is held by another active instance (pid=${existing?.pid ?? 'unknown'})`,
        { details: { lockPath: resolvedPath, existingPid: existing?.pid ?? null } },
      );
    }
  }

  activeInProcessLocks.add(resolvedPath);
  return { resolvedPath, instanceId };
}

function releaseInstanceLock(resolvedPath: string, instanceId: string): void {
  activeInProcessLocks.delete(resolvedPath);
  const current = parseLockFile(resolvedPath);
  if (current === null || current.instanceId === instanceId) {
    try {
      fs.unlinkSync(resolvedPath);
    } catch {
      // Lock file already removed.
    }
  }
}

const CORE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS sdk_inbox (
  message_id TEXT PRIMARY KEY,
  alias_id TEXT NOT NULL,
  occurred_at_ms INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('processed','stale','ignored','error')),
  created_at_ms INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS sdk_outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  idem_key TEXT NOT NULL UNIQUE,
  account_id TEXT NOT NULL,
  alias_id TEXT NOT NULL,
  text TEXT NOT NULL,
  quoted_message_id TEXT,
  token_role TEXT NOT NULL CHECK (token_role IN ('reactive','proactive_send_only')),
  status TEXT NOT NULL CHECK (status IN ('pending','sent','dry_run','blocked_mandate','failed_permanent')),
  gateway_outbox_id TEXT,
  gateway_message_id TEXT,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS idx_sdk_outbox_status_id
  ON sdk_outbox (status, id);

CREATE TABLE IF NOT EXISTS sdk_cursor (
  account_id TEXT PRIMARY KEY,
  cursor TEXT,
  cursor_expired INTEGER NOT NULL DEFAULT 0,
  updated_at_ms INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS sdk_schedule_runs (
  schedule_id TEXT NOT NULL,
  slot_iso TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued','expired','skipped','error')),
  outbox_idem_key TEXT,
  error TEXT,
  recorded_at_ms INTEGER NOT NULL,
  PRIMARY KEY (schedule_id, slot_iso)
) STRICT;

CREATE INDEX IF NOT EXISTS idx_sdk_schedule_runs_schedule_recorded
  ON sdk_schedule_runs (schedule_id, recorded_at_ms DESC);

CREATE TABLE IF NOT EXISTS sdk_condition_monitors (
  monitor_id TEXT NOT NULL,
  incident_key TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('fired','resolved','error')),
  outbox_idem_key TEXT,
  recorded_at_ms INTEGER NOT NULL,
  PRIMARY KEY (monitor_id, incident_key)
) STRICT;

CREATE INDEX IF NOT EXISTS idx_sdk_condition_monitors_recorded
  ON sdk_condition_monitors (recorded_at_ms DESC);

CREATE TABLE IF NOT EXISTS sdk_delivery_feed (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  channel_id TEXT NOT NULL,
  channel_kind TEXT NOT NULL CHECK (channel_kind IN ('mcp-pull','dashboard','ics-export')),
  event_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  occurred_at_ms INTEGER NOT NULL,
  scheduled_at_ms INTEGER,
  scheduled_end_at_ms INTEGER,
  all_day_date TEXT,
  location TEXT,
  metadata_json TEXT,
  read_at_ms INTEGER,
  created_at_ms INTEGER NOT NULL,
  UNIQUE (channel_id, event_id)
) STRICT;

CREATE INDEX IF NOT EXISTS idx_sdk_delivery_feed_channel_occurred
  ON sdk_delivery_feed (channel_id, occurred_at_ms DESC, id DESC);
`;

function asString(value: unknown): string {
  if (typeof value !== 'string') {
    throw new AgentSdkError('ERR_INTERNAL', `Expected SQLite TEXT column, got ${typeof value}`);
  }
  return value;
}

function asNullableString(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  return asString(value);
}

function asNumber(value: unknown): number {
  if (typeof value === 'number') {
    return value;
  }
  if (typeof value === 'bigint') {
    return Number(value);
  }
  throw new AgentSdkError('ERR_INTERNAL', `Expected SQLite INTEGER column, got ${typeof value}`);
}

function asNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  return asNumber(value);
}

function mapInboxRow(raw: Record<string, unknown>): InboxRow {
  return {
    messageId: asString(raw.message_id),
    aliasId: asString(raw.alias_id),
    occurredAtMs: asNumber(raw.occurred_at_ms),
    status: asString(raw.status) as InboxStatus,
    createdAtMs: asNumber(raw.created_at_ms),
  };
}

function mapOutboxRow(raw: Record<string, unknown>): OutboxRow {
  return {
    id: asNumber(raw.id),
    idemKey: asString(raw.idem_key),
    accountId: asString(raw.account_id),
    aliasId: asString(raw.alias_id),
    text: asString(raw.text),
    quotedMessageId: asNullableString(raw.quoted_message_id),
    tokenRole: asString(raw.token_role) as OutboxTokenRole,
    status: asString(raw.status) as SdkOutboxStatus,
    gatewayOutboxId: asNullableString(raw.gateway_outbox_id),
    gatewayMessageId: asNullableString(raw.gateway_message_id),
    attemptCount: asNumber(raw.attempt_count),
    lastError: asNullableString(raw.last_error),
    createdAtMs: asNumber(raw.created_at_ms),
    updatedAtMs: asNumber(raw.updated_at_ms),
  };
}

function mapCursorRow(raw: Record<string, unknown>): CursorRow {
  return {
    accountId: asString(raw.account_id),
    cursor: asNullableString(raw.cursor),
    cursorExpired: asNumber(raw.cursor_expired) !== 0,
    updatedAtMs: asNumber(raw.updated_at_ms),
  };
}

function mapScheduleRunRow(raw: Record<string, unknown>): ScheduleRunRow {
  return {
    scheduleId: asString(raw.schedule_id),
    slotIso: asString(raw.slot_iso),
    status: asString(raw.status) as ScheduleRunStatus,
    outboxIdemKey: asNullableString(raw.outbox_idem_key),
    error: asNullableString(raw.error),
    recordedAtMs: asNumber(raw.recorded_at_ms),
  };
}

function mapConditionMonitorRow(raw: Record<string, unknown>): ConditionMonitorRow {
  return {
    monitorId: asString(raw.monitor_id),
    incidentKey: asString(raw.incident_key),
    status: asString(raw.status) as ConditionMonitorStatus,
    outboxIdemKey: asNullableString(raw.outbox_idem_key),
    recordedAtMs: asNumber(raw.recorded_at_ms),
  };
}

function mapDeliveryFeedRow(raw: Record<string, unknown>): DeliveryFeedRow {
  const metadataRaw = asNullableString(raw.metadata_json);
  let metadata: Readonly<Record<string, unknown>> | null = null;
  if (metadataRaw !== null) {
    const parsed: unknown = JSON.parse(metadataRaw);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      metadata = parsed as Readonly<Record<string, unknown>>;
    }
  }

  return {
    id: asNumber(raw.id),
    channelId: asString(raw.channel_id),
    channelKind: asString(raw.channel_kind) as DeliveryFeedChannelKind,
    eventId: asString(raw.event_id),
    eventType: asString(raw.event_type),
    title: asString(raw.title),
    body: asString(raw.body),
    occurredAtMs: asNumber(raw.occurred_at_ms),
    scheduledAtMs: asNullableNumber(raw.scheduled_at_ms),
    scheduledEndAtMs: asNullableNumber(raw.scheduled_end_at_ms),
    allDayDate: asNullableString(raw.all_day_date),
    location: asNullableString(raw.location),
    metadata,
    readAtMs: asNullableNumber(raw.read_at_ms),
    createdAtMs: asNumber(raw.created_at_ms),
  };
}

export function openAgentStore(options: OpenAgentStoreOptions): AgentStore {
  const { dbPath } = options;
  const isMemory = dbPath === ':memory:';
  const busyTimeoutMs = options.busyTimeoutMs ?? 5000;

  if (!isMemory) {
    fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  }

  const effectiveLockPath = options.lockPath ?? (isMemory ? null : `${dbPath}.lock`);
  const acquiredLock =
    effectiveLockPath !== null ? acquireInstanceLock(effectiveLockPath) : null;

  let db: DatabaseSync;
  try {
    db = new DatabaseSync(dbPath, {
      enableForeignKeyConstraints: true,
      timeout: busyTimeoutMs,
    });
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA synchronous = FULL;');
    db.exec('PRAGMA foreign_keys = ON;');
    db.exec(`PRAGMA busy_timeout = ${Math.trunc(busyTimeoutMs)};`);
    db.exec(CORE_SCHEMA_SQL);
  } catch (err: unknown) {
    if (acquiredLock !== null) {
      releaseInstanceLock(acquiredLock.resolvedPath, acquiredLock.instanceId);
    }
    throw err;
  }

  let closed = false;
  let txDepth = 0;

  // Prepared statements
  const stmtInsertInbox = db.prepare(
    `INSERT OR IGNORE INTO sdk_inbox (message_id, alias_id, occurred_at_ms, status, created_at_ms)
     VALUES (?, ?, ?, ?, ?)`,
  );
  const stmtUpdateInboxStatus = db.prepare(
    `UPDATE sdk_inbox SET status = ? WHERE message_id = ?`,
  );
  const stmtGetInbox = db.prepare(
    `SELECT message_id, alias_id, occurred_at_ms, status, created_at_ms
     FROM sdk_inbox WHERE message_id = ?`,
  );

  const stmtInsertOutbox = db.prepare(
    `INSERT OR IGNORE INTO sdk_outbox
       (idem_key, account_id, alias_id, text, quoted_message_id, token_role, status, attempt_count, created_at_ms, updated_at_ms)
     VALUES (?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?)`,
  );
  const stmtGetOutboxByIdemKey = db.prepare(
    `SELECT id, idem_key, account_id, alias_id, text, quoted_message_id, token_role, status,
            gateway_outbox_id, gateway_message_id, attempt_count, last_error, created_at_ms, updated_at_ms
     FROM sdk_outbox WHERE idem_key = ?`,
  );
  const stmtListOutboxByStatus = db.prepare(
    `SELECT id, idem_key, account_id, alias_id, text, quoted_message_id, token_role, status,
            gateway_outbox_id, gateway_message_id, attempt_count, last_error, created_at_ms, updated_at_ms
     FROM sdk_outbox WHERE status = ? ORDER BY id ASC LIMIT ?`,
  );
  const stmtCountOutboxByStatus = db.prepare(
    `SELECT COUNT(*) AS cnt FROM sdk_outbox WHERE status = ?`,
  );
  const stmtMarkOutboxSent = db.prepare(
    `UPDATE sdk_outbox
     SET status = 'sent', gateway_outbox_id = ?, gateway_message_id = ?, last_error = NULL, updated_at_ms = ?
     WHERE id = ?`,
  );
  const stmtMarkOutboxDryRun = db.prepare(
    `UPDATE sdk_outbox SET status = 'dry_run', last_error = NULL, updated_at_ms = ? WHERE id = ?`,
  );
  const stmtMarkOutboxBlockedMandate = db.prepare(
    `UPDATE sdk_outbox
     SET status = 'blocked_mandate', attempt_count = attempt_count + 1, last_error = ?, updated_at_ms = ?
     WHERE id = ?`,
  );
  const stmtMarkOutboxFailedPermanent = db.prepare(
    `UPDATE sdk_outbox
     SET status = 'failed_permanent', attempt_count = attempt_count + 1, last_error = ?, updated_at_ms = ?
     WHERE id = ?`,
  );
  const stmtRecordOutboxFailure = db.prepare(
    `UPDATE sdk_outbox
     SET attempt_count = attempt_count + 1, last_error = ?, updated_at_ms = ?
     WHERE id = ?`,
  );

  const stmtGetCursor = db.prepare(
    `SELECT account_id, cursor, cursor_expired, updated_at_ms FROM sdk_cursor WHERE account_id = ?`,
  );
  const stmtUpsertCursor = db.prepare(
    `INSERT INTO sdk_cursor (account_id, cursor, cursor_expired, updated_at_ms)
     VALUES (?, ?, 0, ?)
     ON CONFLICT(account_id) DO UPDATE SET
       cursor = excluded.cursor,
       cursor_expired = 0,
       updated_at_ms = excluded.updated_at_ms`,
  );
  const stmtMarkCursorExpired = db.prepare(
    `INSERT INTO sdk_cursor (account_id, cursor, cursor_expired, updated_at_ms)
     VALUES (?, NULL, 1, ?)
     ON CONFLICT(account_id) DO UPDATE SET
       cursor_expired = 1,
       updated_at_ms = excluded.updated_at_ms`,
  );
  const stmtCountExpiredCursors = db.prepare(
    `SELECT COUNT(*) AS cnt FROM sdk_cursor WHERE cursor_expired = 1`,
  );

  const stmtGetScheduleRun = db.prepare(
    `SELECT schedule_id, slot_iso, status, outbox_idem_key, error, recorded_at_ms
     FROM sdk_schedule_runs WHERE schedule_id = ? AND slot_iso = ?`,
  );
  const stmtInsertScheduleRun = db.prepare(
    `INSERT OR IGNORE INTO sdk_schedule_runs
       (schedule_id, slot_iso, status, outbox_idem_key, error, recorded_at_ms)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  const stmtListAllScheduleRuns = db.prepare(
    `SELECT schedule_id, slot_iso, status, outbox_idem_key, error, recorded_at_ms
     FROM sdk_schedule_runs ORDER BY recorded_at_ms DESC LIMIT ?`,
  );
  const stmtListScheduleRunsById = db.prepare(
    `SELECT schedule_id, slot_iso, status, outbox_idem_key, error, recorded_at_ms
     FROM sdk_schedule_runs WHERE schedule_id = ? ORDER BY recorded_at_ms DESC LIMIT ?`,
  );
  const stmtScheduleRunCounts = db.prepare(
    `SELECT status, COUNT(*) AS cnt FROM sdk_schedule_runs WHERE schedule_id = ? GROUP BY status`,
  );

  const stmtInsertConditionMonitor = db.prepare(
    `INSERT OR IGNORE INTO sdk_condition_monitors
       (monitor_id, incident_key, status, outbox_idem_key, recorded_at_ms)
     VALUES (?, ?, ?, ?, ?)`,
  );
  const stmtListRecentConditionMonitors = db.prepare(
    `SELECT monitor_id, incident_key, status, outbox_idem_key, recorded_at_ms
     FROM sdk_condition_monitors ORDER BY recorded_at_ms DESC LIMIT ?`,
  );

  const stmtInsertDeliveryFeed = db.prepare(
    `INSERT OR IGNORE INTO sdk_delivery_feed
       (channel_id, channel_kind, event_id, event_type, title, body, occurred_at_ms, scheduled_at_ms,
        scheduled_end_at_ms, all_day_date, location, metadata_json, read_at_ms, created_at_ms)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
  );
  const stmtGetDeliveryFeed = db.prepare(
    `SELECT id, channel_id, channel_kind, event_id, event_type, title, body, occurred_at_ms,
            scheduled_at_ms, scheduled_end_at_ms, all_day_date, location, metadata_json, read_at_ms, created_at_ms
     FROM sdk_delivery_feed WHERE channel_id = ? AND event_id = ?`,
  );
  const stmtMarkDeliveryFeedRead = db.prepare(
    `UPDATE sdk_delivery_feed SET read_at_ms = ? WHERE channel_id = ? AND event_id = ? AND read_at_ms IS NULL`,
  );

  const store: AgentStore = {
    db,
    dbPath,
    lockPath: acquiredLock?.resolvedPath ?? null,

    inTransaction<T>(fn: () => T): T {
      if (txDepth === 0) {
        db.exec('BEGIN IMMEDIATE');
        txDepth += 1;
        try {
          const result = fn();
          db.exec('COMMIT');
          return result;
        } catch (err: unknown) {
          try {
            db.exec('ROLLBACK');
          } catch {
            // Best-effort rollback if connection already aborted transaction.
          }
          throw err;
        } finally {
          txDepth -= 1;
        }
      }

      const spName = `sdk_sp_${txDepth}`;
      db.exec(`SAVEPOINT ${spName}`);
      txDepth += 1;
      try {
        const result = fn();
        db.exec(`RELEASE SAVEPOINT ${spName}`);
        return result;
      } catch (err: unknown) {
        try {
          db.exec(`ROLLBACK TO SAVEPOINT ${spName}`);
          db.exec(`RELEASE SAVEPOINT ${spName}`);
        } catch {
          // Ignore rollback errors if outer transaction was aborted.
        }
        throw err;
      } finally {
        txDepth -= 1;
      }
    },

    close(): void {
      if (closed) {
        return;
      }
      closed = true;
      try {
        db.close();
      } finally {
        if (acquiredLock !== null) {
          releaseInstanceLock(acquiredLock.resolvedPath, acquiredLock.instanceId);
        }
      }
    },

    insertInboxIfAbsent(row): boolean {
      const res = stmtInsertInbox.run(
        row.messageId,
        row.aliasId,
        Math.trunc(row.occurredAtMs),
        row.status,
        Math.trunc(row.createdAtMs ?? Date.now()),
      );
      return Number(res.changes) > 0;
    },

    updateInboxStatus(messageId, status): void {
      stmtUpdateInboxStatus.run(status, messageId);
    },

    getInboxRow(messageId): InboxRow | null {
      const raw = stmtGetInbox.get(messageId) as Record<string, unknown> | undefined;
      return raw !== undefined ? mapInboxRow(raw) : null;
    },

    enqueueOutbox(input): { readonly inserted: boolean; readonly row: OutboxRow } {
      const now = Math.trunc(input.nowMs ?? Date.now());
      const res = stmtInsertOutbox.run(
        input.idemKey,
        input.accountId,
        input.aliasId,
        input.text,
        input.quotedMessageId ?? null,
        input.tokenRole,
        now,
        now,
      );
      const inserted = Number(res.changes) > 0;
      const row = store.getOutboxByIdemKey(input.idemKey);
      if (row === null) {
        throw new AgentSdkError(
          'ERR_INTERNAL',
          `Failed to load outbox row after enqueue for idemKey '${input.idemKey}'`,
        );
      }
      return { inserted, row };
    },

    listPendingOutbox(limit = 50): OutboxRow[] {
      return store.listOutboxByStatus('pending', limit);
    },

    listOutboxByStatus(status, limit = 50): OutboxRow[] {
      const rows = stmtListOutboxByStatus.all(status, Math.trunc(limit)) as Record<
        string,
        unknown
      >[];
      return rows.map(mapOutboxRow);
    },

    getOutboxByIdemKey(idemKey): OutboxRow | null {
      const raw = stmtGetOutboxByIdemKey.get(idemKey) as Record<string, unknown> | undefined;
      return raw !== undefined ? mapOutboxRow(raw) : null;
    },

    countOutboxByStatus(status): number {
      const raw = stmtCountOutboxByStatus.get(status) as Record<string, unknown> | undefined;
      return raw !== undefined ? asNumber(raw.cnt) : 0;
    },

    markOutboxSent(id, meta): void {
      stmtMarkOutboxSent.run(
        meta.gatewayOutboxId ?? null,
        meta.gatewayMessageId ?? null,
        Math.trunc(meta.updatedAtMs ?? Date.now()),
        id,
      );
    },

    markOutboxDryRun(id, updatedAtMs): void {
      stmtMarkOutboxDryRun.run(Math.trunc(updatedAtMs ?? Date.now()), id);
    },

    markOutboxBlockedMandate(id, errorMessage, updatedAtMs): void {
      stmtMarkOutboxBlockedMandate.run(errorMessage, Math.trunc(updatedAtMs ?? Date.now()), id);
    },

    markOutboxFailedPermanent(id, errorMessage, updatedAtMs): void {
      stmtMarkOutboxFailedPermanent.run(errorMessage, Math.trunc(updatedAtMs ?? Date.now()), id);
    },

    recordOutboxAttemptFailure(id, errorMessage, updatedAtMs): void {
      stmtRecordOutboxFailure.run(errorMessage, Math.trunc(updatedAtMs ?? Date.now()), id);
    },

    getCursor(accountId): CursorRow | null {
      const raw = stmtGetCursor.get(accountId) as Record<string, unknown> | undefined;
      return raw !== undefined ? mapCursorRow(raw) : null;
    },

    setCursor(accountId, cursor, updatedAtMs): void {
      stmtUpsertCursor.run(accountId, cursor, Math.trunc(updatedAtMs ?? Date.now()));
    },

    markCursorExpired(accountId, updatedAtMs): void {
      stmtMarkCursorExpired.run(accountId, Math.trunc(updatedAtMs ?? Date.now()));
    },

    hasAnyCursorExpired(): boolean {
      const raw = stmtCountExpiredCursors.get() as Record<string, unknown> | undefined;
      return raw !== undefined ? asNumber(raw.cnt) > 0 : false;
    },

    getScheduleRun(scheduleId, slotIso): ScheduleRunRow | null {
      const raw = stmtGetScheduleRun.get(scheduleId, slotIso) as
        | Record<string, unknown>
        | undefined;
      return raw !== undefined ? mapScheduleRunRow(raw) : null;
    },

    insertScheduleRunIfAbsent(row): boolean {
      const res = stmtInsertScheduleRun.run(
        row.scheduleId,
        row.slotIso,
        row.status,
        row.outboxIdemKey ?? null,
        row.error ?? null,
        Math.trunc(row.recordedAtMs ?? Date.now()),
      );
      return Number(res.changes) > 0;
    },

    listScheduleRuns(scheduleId, limit = 50): ScheduleRunRow[] {
      const rows = (
        scheduleId !== undefined
          ? stmtListScheduleRunsById.all(scheduleId, Math.trunc(limit))
          : stmtListAllScheduleRuns.all(Math.trunc(limit))
      ) as Record<string, unknown>[];
      return rows.map(mapScheduleRunRow);
    },

    getScheduleRunSummary(scheduleId): ScheduleRunSummary {
      const recent = store.listScheduleRuns(scheduleId, 1);
      const counts = stmtScheduleRunCounts.all(scheduleId) as Record<string, unknown>[];
      let queuedCount = 0;
      let expiredCount = 0;
      let skippedCount = 0;
      let errorCount = 0;

      for (const row of counts) {
        const status = asString(row.status) as ScheduleRunStatus;
        const cnt = asNumber(row.cnt);
        switch (status) {
          case 'queued':
            queuedCount = cnt;
            break;
          case 'expired':
            expiredCount = cnt;
            break;
          case 'skipped':
            skippedCount = cnt;
            break;
          case 'error':
            errorCount = cnt;
            break;
        }
      }

      return {
        lastRun: recent[0] ?? null,
        queuedCount,
        expiredCount,
        skippedCount,
        errorCount,
      };
    },

    insertConditionMonitorIfAbsent(row): boolean {
      const res = stmtInsertConditionMonitor.run(
        row.monitorId,
        row.incidentKey,
        row.status,
        row.outboxIdemKey ?? null,
        Math.trunc(row.recordedAtMs ?? Date.now()),
      );
      return Number(res.changes) > 0;
    },

    listRecentConditionMonitors(limit = 20): ConditionMonitorRow[] {
      const rows = stmtListRecentConditionMonitors.all(Math.trunc(limit)) as Record<
        string,
        unknown
      >[];
      return rows.map(mapConditionMonitorRow);
    },

    insertDeliveryFeedIfAbsent(input): { readonly inserted: boolean; readonly row: DeliveryFeedRow } {
      const now = Math.trunc(input.createdAtMs ?? Date.now());
      const metadataJson =
        input.metadata !== undefined && input.metadata !== null
          ? JSON.stringify(input.metadata)
          : null;
      const res = stmtInsertDeliveryFeed.run(
        input.channelId,
        input.channelKind,
        input.eventId,
        input.eventType,
        input.title,
        input.body,
        Math.trunc(input.occurredAtMs),
        input.scheduledAtMs !== undefined && input.scheduledAtMs !== null
          ? Math.trunc(input.scheduledAtMs)
          : null,
        input.scheduledEndAtMs !== undefined && input.scheduledEndAtMs !== null
          ? Math.trunc(input.scheduledEndAtMs)
          : null,
        input.allDayDate ?? null,
        input.location ?? null,
        metadataJson,
        now,
      );
      const inserted = Number(res.changes) > 0;
      const row = store.getDeliveryFeedEntry(input.channelId, input.eventId);
      if (row === null) {
        throw new AgentSdkError(
          'ERR_INTERNAL',
          `Failed to load delivery feed row after insert for channel '${input.channelId}' event '${input.eventId}'`,
        );
      }
      return { inserted, row };
    },

    getDeliveryFeedEntry(channelId, eventId): DeliveryFeedRow | null {
      const raw = stmtGetDeliveryFeed.get(channelId, eventId) as
        | Record<string, unknown>
        | undefined;
      return raw !== undefined ? mapDeliveryFeedRow(raw) : null;
    },

    listDeliveryFeed(options): DeliveryFeedRow[] {
      const conditions: string[] = ['channel_id = ?'];
      const params: (string | number)[] = [options.channelId];

      if (options.sinceMs !== undefined) {
        conditions.push('occurred_at_ms >= ?');
        params.push(Math.trunc(options.sinceMs));
      }
      if (options.eventType !== undefined) {
        conditions.push('event_type = ?');
        params.push(options.eventType);
      }
      if (options.unreadOnly === true) {
        conditions.push('read_at_ms IS NULL');
      }

      const limit = Math.max(1, Math.trunc(options.limit ?? 100));
      params.push(limit);

      const sql = `
        SELECT id, channel_id, channel_kind, event_id, event_type, title, body, occurred_at_ms,
               scheduled_at_ms, scheduled_end_at_ms, all_day_date, location, metadata_json, read_at_ms, created_at_ms
        FROM sdk_delivery_feed
        WHERE ${conditions.join(' AND ')}
        ORDER BY occurred_at_ms DESC, id DESC
        LIMIT ?
      `;
      const rows = db.prepare(sql).all(...params) as Record<string, unknown>[];
      return rows.map(mapDeliveryFeedRow);
    },

    markDeliveryFeedRead(channelId, eventId, readAtMs): boolean {
      const res = stmtMarkDeliveryFeedRead.run(
        Math.trunc(readAtMs ?? Date.now()),
        channelId,
        eventId,
      );
      return Number(res.changes) > 0;
    },
  };

  return store;
}
