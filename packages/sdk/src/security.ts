import { createHash, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import { AgentSdkError, type AgentMessage, type UntrustedText } from './types.js';

export const DEFAULT_WHATSAPP_MAX_LENGTH = 3500;
export const MAX_FUTURE_TIMESTAMP_SKEW_MS = 5 * 60 * 1000;

export function wrapUntrustedText(text: string): UntrustedText {
  return Object.freeze({
    untrusted: true as const,
    text,
  });
}

function serializeCanonical(value: unknown, seen: WeakSet<object>): string {
  if (value === null) {
    return 'null';
  }

  switch (typeof value) {
    case 'boolean':
      return value ? 'true' : 'false';
    case 'number':
      if (!Number.isFinite(value)) {
        throw new AgentSdkError(
          'ERR_VALIDATION',
          'RFC 8785 canonical JSON does not allow NaN or Infinity numbers',
        );
      }
      return Object.is(value, -0) ? '0' : JSON.stringify(value);
    case 'string':
      return JSON.stringify(value);
    case 'undefined':
    case 'bigint':
    case 'symbol':
    case 'function':
      throw new AgentSdkError(
        'ERR_VALIDATION',
        `RFC 8785 canonical JSON cannot serialize value of type '${typeof value}'`,
      );
    case 'object': {
      if (seen.has(value)) {
        throw new AgentSdkError('ERR_VALIDATION', 'Circular reference detected in canonicalJson');
      }

      const maybeToJson = (value as { toJSON?: unknown }).toJSON;
      if (typeof maybeToJson === 'function') {
        seen.add(value);
        try {
          const converted = (maybeToJson as (this: unknown) => unknown).call(value);
          return serializeCanonical(converted, seen);
        } finally {
          seen.delete(value);
        }
      }

      seen.add(value);
      try {
        if (Array.isArray(value)) {
          const parts: string[] = [];
          for (const item of value) {
            if (item === undefined) {
              parts.push('null');
            } else {
              parts.push(serializeCanonical(item, seen));
            }
          }
          return `[${parts.join(',')}]`;
        }

        const record = value as Record<string, unknown>;
        // RFC 8785 §3.2.3: sort property names by UTF-16 code units.
        const keys = Object.keys(record).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
        const entries: string[] = [];
        for (const key of keys) {
          const propVal = record[key];
          if (propVal === undefined) {
            continue;
          }
          entries.push(`${JSON.stringify(key)}:${serializeCanonical(propVal, seen)}`);
        }
        return `{${entries.join(',')}}`;
      } finally {
        seen.delete(value);
      }
    }
    default:
      throw new AgentSdkError('ERR_VALIDATION', 'Unsupported value in canonicalJson');
  }
}

/**
 * Deterministic RFC 8785 (JCS) JSON serialization for content-bound approvals (I3).
 */
export function canonicalJson(value: unknown): string {
  return serializeCanonical(value, new WeakSet<object>());
}

export function sha256Hex(input: string | Uint8Array): string {
  return createHash('sha256').update(input).digest('hex');
}

export function sha256Digest(input: string | Uint8Array): Buffer {
  return createHash('sha256').update(input).digest();
}

export function constantTimeHashEqual(a: Buffer, b: Buffer): boolean {
  if (a.byteLength !== b.byteLength) {
    return false;
  }
  return timingSafeEqual(a, b);
}

export type HumanDeviceOriginRejectionReason =
  | 'not_inbound'
  | 'not_device_origin'
  | 'missing_participant'
  | 'participant_not_allowed'
  | 'stale_message'
  | 'invalid_timestamp';

export type HumanDeviceOriginVerificationResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: HumanDeviceOriginRejectionReason };

export interface VerifyHumanDeviceOriginOptions {
  readonly allowedParticipantAliasIds: readonly string[];
  readonly maxAgeMs: number;
  readonly nowMs?: number;
}

/**
 * Verifies I2/I6 human-originated device confirmation/command requirements:
 * - inbound message
 * - origin === 'device' (rejects gateway-originated self-forgery)
 * - participantAliasId present and in allowedParticipantAliasIds
 * - valid timestamp, not > 5 min in the future, and age <= maxAgeMs
 */
export function verifyHumanDeviceOrigin(
  message: AgentMessage,
  opts: VerifyHumanDeviceOriginOptions,
): HumanDeviceOriginVerificationResult {
  if (message.direction !== 'inbound') {
    return { ok: false, reason: 'not_inbound' };
  }

  if (message.origin !== 'device') {
    return { ok: false, reason: 'not_device_origin' };
  }

  const participantId = message.participantAliasId?.trim();
  if (participantId === undefined || participantId.length === 0) {
    return { ok: false, reason: 'missing_participant' };
  }

  if (!opts.allowedParticipantAliasIds.includes(participantId)) {
    return { ok: false, reason: 'participant_not_allowed' };
  }

  const occurredAtMs = Date.parse(message.timestamp);
  if (!Number.isFinite(occurredAtMs)) {
    return { ok: false, reason: 'invalid_timestamp' };
  }

  const nowMs = opts.nowMs ?? Date.now();
  if (!Number.isFinite(nowMs)) {
    return { ok: false, reason: 'invalid_timestamp' };
  }

  if (occurredAtMs - nowMs > MAX_FUTURE_TIMESTAMP_SKEW_MS) {
    return { ok: false, reason: 'invalid_timestamp' };
  }

  if (!Number.isFinite(opts.maxAgeMs) || opts.maxAgeMs < 0 || nowMs - occurredAtMs > opts.maxAgeMs) {
    return { ok: false, reason: 'stale_message' };
  }

  return { ok: true };
}

export interface ReadSecretFileOptions {
  readonly allowInsecurePermissions?: boolean;
}

/**
 * Reads a secret from disk, enforcing owner-only permissions (mode & 0o077 === 0)
 * unless explicitly opted out for tests, and rejecting empty files.
 */
export function readSecretFile(filePath: string, opts?: ReadSecretFileOptions): string {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
  } catch (err: unknown) {
    throw new AgentSdkError('ERR_SECRET_INVALID', `Unable to stat secret file: ${filePath}`, {
      details: { filePath },
      cause: err,
    });
  }

  if (!stat.isFile()) {
    throw new AgentSdkError('ERR_SECRET_INVALID', `Secret path is not a regular file: ${filePath}`, {
      details: { filePath },
    });
  }

  const mode = stat.mode & 0o777;
  if (opts?.allowInsecurePermissions !== true && (mode & 0o077) !== 0) {
    throw new AgentSdkError(
      'ERR_SECRET_PERMISSIONS',
      `Secret file '${filePath}' has insecure mode 0${mode.toString(8)}; expected owner-only permissions (0600 or 0400)`,
      { details: { filePath, mode: `0${mode.toString(8)}` } },
    );
  }

  let content: string;
  try {
    content = fs.readFileSync(filePath, 'utf8').trim();
  } catch (err: unknown) {
    throw new AgentSdkError('ERR_SECRET_INVALID', `Unable to read secret file: ${filePath}`, {
      details: { filePath },
      cause: err,
    });
  }

  if (content.length === 0) {
    throw new AgentSdkError('ERR_SECRET_INVALID', `Secret file is empty: ${filePath}`, {
      details: { filePath },
    });
  }

  return content;
}

const DEFAULT_TRUNCATION_SUFFIX = '\n…[truncated]';

/**
 * Code-point-safe WhatsApp text truncation (default 3500 chars) with clean suffix.
 */
export function fitWhatsAppText(
  text: string,
  maxLength: number = DEFAULT_WHATSAPP_MAX_LENGTH,
): string {
  if (!Number.isInteger(maxLength) || maxLength < 1) {
    throw new AgentSdkError('ERR_VALIDATION', 'maxLength must be a positive integer', {
      details: { maxLength },
    });
  }

  const codePoints = Array.from(text);
  if (codePoints.length <= maxLength) {
    return text;
  }

  const suffix =
    maxLength > DEFAULT_TRUNCATION_SUFFIX.length ? DEFAULT_TRUNCATION_SUFFIX : '…';
  const suffixPoints = Array.from(suffix);

  if (maxLength <= suffixPoints.length) {
    return suffixPoints.slice(0, maxLength).join('');
  }

  const budget = maxLength - suffixPoints.length;
  const candidate = codePoints.slice(0, budget).join('');

  // Prefer breaking cleanly on a newline or space within the final 15% of the budget.
  const minBreakIndex = Math.floor(candidate.length * 0.85);
  const lastNewline = candidate.lastIndexOf('\n');
  if (lastNewline >= minBreakIndex) {
    return `${candidate.slice(0, lastNewline).trimEnd()}${suffix}`;
  }
  const lastSpace = candidate.lastIndexOf(' ');
  if (lastSpace >= minBreakIndex) {
    return `${candidate.slice(0, lastSpace).trimEnd()}${suffix}`;
  }

  return `${candidate.trimEnd()}${suffix}`;
}
