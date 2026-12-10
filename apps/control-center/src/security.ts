import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

export const DEFAULT_CONTROL_CENTER_HOST = '127.0.0.1';
export const DEFAULT_CONTROL_CENTER_PORT = 8795;
export const DEFAULT_OWNER_BRIDGE_URL = 'http://127.0.0.1:8790';
export const DEFAULT_MAX_BODY_BYTES = 512 * 1024; // 512 KiB

export type ControlCenterErrorCode =
  | 'ERR_NON_LOOPBACK_BIND'
  | 'ERR_INVALID_URL'
  | 'ERR_FORBIDDEN_HOST'
  | 'ERR_FORBIDDEN_ORIGIN'
  | 'ERR_CSRF_INVALID'
  | 'ERR_VALIDATION'
  | 'ERR_PAYLOAD_TOO_LARGE'
  | 'ERR_NOT_PAIRED'
  | 'ERR_BRIDGE_REQUEST'
  | 'ERR_POLICY_DENIED'
  | 'ERR_INVARIANT_I7';

export class ControlCenterError extends Error {
  readonly code: ControlCenterErrorCode;
  readonly statusCode: number;
  readonly details?: Readonly<Record<string, unknown>>;

  constructor(
    code: ControlCenterErrorCode,
    message: string,
    options?: {
      readonly statusCode?: number;
      readonly details?: Readonly<Record<string, unknown>>;
      readonly cause?: unknown;
    },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'ControlCenterError';
    this.code = code;
    this.statusCode = options?.statusCode ?? 400;
    if (options?.details !== undefined) {
      this.details = options.details;
    }
  }
}

export function isControlCenterError(value: unknown): value is ControlCenterError {
  return value instanceof ControlCenterError;
}

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['127.0.0.1', 'localhost', '::1']);
const MUTATING_METHODS: ReadonlySet<string> = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Enforces strictly loopback-only binding for the Control Center BFF.
 * Refuses `0.0.0.0`, `::`, LAN IP addresses, or external hostnames.
 */
export function assertLoopbackBindHost(host: string): string {
  const normalized = host.trim().toLowerCase();
  if (!LOOPBACK_HOSTS.has(normalized)) {
    throw new ControlCenterError(
      'ERR_NON_LOOPBACK_BIND',
      `Control Center MUST bind exclusively to loopback ('127.0.0.1', 'localhost', or '::1'); refusing '${host}'`,
      { statusCode: 500, details: { host } },
    );
  }
  return normalized;
}

/**
 * Enforces that an upstream Owner HTTP Bridge or Domain MCP URL is strictly loopback HTTP.
 */
export function assertLoopbackUrl(rawUrl: string, label: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch (cause: unknown) {
    throw new ControlCenterError('ERR_INVALID_URL', `${label} is not a valid URL: '${rawUrl}'`, {
      statusCode: 400,
      cause,
    });
  }

  if (parsed.protocol !== 'http:') {
    throw new ControlCenterError(
      'ERR_INVALID_URL',
      `${label} must use http:// on loopback (got '${parsed.protocol}')`,
      { statusCode: 400 },
    );
  }

  if (parsed.username !== '' || parsed.password !== '') {
    throw new ControlCenterError(
      'ERR_INVALID_URL',
      `${label} must not embed credentials in the URL`,
      { statusCode: 400 },
    );
  }

  const hostname = parsed.hostname.toLowerCase();
  const normalizedHostname =
    hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
  if (!LOOPBACK_HOSTS.has(normalizedHostname)) {
    throw new ControlCenterError(
      'ERR_INVALID_URL',
      `${label} must point to a loopback host ('127.0.0.1', 'localhost', or '::1'); got '${parsed.hostname}'`,
      { statusCode: 400 },
    );
  }

  return parsed;
}

export function buildAllowedLoopbackHosts(port: number): readonly string[] {
  return Object.freeze([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]);
}

export function buildAllowedLoopbackOrigins(port: number): readonly string[] {
  return Object.freeze([
    `http://127.0.0.1:${port}`,
    `http://localhost:${port}`,
    `http://[::1]:${port}`,
  ]);
}

function countRawHeader(rawHeaders: readonly string[], lowerName: string): number {
  let count = 0;
  for (let i = 0; i < rawHeaders.length; i += 2) {
    if (rawHeaders[i]?.toLowerCase() === lowerName) {
      count += 1;
    }
  }
  return count;
}

/**
 * Pre-handler middleware verifying Host, Origin, and Sec-Fetch-Site headers.
 * Rejects any non-loopback Host or foreign Origin with HTTP 403.
 */
export function validateLoopbackRequest(
  req: IncomingMessage,
  allowedHosts: readonly string[],
  allowedOrigins: readonly string[],
): ControlCenterError | null {
  const hostCount = countRawHeader(req.rawHeaders, 'host');
  if (hostCount !== 1) {
    return new ControlCenterError('ERR_FORBIDDEN_HOST', 'Missing or duplicate Host header', {
      statusCode: 403,
    });
  }

  const hostHeader = req.headers.host;
  if (typeof hostHeader !== 'string' || hostHeader.length === 0 || /\s/.test(hostHeader)) {
    return new ControlCenterError('ERR_FORBIDDEN_HOST', 'Invalid Host header', {
      statusCode: 403,
    });
  }

  const normalizedHost = hostHeader.toLowerCase();
  const hostAllowed = allowedHosts.some((candidate) => candidate.toLowerCase() === normalizedHost);
  if (!hostAllowed) {
    return new ControlCenterError(
      'ERR_FORBIDDEN_HOST',
      'Non-loopback or unexpected Host header rejected',
      { statusCode: 403 },
    );
  }

  const originCount = countRawHeader(req.rawHeaders, 'origin');
  if (originCount > 1) {
    return new ControlCenterError('ERR_FORBIDDEN_ORIGIN', 'Duplicate Origin header rejected', {
      statusCode: 403,
    });
  }

  if (originCount === 1 || req.headers.origin !== undefined) {
    const originHeader = req.headers.origin;
    if (typeof originHeader !== 'string' || originHeader.trim().length === 0) {
      return new ControlCenterError('ERR_FORBIDDEN_ORIGIN', 'Empty or invalid Origin header', {
        statusCode: 403,
      });
    }
    const normalizedOrigin = originHeader.trim().toLowerCase();
    const originAllowed = allowedOrigins.some(
      (candidate) => candidate.toLowerCase() === normalizedOrigin,
    );
    if (!originAllowed) {
      return new ControlCenterError(
        'ERR_FORBIDDEN_ORIGIN',
        'Cross-origin request rejected; only same-origin loopback requests are permitted',
        { statusCode: 403 },
      );
    }
  }

  const fetchSiteHeader = req.headers['sec-fetch-site'];
  if (typeof fetchSiteHeader === 'string') {
    const normalizedSite = fetchSiteHeader.trim().toLowerCase();
    if (normalizedSite !== 'same-origin' && normalizedSite !== 'none') {
      return new ControlCenterError(
        'ERR_FORBIDDEN_ORIGIN',
        'Cross-site browser request rejected by Sec-Fetch-Site policy',
        { statusCode: 403 },
      );
    }
  }

  return null;
}

export function generateCsrfToken(): string {
  return crypto.randomBytes(32).toString('hex');
}

function constantTimeStringEqual(a: string, b: string): boolean {
  const digestA = crypto.createHash('sha256').update(a, 'utf8').digest();
  const digestB = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(digestA, digestB);
}

/**
 * Validates the per-process CSRF token on every mutating HTTP method.
 */
export function validateCsrfForMutation(
  req: IncomingMessage,
  expectedCsrfToken: string,
): ControlCenterError | null {
  const method = (req.method ?? 'GET').toUpperCase();
  if (!MUTATING_METHODS.has(method)) {
    return null;
  }

  const csrfHeaderCount = countRawHeader(req.rawHeaders, 'x-csrf-token');
  if (csrfHeaderCount !== 1) {
    return new ControlCenterError(
      'ERR_CSRF_INVALID',
      'Missing or duplicate x-csrf-token header on mutating request',
      { statusCode: 403 },
    );
  }

  const provided = req.headers['x-csrf-token'];
  if (typeof provided !== 'string' || provided.length === 0) {
    return new ControlCenterError('ERR_CSRF_INVALID', 'Invalid x-csrf-token header', {
      statusCode: 403,
    });
  }

  if (!constantTimeStringEqual(provided, expectedCsrfToken)) {
    return new ControlCenterError('ERR_CSRF_INVALID', 'CSRF token verification failed', {
      statusCode: 403,
    });
  }

  return null;
}

export function applySecurityHeaders(res: ServerResponse, isHtml = false): void {
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  if (isHtml) {
    res.setHeader(
      'Content-Security-Policy',
      [
        "default-src 'self'",
        "script-src 'self' 'unsafe-inline'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data:",
        "connect-src 'self'",
        "font-src 'none'",
        "object-src 'none'",
        "base-uri 'none'",
        "form-action 'self'",
        "frame-ancestors 'none'",
      ].join('; '),
    );
  }
}

export function escapeHtml(input: string): string {
  return input
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

const SENSITIVE_KEY_PATTERN =
  /secret|token|passphrase|password|totp|stepup|authorization|pairing|cookie|qr/i;

/**
 * Redacts sensitive keys and known secret prefixes (`obs_*`, `obp_*`, `wat_*`) before logging.
 */
export function redactForLogs(value: unknown, depth = 0): unknown {
  if (depth > 6) {
    return '[REDACTED_DEPTH]';
  }
  if (typeof value === 'string') {
    return value.replace(/\b(?:obs|obp|wat)_[A-Za-z0-9._-]+\b/g, '[REDACTED_SECRET]');
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactForLogs(item, depth + 1));
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value)) {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        out[key] = '[REDACTED]';
      } else {
        out[key] = redactForLogs(val, depth + 1);
      }
    }
    return out;
  }
  return value;
}

export async function readJsonBody(
  req: IncomingMessage,
  maxBytes: number = DEFAULT_MAX_BODY_BYTES,
): Promise<unknown> {
  const contentLengthHeader = req.headers['content-length'];
  if (typeof contentLengthHeader === 'string' && contentLengthHeader.trim() !== '') {
    const trimmed = contentLengthHeader.trim();
    if (!/^\d+$/.test(trimmed)) {
      throw new ControlCenterError('ERR_VALIDATION', 'Invalid Content-Length header', {
        statusCode: 400,
      });
    }
    const declaredLength = Number(trimmed);
    if (!Number.isSafeInteger(declaredLength) || declaredLength > maxBytes) {
      throw new ControlCenterError(
        'ERR_PAYLOAD_TOO_LARGE',
        `Request body exceeds limit of ${maxBytes} bytes`,
        { statusCode: 413 },
      );
    }
  }

  const chunks: Buffer[] = [];
  let totalBytes = 0;

  await new Promise<void>((resolve, reject) => {
    let settled = false;

    const fail = (error: Error): void => {
      if (settled) return;
      settled = true;
      req.removeListener('data', onData);
      req.removeListener('end', onEnd);
      req.removeListener('error', onError);
      req.removeListener('aborted', onAborted);
      reject(error);
    };

    const onData = (chunk: Buffer | string): void => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8');
      totalBytes += buf.byteLength;
      if (totalBytes > maxBytes) {
        req.pause();
        fail(
          new ControlCenterError(
            'ERR_PAYLOAD_TOO_LARGE',
            `Request body exceeds limit of ${maxBytes} bytes`,
            { statusCode: 413 },
          ),
        );
        return;
      }
      chunks.push(buf);
    };

    const onEnd = (): void => {
      if (settled) return;
      settled = true;
      resolve();
    };

    const onError = (): void => {
      fail(
        new ControlCenterError('ERR_VALIDATION', 'Failed to read request body', {
          statusCode: 400,
        }),
      );
    };

    const onAborted = (): void => {
      fail(
        new ControlCenterError('ERR_VALIDATION', 'Request aborted while reading body', {
          statusCode: 400,
        }),
      );
    };

    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
    req.on('aborted', onAborted);
  });

  if (totalBytes === 0) {
    return {};
  }

  const rawText = Buffer.concat(chunks).toString('utf8').trim();
  if (rawText.length === 0) {
    return {};
  }

  try {
    return JSON.parse(rawText) as unknown;
  } catch (cause: unknown) {
    throw new ControlCenterError('ERR_VALIDATION', 'Request body must be valid JSON', {
      statusCode: 400,
      cause,
    });
  }
}
