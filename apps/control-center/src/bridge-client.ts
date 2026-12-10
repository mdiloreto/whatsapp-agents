import { z } from 'zod';
import {
  assertLoopbackUrl,
  ControlCenterError,
  DEFAULT_OWNER_BRIDGE_URL,
  redactForLogs,
} from './security.js';

const BridgePairResponseSchema = z.object({
  sessionSecret: z.string().min(1),
  expiresAt: z.string().min(1).optional(),
  ttlSeconds: z.number().int().positive().optional(),
});

export interface BridgeSessionStatus {
  readonly paired: boolean;
  readonly expiresAt: string | null;
  readonly ttlSeconds: number | null;
  readonly bridgeUrl: string;
}

export interface BridgeJsonResult {
  readonly status: number;
  readonly body: unknown;
}

export interface OwnerBridgeClientOptions {
  readonly bridgeUrl?: string;
  readonly requestTimeoutMs?: number;
}

/**
 * Strictly loopback HTTP client for `wa-mcp-gateway` V1.2's opt-in Owner HTTP Bridge.
 *
 * Security guarantees:
 * - `sessionSecret` (`obs_*`) is kept in private ES class fields in process memory only.
 * - `toJSON()` and public accessors never return `obs_*`.
 * - Step-up payloads are forwarded per request and never cached in memory or on disk.
 */
export class OwnerBridgeClient {
  readonly bridgeUrl: string;
  private readonly baseUrl: URL;
  private readonly requestTimeoutMs: number;
  #sessionSecret: string | null = null;
  #expiresAt: string | null = null;
  #ttlSeconds: number | null = null;

  constructor(options: OwnerBridgeClientOptions = {}) {
    const rawUrl = options.bridgeUrl ?? DEFAULT_OWNER_BRIDGE_URL;
    this.baseUrl = assertLoopbackUrl(rawUrl, 'Owner HTTP Bridge URL');
    this.bridgeUrl = this.baseUrl.origin;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 15_000;
  }

  toJSON(): BridgeSessionStatus {
    return this.getSessionStatus();
  }

  isPaired(): boolean {
    return this.#sessionSecret !== null;
  }

  getSessionStatus(): BridgeSessionStatus {
    return {
      paired: this.#sessionSecret !== null,
      expiresAt: this.#expiresAt,
      ttlSeconds: this.#ttlSeconds,
      bridgeUrl: this.bridgeUrl,
    };
  }

  private requireSessionSecret(): string {
    if (this.#sessionSecret === null) {
      throw new ControlCenterError(
        'ERR_NOT_PAIRED',
        'Control Center is not paired with the Owner HTTP Bridge. Paste a short-lived obp_* pairing secret first.',
        { statusCode: 401 },
      );
    }
    return this.#sessionSecret;
  }

  private buildTargetUrl(pathname: string, query?: Record<string, string | undefined>): string {
    const url = new URL(pathname, this.baseUrl);
    if (query) {
      for (const [key, value] of Object.entries(query)) {
        if (value !== undefined && value.length > 0) {
          url.searchParams.set(key, value);
        }
      }
    }
    return url.toString();
  }

  private async fetchBridge(
    method: string,
    pathname: string,
    options?: {
      readonly query?: Record<string, string | undefined>;
      readonly body?: unknown;
      readonly requireAuth?: boolean;
      readonly signal?: AbortSignal;
      readonly stream?: boolean;
    },
  ): Promise<Response> {
    const headers: Record<string, string> = {
      accept: options?.stream ? 'application/x-ndjson, application/json' : 'application/json',
    };

    if (options?.requireAuth !== false) {
      headers['x-owner-bridge-secret'] = this.requireSessionSecret();
    }

    let encodedBody: string | undefined;
    if (options?.body !== undefined) {
      headers['content-type'] = 'application/json';
      encodedBody = JSON.stringify(options.body);
    }

    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onExternalAbort = (): void => {
      controller.abort();
    };

    if (options?.signal) {
      if (options.signal.aborted) {
        controller.abort();
      } else {
        options.signal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }

    if (!options?.stream) {
      timer = setTimeout(() => {
        controller.abort();
      }, this.requestTimeoutMs);
    }

    try {
      const targetUrl = this.buildTargetUrl(pathname, options?.query);
      const init: RequestInit = {
        method,
        headers,
        signal: controller.signal,
        ...(encodedBody !== undefined ? { body: encodedBody } : {}),
      };
      return await fetch(targetUrl, init);
    } catch (cause: unknown) {
      throw new ControlCenterError(
        'ERR_BRIDGE_REQUEST',
        `Unable to reach Owner HTTP Bridge at ${this.bridgeUrl}`,
        { statusCode: 502, cause },
      );
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
      if (options?.signal) {
        options.signal.removeEventListener('abort', onExternalAbort);
      }
    }
  }

  private async parseJsonResponse(res: Response): Promise<BridgeJsonResult> {
    const text = await res.text();
    let body: unknown = {};
    if (text.trim().length > 0) {
      try {
        body = JSON.parse(text) as unknown;
      } catch {
        body = { raw: redactForLogs(text.slice(0, 500)) };
      }
    }
    return { status: res.status, body };
  }

  /**
   * Exchanges a short-lived `obp_*` pairing secret for an in-memory `obs_*` session secret.
   * Never echoes `obs_*` back to the caller.
   */
  async pair(pairingSecret: string): Promise<BridgeSessionStatus> {
    const trimmed = pairingSecret.trim();
    if (trimmed.length === 0) {
      throw new ControlCenterError('ERR_VALIDATION', 'pairingSecret must be non-empty', {
        statusCode: 400,
      });
    }

    const res = await this.fetchBridge('POST', '/owner-bridge/pair', {
      body: { pairingSecret: trimmed },
      requireAuth: false,
    });
    const parsed = await this.parseJsonResponse(res);
    if (!res.ok) {
      const errMsg =
        typeof parsed.body === 'object' &&
        parsed.body !== null &&
        'error' in parsed.body &&
        typeof (parsed.body as { error?: unknown }).error === 'string'
          ? (parsed.body as { error: string }).error
          : `Bridge pairing failed with HTTP ${res.status}`;
      throw new ControlCenterError('ERR_BRIDGE_REQUEST', errMsg, {
        statusCode: res.status >= 400 && res.status < 600 ? res.status : 502,
      });
    }

    const validated = BridgePairResponseSchema.safeParse(parsed.body);
    if (!validated.success) {
      throw new ControlCenterError(
        'ERR_BRIDGE_REQUEST',
        'Owner HTTP Bridge returned an unexpected pairing payload',
        { statusCode: 502 },
      );
    }

    this.#sessionSecret = validated.data.sessionSecret;
    this.#expiresAt = validated.data.expiresAt ?? null;
    this.#ttlSeconds = validated.data.ttlSeconds ?? null;

    return this.getSessionStatus();
  }

  /**
   * Rotates the in-memory `obs_*` session secret without exposing it to the browser.
   */
  async rotateSession(): Promise<BridgeSessionStatus> {
    const res = await this.fetchBridge('POST', '/owner-bridge/session/rotate', {
      body: {},
      requireAuth: true,
    });
    const parsed = await this.parseJsonResponse(res);
    if (!res.ok) {
      throw new ControlCenterError(
        'ERR_BRIDGE_REQUEST',
        `Bridge session rotation failed with HTTP ${res.status}`,
        { statusCode: res.status >= 400 && res.status < 600 ? res.status : 502 },
      );
    }

    const validated = BridgePairResponseSchema.safeParse(parsed.body);
    if (!validated.success) {
      throw new ControlCenterError(
        'ERR_BRIDGE_REQUEST',
        'Owner HTTP Bridge returned an unexpected rotation payload',
        { statusCode: 502 },
      );
    }

    this.#sessionSecret = validated.data.sessionSecret;
    this.#expiresAt = validated.data.expiresAt ?? null;
    this.#ttlSeconds = validated.data.ttlSeconds ?? null;
    return this.getSessionStatus();
  }

  /**
   * Revokes the active session on the bridge and wipes the secret from server memory.
   */
  async revokeSession(): Promise<BridgeSessionStatus> {
    if (this.#sessionSecret !== null) {
      try {
        await this.fetchBridge('POST', '/owner-bridge/session/revoke', {
          body: {},
          requireAuth: true,
        });
      } finally {
        this.#sessionSecret = null;
        this.#expiresAt = null;
        this.#ttlSeconds = null;
      }
    }
    return this.getSessionStatus();
  }

  async requestJson(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    pathname: string,
    options?: {
      readonly query?: Record<string, string | undefined>;
      readonly body?: unknown;
    },
  ): Promise<BridgeJsonResult> {
    const res = await this.fetchBridge(method, pathname, {
      ...(options?.query !== undefined ? { query: options.query } : {}),
      ...(options?.body !== undefined ? { body: options.body } : {}),
      requireAuth: true,
    });
    if (res.status === 401) {
      // Session expired or revoked upstream; clear stale in-memory secret
      this.#sessionSecret = null;
      this.#expiresAt = null;
      this.#ttlSeconds = null;
    }
    return this.parseJsonResponse(res);
  }

  async streamLinkAccount(
    accountId: string,
    payload: unknown,
    signal?: AbortSignal,
  ): Promise<Response> {
    const encodedId = encodeURIComponent(accountId);
    return this.fetchBridge('POST', `/owner/accounts/${encodedId}/link`, {
      body: payload,
      requireAuth: true,
      stream: true,
      ...(signal !== undefined ? { signal } : {}),
    });
  }

  getHealth(): Promise<BridgeJsonResult> {
    return this.requestJson('GET', '/owner/health');
  }

  initOwner(payload: unknown): Promise<BridgeJsonResult> {
    return this.requestJson('POST', '/owner/init', { body: payload });
  }

  createStepUpChallenge(payload: unknown): Promise<BridgeJsonResult> {
    return this.requestJson('POST', '/owner/stepup/challenge', { body: payload });
  }

  enrollStepUp(payload: unknown): Promise<BridgeJsonResult> {
    return this.requestJson('POST', '/owner/stepup/enroll', { body: payload });
  }

  listAccounts(): Promise<BridgeJsonResult> {
    return this.requestJson('GET', '/owner/accounts');
  }

  createAccount(payload: unknown): Promise<BridgeJsonResult> {
    return this.requestJson('POST', '/owner/accounts', { body: payload });
  }

  patchAccount(accountId: string, payload: unknown): Promise<BridgeJsonResult> {
    return this.requestJson('PATCH', `/owner/accounts/${encodeURIComponent(accountId)}`, {
      body: payload,
    });
  }

  listAccountChats(accountId: string): Promise<BridgeJsonResult> {
    return this.requestJson('GET', `/owner/accounts/${encodeURIComponent(accountId)}/chats`);
  }

  createGroup(payload: unknown): Promise<BridgeJsonResult> {
    return this.requestJson('POST', '/owner/groups', { body: payload });
  }

  listAliases(accountId?: string): Promise<BridgeJsonResult> {
    return this.requestJson('GET', '/owner/aliases', {
      query: accountId ? { accountId } : undefined,
    });
  }

  createAlias(payload: unknown): Promise<BridgeJsonResult> {
    return this.requestJson('POST', '/owner/aliases', { body: payload });
  }

  deleteAlias(aliasId: string): Promise<BridgeJsonResult> {
    return this.requestJson('DELETE', `/owner/aliases/${encodeURIComponent(aliasId)}`);
  }

  getPolicy(accountId: string): Promise<BridgeJsonResult> {
    return this.requestJson('GET', `/owner/policies/${encodeURIComponent(accountId)}`);
  }

  putPolicy(accountId: string, payload: unknown): Promise<BridgeJsonResult> {
    return this.requestJson('PUT', `/owner/policies/${encodeURIComponent(accountId)}`, {
      body: payload,
    });
  }

  listMandates(accountId?: string): Promise<BridgeJsonResult> {
    return this.requestJson('GET', '/owner/mandates', {
      query: accountId ? { accountId } : undefined,
    });
  }

  createMandate(payload: unknown): Promise<BridgeJsonResult> {
    return this.requestJson('POST', '/owner/mandates', { body: payload });
  }

  listTokens(): Promise<BridgeJsonResult> {
    return this.requestJson('GET', '/owner/tokens');
  }

  createToken(payload: unknown): Promise<BridgeJsonResult> {
    return this.requestJson('POST', '/owner/tokens', { body: payload });
  }

  listOutbox(status?: string): Promise<BridgeJsonResult> {
    return this.requestJson('GET', '/owner/outbox', {
      query: status ? { status } : undefined,
    });
  }

  approveOutbox(outboxId: string, payload: unknown): Promise<BridgeJsonResult> {
    return this.requestJson('POST', `/owner/outbox/${encodeURIComponent(outboxId)}/approve`, {
      body: payload,
    });
  }

  rejectOutbox(outboxId: string, payload?: unknown): Promise<BridgeJsonResult> {
    return this.requestJson('POST', `/owner/outbox/${encodeURIComponent(outboxId)}/reject`, {
      body: payload ?? {},
    });
  }
}
