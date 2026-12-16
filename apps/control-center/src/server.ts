import crypto from 'node:crypto';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { PlatformEnv } from '@whatsapp-agents/mcp-sync';
import pino, { type Logger } from 'pino';
import { z } from 'zod';
import { OwnerBridgeClient } from './bridge-client.js';
import {
  queryDomainMcpOverview,
  type DomainMcpTargetConfig,
} from './domain-mcp-overview.js';
import {
  applyMcpSync,
  listDetectedAiClients,
  previewMcpSync,
} from './mcp-sync-service.js';
import {
  buildMandatePayloadFromPreset,
  CreateMandatePresetInputSchema,
  DESKTOP_TRADEOFF_WARNINGS,
  getMandatePresets,
} from './presets.js';
import { renderQrSvg } from './qr-svg.js';
import {
  applySecurityHeaders,
  assertLoopbackBindHost,
  buildAllowedLoopbackHosts,
  buildAllowedLoopbackOrigins,
  ControlCenterError,
  DEFAULT_CONTROL_CENTER_HOST,
  DEFAULT_CONTROL_CENTER_PORT,
  DEFAULT_OWNER_BRIDGE_URL,
  generateCsrfToken,
  isControlCenterError,
  readJsonBody,
  redactForLogs,
  validateCsrfForMutation,
  validateLoopbackRequest,
} from './security.js';
import { renderControlCenterHtml } from './ui.js';

export interface ControlCenterServerOptions {
  readonly host?: string;
  readonly port?: number;
  readonly bridgeUrl?: string;
  readonly domainMcpTargets?: readonly DomainMcpTargetConfig[];
  readonly platformEnv?: PlatformEnv;
  readonly logger?: Logger;
  readonly bridgeTimeoutMs?: number;
}

export interface ControlCenterServerHandle {
  readonly host: string;
  readonly port: number;
  readonly url: string;
  readonly csrfToken: string;
  readonly bridgeClient: OwnerBridgeClient;
  start(): Promise<{ readonly host: string; readonly port: number; readonly url: string }>;
  stop(): Promise<void>;
}

const PairRequestSchema = z.object({
  pairingSecret: z.string().min(1),
});

const ACCOUNT_ID_PATTERN = /^[a-z0-9][a-z0-9_-]*$/;

const CreateAccountRequestSchema = z.object({
  id: z.string().trim().min(1).max(128).regex(ACCOUNT_ID_PATTERN).optional(),
  displayName: z.string().trim().min(1).max(128).optional(),
  label: z.string().trim().min(1).max(128).optional(),
  name: z.string().trim().min(1).max(128).optional(),
  role: z.enum(['bot', 'personal']).default('bot'),
  slotId: z.string().trim().min(1).optional(),
  pnJid: z.string().min(1).nullable().optional(),
  lidJid: z.string().min(1).nullable().optional(),
});

const PatchAccountRequestSchema = z.object({
  displayName: z.string().trim().min(1).max(128).optional(),
  label: z.string().trim().min(1).max(128).optional(),
  role: z.enum(['bot', 'personal']).optional(),
  readMode: z.enum(['allowlist_only', 'auto_alias_dm', 'auto_alias_all']).optional(),
  allowUnresolvedLidAutoAlias: z.boolean().optional(),
  purgeAutoAliases: z.boolean().optional(),
  stepUp: z.unknown().optional(),
});

function slugifyAccountId(value: string | undefined): string | undefined {
  if (!value) {
    return undefined;
  }
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^[^a-z0-9]+/, '')
    .slice(0, 128)
    .replace(/[-_]+$/, '');
  return slug.length > 0 && ACCOUNT_ID_PATTERN.test(slug) ? slug : undefined;
}

const GroupSetupRequestSchema = z.object({
  accountId: z.string().min(1),
  subject: z.string().min(1).max(100),
  participants: z.array(z.string().min(1)).optional(),
  alias: z.string().min(1).max(64),
  displayName: z.string().min(1).optional(),
  allowlisted: z.boolean().default(true),
  stepUp: z.unknown(),
  issueProactiveToken: z.boolean().default(true),
  tokenName: z.string().min(1).max(64).optional(),
  tokenScopes: z.array(z.string().min(1)).optional(),
});

const ApproveOutboxSchema = z.object({
  stepUp: z.unknown(),
});

const PROACTIVE_SEND_ONLY_DEFAULT_SCOPES = ['send:text', 'mandates:read'] as const;

function hasStepUpPayload(stepUp: unknown): boolean {
  if (stepUp === undefined || stepUp === null) {
    return false;
  }
  if (typeof stepUp === 'string') {
    return stepUp.trim().length > 0;
  }
  if (typeof stepUp === 'object') {
    return Object.values(stepUp as Record<string, unknown>).some(
      (v) => typeof v === 'string' && v.trim().length > 0,
    );
  }
  return false;
}

function sendJson(res: ServerResponse, statusCode: number, payload: unknown): void {
  applySecurityHeaders(res, false);
  res.statusCode = statusCode;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(payload));
}

function sendHtml(res: ServerResponse, statusCode: number, html: string): void {
  applySecurityHeaders(res, true);
  res.statusCode = statusCode;
  res.setHeader('content-type', 'text/html; charset=utf-8');
  res.end(html);
}

function extractAccountsArray(body: unknown): readonly { id?: unknown; role?: unknown }[] {
  if (Array.isArray(body)) {
    return body as readonly { id?: unknown; role?: unknown }[];
  }
  if (typeof body === 'object' && body !== null && 'accounts' in body) {
    const accounts = (body as { accounts?: unknown }).accounts;
    if (Array.isArray(accounts)) {
      return accounts as readonly { id?: unknown; role?: unknown }[];
    }
  }
  return [];
}

function normalizeKnownChats(body: unknown): unknown {
  if (typeof body !== 'object' || body === null) {
    return { chats: [] };
  }
  const rawChats = Array.isArray(body)
    ? body
    : Array.isArray((body as { chats?: unknown }).chats)
      ? (body as { chats: unknown[] }).chats
      : Array.isArray((body as { knownChats?: unknown }).knownChats)
        ? (body as { knownChats: unknown[] }).knownChats
        : [];

  const chats = rawChats
    .filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
    .map((chat) => ({
      chatId: chat.chatId ?? chat.jid ?? chat.id ?? null,
      displayName: chat.displayName ?? chat.name ?? chat.subject ?? 'Unnamed Chat',
      isGroup: Boolean(chat.isGroup ?? (typeof chat.jid === 'string' && chat.jid.endsWith('@g.us'))),
      registeredAliasId: chat.registeredAliasId ?? null,
      lastMessageAt: chat.lastMessageAt ?? null,
    }));

  return { chats };
}

const PREVIEW_FIELDS = [
  ['text', ''],
  ['fileName', 'File: '],
  ['caption', 'Caption: '],
  ['selectedOptionId', 'Option: '],
  ['selectedText', 'Label: '],
] as const;

// The gateway nests the readable content of an outbox item under an action-specific payloadPreview.
function normalizePendingOutbox(body: unknown): unknown {
  const rawItems =
    typeof body === 'object' && body !== null && Array.isArray((body as { items?: unknown }).items)
      ? (body as { items: unknown[] }).items
      : [];

  const items = rawItems
    .filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
    .map((item) => {
      const preview = (
        typeof item.payloadPreview === 'object' && item.payloadPreview !== null ? item.payloadPreview : {}
      ) as Record<string, unknown>;
      const parts = PREVIEW_FIELDS.flatMap(([field, label]) => {
        const value = preview[field];
        return typeof value === 'string' && value.trim().length > 0 ? [{ line: label + value, value }] : [];
      });
      const lines = parts.map((part) => part.line);
      // The gateway truncates each preview field with a trailing "..."; the owner approves the full content.
      if (parts.some((part) => part.value.endsWith('...'))) {
        lines.push('[this preview may be cut; the full content is what gets approved]');
      }
      return {
        id: item.outboxId,
        action: item.action,
        aliasId: item.aliasId,
        approvalReason: item.approvalReason,
        text: lines.length > 0 ? lines.join('\n') : '[no preview available]',
      };
    });

  return { items };
}

export function createControlCenterServer(
  options: ControlCenterServerOptions = {},
): ControlCenterServerHandle {
  const host = assertLoopbackBindHost(options.host ?? DEFAULT_CONTROL_CENTER_HOST);
  const requestedPort = options.port ?? DEFAULT_CONTROL_CENTER_PORT;
  if (!Number.isInteger(requestedPort) || requestedPort < 0 || requestedPort > 65535) {
    throw new ControlCenterError(
      'ERR_VALIDATION',
      `Control Center port must be an integer between 0 and 65535 (got ${requestedPort})`,
      { statusCode: 400 },
    );
  }

  const bridgeClient = new OwnerBridgeClient({
    bridgeUrl: options.bridgeUrl ?? DEFAULT_OWNER_BRIDGE_URL,
    ...(options.bridgeTimeoutMs !== undefined ? { requestTimeoutMs: options.bridgeTimeoutMs } : {}),
  });

  // The gateway only accepts an approval proven with a challenge bound to that exact item, and it
  // picks the factor, so the single credential the browser sends is routed by the challenge's factorType.
  async function bindOutboxStepUp(
    outboxId: string,
    stepUp: unknown,
  ): Promise<
    | { readonly ok: true; readonly stepUp: unknown }
    | { readonly ok: false; readonly status: number; readonly body: unknown }
  > {
    const supplied =
      typeof stepUp === 'object' && stepUp !== null ? (stepUp as Record<string, unknown>) : undefined;
    if (typeof supplied?.challengeId === 'string' && supplied.challengeId.length > 0) {
      return { ok: true, stepUp };
    }
    const credential = [stepUp, supplied?.code, supplied?.passphrase].find(
      (v): v is string => typeof v === 'string' && v.trim().length > 0,
    );
    if (credential === undefined) {
      throw new ControlCenterError(
        'ERR_VALIDATION',
        'Fresh step-up confirmation is required for every outbox approval (never cached)',
        { statusCode: 400 },
      );
    }

    const challenge = await bridgeClient.createStepUpChallenge({
      operation: 'outbox:approve',
      params: { outboxId },
      mode: 'factor',
    });
    if (challenge.status < 200 || challenge.status >= 300) {
      return { ok: false, status: challenge.status, body: challenge.body };
    }
    const { challengeId, factorType } = (
      typeof challenge.body === 'object' && challenge.body !== null ? challenge.body : {}
    ) as { challengeId?: unknown; factorType?: unknown };
    if (typeof challengeId !== 'string' || challengeId.length === 0) {
      throw new ControlCenterError(
        'ERR_BRIDGE_REQUEST',
        'Owner Bridge returned a step-up challenge without a challengeId',
        { statusCode: 502 },
      );
    }
    if (factorType !== 'totp' && factorType !== 'passphrase') {
      throw new ControlCenterError(
        'ERR_POLICY_DENIED',
        `This page cannot confirm with a passkey. Approve this item with \`wa-owner outbox approve ${outboxId} --wait-passkey\` instead.`,
        { statusCode: 403 },
      );
    }
    return {
      ok: true,
      stepUp: { challengeId, [factorType === 'totp' ? 'code' : 'passphrase']: credential },
    };
  }

  const domainMcpTargets = options.domainMcpTargets ?? [];
  const csrfToken = generateCsrfToken();
  const logger =
    options.logger ??
    pino({
      level: process.env.LOG_LEVEL ?? 'silent',
    });

  let boundPort = requestedPort;
  let allowedHosts = buildAllowedLoopbackHosts(boundPort);
  let allowedOrigins = buildAllowedLoopbackOrigins(boundPort);

  async function handleLinkStream(
    accountId: string,
    body: unknown,
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const abortController = new AbortController();
    req.once('close', () => {
      abortController.abort();
    });

    const upstream = await bridgeClient.streamLinkAccount(accountId, body, abortController.signal);
    if (!upstream.ok || !upstream.body) {
      const errText = await upstream.text().catch(() => '');
      sendJson(res, upstream.status >= 400 ? upstream.status : 502, {
        error: 'Owner HTTP Bridge failed to start account linking stream',
        details: redactForLogs(errText.slice(0, 300)),
      });
      return;
    }

    applySecurityHeaders(res, false);
    res.statusCode = 200;
    res.setHeader('content-type', 'application/x-ndjson; charset=utf-8');
    res.flushHeaders();

    const reader = upstream.body.getReader() as ReadableStreamDefaultReader<Uint8Array>;
    const decoder = new TextDecoder();
    let pending = '';

    const emitLine = (rawLine: string): void => {
      const trimmed = rawLine.trim();
      if (trimmed.length === 0) return;
      try {
        const parsed = JSON.parse(trimmed) as Record<string, unknown>;
        if (parsed.type === 'qr' && typeof parsed.qr === 'string' && parsed.qr.length > 0) {
          // Render inline SVG live without logging or writing the QR payload to disk.
          let qrSvg: string | undefined;
          try {
            qrSvg = renderQrSvg(parsed.qr);
          } catch {
            qrSvg = undefined;
          }
          res.write(
            `${JSON.stringify({
              ...parsed,
              ...(qrSvg !== undefined ? { qrSvg } : {}),
            })}\n`,
          );
        } else {
          res.write(`${JSON.stringify(parsed)}\n`);
        }
      } catch {
        // Ignore malformed NDJSON frames rather than logging potentially sensitive QR text.
      }
    };

    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        pending += decoder.decode(chunk.value, { stream: true });
        const lines = pending.split('\n');
        pending = lines.pop() ?? '';
        for (const line of lines) {
          emitLine(line);
        }
      }
      if (pending.trim().length > 0) {
        emitLine(pending);
      }
    } finally {
      res.end();
    }
  }

  async function routeRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const loopbackError = validateLoopbackRequest(req, allowedHosts, allowedOrigins);
    if (loopbackError !== null) {
      sendJson(res, loopbackError.statusCode, {
        code: loopbackError.code,
        error: loopbackError.message,
      });
      return;
    }

    const csrfError = validateCsrfForMutation(req, csrfToken);
    if (csrfError !== null) {
      sendJson(res, csrfError.statusCode, {
        code: csrfError.code,
        error: csrfError.message,
      });
      return;
    }

    const method = (req.method ?? 'GET').toUpperCase();
    const parsedUrl = new URL(req.url ?? '/', `http://${host}:${boundPort}`);
    const pathname = parsedUrl.pathname;

    // 1. UI entrypoint
    if (method === 'GET' && pathname === '/') {
      sendHtml(
        res,
        200,
        renderControlCenterHtml({
          csrfToken,
          bridgeUrl: bridgeClient.bridgeUrl,
        }),
      );
      return;
    }

    // 2. Session & CSRF metadata (NEVER exposes obs_*)
    if (method === 'GET' && pathname === '/api/session') {
      const session = bridgeClient.getSessionStatus();
      sendJson(res, 200, {
        csrfToken,
        paired: session.paired,
        expiresAt: session.expiresAt,
        ttlSeconds: session.ttlSeconds,
        bridgeUrl: session.bridgeUrl,
        host,
        port: boundPort,
      });
      return;
    }

    // 3. Health & Desktop Security Tradeoffs
    if (method === 'GET' && pathname === '/api/health') {
      const session = bridgeClient.getSessionStatus();
      if (!session.paired) {
        sendJson(res, 200, {
          ok: true,
          paired: false,
          expiresAt: null,
          bridgeUrl: session.bridgeUrl,
          gatewayHealth: null,
          desktopTradeoffs: DESKTOP_TRADEOFF_WARNINGS,
        });
        return;
      }

      const health = await bridgeClient.getHealth();
      sendJson(res, health.status >= 400 ? health.status : 200, {
        ok: health.status >= 200 && health.status < 300,
        paired: true,
        expiresAt: session.expiresAt,
        bridgeUrl: session.bridgeUrl,
        gatewayHealth: health.body,
        desktopTradeoffs: DESKTOP_TRADEOFF_WARNINGS,
      });
      return;
    }

    // 4. Bridge Pairing / Session Rotation / Revocation
    if (method === 'POST' && pathname === '/api/bridge/pair') {
      const body = await readJsonBody(req);
      const parsed = PairRequestSchema.safeParse(body);
      if (!parsed.success) {
        throw new ControlCenterError('ERR_VALIDATION', 'pairingSecret is required', {
          statusCode: 400,
        });
      }
      const status = await bridgeClient.pair(parsed.data.pairingSecret);
      sendJson(res, 200, {
        paired: status.paired,
        expiresAt: status.expiresAt,
        ttlSeconds: status.ttlSeconds,
      });
      return;
    }

    if (method === 'POST' && pathname === '/api/bridge/rotate') {
      await readJsonBody(req);
      const status = await bridgeClient.rotateSession();
      sendJson(res, 200, {
        paired: status.paired,
        expiresAt: status.expiresAt,
        ttlSeconds: status.ttlSeconds,
      });
      return;
    }

    if (method === 'POST' && pathname === '/api/bridge/revoke') {
      await readJsonBody(req);
      const status = await bridgeClient.revokeSession();
      sendJson(res, 200, {
        paired: status.paired,
        expiresAt: status.expiresAt,
      });
      return;
    }

    // 5. Owner Init & Step-Up Enrollment
    if (method === 'POST' && pathname === '/api/owner/init') {
      const body = await readJsonBody(req);
      const result = await bridgeClient.initOwner(body);
      sendJson(res, result.status, result.body);
      return;
    }

    if (method === 'POST' && pathname === '/api/owner/stepup/challenge') {
      const body = await readJsonBody(req);
      const result = await bridgeClient.createStepUpChallenge(body);
      sendJson(res, result.status, result.body);
      return;
    }

    if (method === 'POST' && pathname === '/api/owner/stepup/enroll') {
      const body = await readJsonBody(req);
      const result = await bridgeClient.enrollStepUp(body);
      sendJson(res, result.status, result.body);
      return;
    }

    // 6. Accounts & Live Linking
    if (method === 'GET' && pathname === '/api/accounts') {
      const result = await bridgeClient.listAccounts();
      sendJson(res, result.status, result.body);
      return;
    }

    if (method === 'POST' && pathname === '/api/accounts') {
      const body = await readJsonBody(req);
      const parsed = CreateAccountRequestSchema.safeParse(body);
      if (!parsed.success) {
        throw new ControlCenterError(
          'ERR_VALIDATION',
          `Invalid account payload: ${parsed.error.message}`,
          { statusCode: 400 },
        );
      }
      const displayName = parsed.data.displayName ?? parsed.data.label ?? parsed.data.name;
      const id =
        parsed.data.id ??
        slugifyAccountId(displayName) ??
        `acc-${parsed.data.role}-${crypto.randomBytes(4).toString('hex')}`;
      const result = await bridgeClient.createAccount({
        id,
        ...(displayName !== undefined ? { displayName } : {}),
        role: parsed.data.role,
        ...(parsed.data.slotId !== undefined ? { slotId: parsed.data.slotId } : {}),
        ...(parsed.data.pnJid !== undefined ? { pnJid: parsed.data.pnJid } : {}),
        ...(parsed.data.lidJid !== undefined ? { lidJid: parsed.data.lidJid } : {}),
      });
      sendJson(res, result.status, result.body);
      return;
    }

    const accountMatch = /^\/api\/accounts\/([^/]+)$/.exec(pathname);
    if (method === 'PATCH' && accountMatch?.[1]) {
      const accountId = decodeURIComponent(accountMatch[1]);
      const body = await readJsonBody(req);
      const parsed = PatchAccountRequestSchema.safeParse(body);
      if (!parsed.success) {
        throw new ControlCenterError('ERR_VALIDATION', 'Invalid account patch payload', {
          statusCode: 400,
        });
      }
      const displayName = parsed.data.displayName ?? parsed.data.label;
      const result = await bridgeClient.patchAccount(accountId, {
        ...(displayName !== undefined ? { displayName } : {}),
        ...(parsed.data.role !== undefined ? { role: parsed.data.role } : {}),
        ...(parsed.data.readMode !== undefined ? { readMode: parsed.data.readMode } : {}),
        ...(parsed.data.allowUnresolvedLidAutoAlias !== undefined
          ? { allowUnresolvedLidAutoAlias: parsed.data.allowUnresolvedLidAutoAlias }
          : {}),
        ...(parsed.data.purgeAutoAliases !== undefined
          ? { purgeAutoAliases: parsed.data.purgeAutoAliases }
          : {}),
        ...(parsed.data.stepUp !== undefined ? { stepUp: parsed.data.stepUp } : {}),
      });
      sendJson(res, result.status, result.body);
      return;
    }

    const chatsMatch = /^\/api\/accounts\/([^/]+)\/chats$/.exec(pathname);
    if (method === 'GET' && chatsMatch?.[1]) {
      const accountId = decodeURIComponent(chatsMatch[1]);
      const result = await bridgeClient.listAccountChats(accountId);
      if (result.status >= 400) {
        sendJson(res, result.status, result.body);
        return;
      }
      sendJson(res, 200, normalizeKnownChats(result.body));
      return;
    }

    const linkMatch = /^\/api\/accounts\/([^/]+)\/link$/.exec(pathname);
    if (method === 'POST' && linkMatch?.[1]) {
      const accountId = decodeURIComponent(linkMatch[1]);
      const body = await readJsonBody(req);
      await handleLinkStream(accountId, body, req, res);
      return;
    }

    // 7. Aliases
    if (method === 'GET' && pathname === '/api/aliases') {
      const accountId = parsedUrl.searchParams.get('accountId') ?? undefined;
      const result = await bridgeClient.listAliases(accountId);
      sendJson(res, result.status, result.body);
      return;
    }

    if (method === 'POST' && pathname === '/api/aliases') {
      const body = await readJsonBody(req);
      const result = await bridgeClient.createAlias(body);
      sendJson(res, result.status, result.body);
      return;
    }

    const aliasDeleteMatch = /^\/api\/aliases\/([^/]+)$/.exec(pathname);
    if (method === 'DELETE' && aliasDeleteMatch?.[1]) {
      const aliasId = decodeURIComponent(aliasDeleteMatch[1]);
      const result = await bridgeClient.deleteAlias(aliasId);
      sendJson(res, result.status, result.body);
      return;
    }

    // 8. Policies
    const policyMatch = /^\/api\/policies\/([^/]+)$/.exec(pathname);
    if (method === 'GET' && policyMatch?.[1]) {
      const accountId = decodeURIComponent(policyMatch[1]);
      const result = await bridgeClient.getPolicy(accountId);
      sendJson(res, result.status, result.body);
      return;
    }
    if (method === 'PUT' && policyMatch?.[1]) {
      const accountId = decodeURIComponent(policyMatch[1]);
      const body = await readJsonBody(req);
      const result = await bridgeClient.putPolicy(accountId, body);
      sendJson(res, result.status, result.body);
      return;
    }

    // 9. 1-Click Dedicated Savings/Control Group Setup
    if (method === 'POST' && pathname === '/api/groups/setup') {
      const body = await readJsonBody(req);
      const parsed = GroupSetupRequestSchema.safeParse(body);
      if (!parsed.success) {
        throw new ControlCenterError(
          'ERR_VALIDATION',
          `Invalid group setup request: ${parsed.error.message}`,
          { statusCode: 400 },
        );
      }
      if (!hasStepUpPayload(parsed.data.stepUp)) {
        throw new ControlCenterError(
          'ERR_VALIDATION',
          'Step-up confirmation is required to create a dedicated group',
          { statusCode: 400 },
        );
      }

      // Enforce bot-role account before creating automated savings/control groups
      const accountsRes = await bridgeClient.listAccounts();
      if (accountsRes.status >= 400) {
        sendJson(res, accountsRes.status, accountsRes.body);
        return;
      }
      const accounts = extractAccountsArray(accountsRes.body);
      const targetAccount = accounts.find((acc) => acc.id === parsed.data.accountId);
      if (!targetAccount) {
        throw new ControlCenterError(
          'ERR_VALIDATION',
          `Account '${parsed.data.accountId}' not found`,
          { statusCode: 404 },
        );
      }
      if (targetAccount.role !== 'bot') {
        throw new ControlCenterError(
          'ERR_POLICY_DENIED',
          `Dedicated savings/control groups require a 'bot'-role account (account '${parsed.data.accountId}' has role '${String(targetAccount.role)}')`,
          { statusCode: 400 },
        );
      }

      const groupRes = await bridgeClient.createGroup({
        accountId: parsed.data.accountId,
        subject: parsed.data.subject,
        ...(parsed.data.participants !== undefined
          ? { participants: parsed.data.participants }
          : {}),
        alias: parsed.data.alias,
        ...(parsed.data.displayName !== undefined ? { displayName: parsed.data.displayName } : {}),
        allowlisted: parsed.data.allowlisted,
        stepUp: parsed.data.stepUp,
      });

      if (groupRes.status >= 400) {
        sendJson(res, groupRes.status, groupRes.body);
        return;
      }

      let tokenPayload: unknown = null;
      if (parsed.data.issueProactiveToken) {
        const scopes = parsed.data.tokenScopes ?? [...PROACTIVE_SEND_ONLY_DEFAULT_SCOPES];
        if (scopes.includes('read')) {
          throw new ControlCenterError(
            'ERR_POLICY_DENIED',
            'Proactive group notification tokens must be zero-read (proactive_send_only)',
            { statusCode: 400 },
          );
        }
        const tokenRes = await bridgeClient.createToken({
          name: parsed.data.tokenName ?? `${parsed.data.alias}-proactive`,
          accountIds: [parsed.data.accountId],
          scopes,
          readAliasIds: null,
          stepUp: parsed.data.stepUp,
        });
        if (tokenRes.status >= 400) {
          sendJson(res, tokenRes.status, {
            group: groupRes.body,
            tokenError: tokenRes.body,
          });
          return;
        }
        tokenPayload = tokenRes.body;
      }

      sendJson(res, 201, {
        group: groupRes.body,
        token: tokenPayload,
        proactiveSendOnly: parsed.data.issueProactiveToken,
      });
      return;
    }

    // 10. Mandates & Role-Aware Presets
    if (method === 'GET' && pathname === '/api/mandates/presets') {
      sendJson(res, 200, { presets: getMandatePresets() });
      return;
    }

    if (method === 'GET' && pathname === '/api/mandates') {
      const accountId = parsedUrl.searchParams.get('accountId') ?? undefined;
      const result = await bridgeClient.listMandates(accountId);
      sendJson(res, result.status, result.body);
      return;
    }

    if (method === 'POST' && pathname === '/api/mandates') {
      const body = await readJsonBody(req);
      if (typeof body === 'object' && body !== null && 'preset' in body) {
        const parsed = CreateMandatePresetInputSchema.safeParse(body);
        if (!parsed.success) {
          throw new ControlCenterError(
            'ERR_VALIDATION',
            `Invalid mandate preset payload: ${parsed.error.message}`,
            { statusCode: 400 },
          );
        }
        if (!hasStepUpPayload(parsed.data.stepUp)) {
          throw new ControlCenterError(
            'ERR_VALIDATION',
            'Step-up confirmation is required to create a mandate',
            { statusCode: 400 },
          );
        }
        const built = buildMandatePayloadFromPreset(parsed.data);
        const result = await bridgeClient.createMandate(built.bridgePayload);
        if (result.status >= 400) {
          sendJson(res, result.status, result.body);
          return;
        }
        const baseResponse =
          typeof result.body === 'object' && result.body !== null
            ? (result.body as Record<string, unknown>)
            : { mandate: result.body };
        sendJson(res, result.status, {
          ...baseResponse,
          preset: built.preset,
          ...(built.riskNotice !== null ? { riskNotice: built.riskNotice } : {}),
        });
        return;
      }

      const result = await bridgeClient.createMandate(body);
      sendJson(res, result.status, result.body);
      return;
    }

    // 11. Tokens
    if (method === 'GET' && pathname === '/api/tokens') {
      const result = await bridgeClient.listTokens();
      sendJson(res, result.status, result.body);
      return;
    }

    if (method === 'POST' && pathname === '/api/tokens') {
      const body = await readJsonBody(req);
      const result = await bridgeClient.createToken(body);
      sendJson(res, result.status, result.body);
      return;
    }

    // 12. Outbox Pending Approvals Inbox
    if (method === 'GET' && pathname === '/api/outbox/pending') {
      const result = await bridgeClient.listOutbox('pending_approval');
      sendJson(
        res,
        result.status,
        result.status >= 200 && result.status < 300 ? normalizePendingOutbox(result.body) : result.body,
      );
      return;
    }

    const approveMatch = /^\/api\/outbox\/([^/]+)\/approve$/.exec(pathname);
    if (method === 'POST' && approveMatch?.[1]) {
      const outboxId = decodeURIComponent(approveMatch[1]);
      const body = await readJsonBody(req);
      const parsed = ApproveOutboxSchema.safeParse(body);
      if (!parsed.success || !hasStepUpPayload(parsed.data.stepUp)) {
        throw new ControlCenterError(
          'ERR_VALIDATION',
          'Fresh step-up confirmation is required for every outbox approval (never cached)',
          { statusCode: 400 },
        );
      }
      const stepUp = await bindOutboxStepUp(outboxId, parsed.data.stepUp);
      if (!stepUp.ok) {
        sendJson(res, stepUp.status, stepUp.body);
        return;
      }
      const result = await bridgeClient.approveOutbox(outboxId, { stepUp: stepUp.stepUp });
      sendJson(res, result.status, result.body);
      return;
    }

    const rejectMatch = /^\/api\/outbox\/([^/]+)\/reject$/.exec(pathname);
    if (method === 'POST' && rejectMatch?.[1]) {
      const outboxId = decodeURIComponent(rejectMatch[1]);
      const body = await readJsonBody(req);
      const result = await bridgeClient.rejectOutbox(outboxId, body);
      sendJson(res, result.status, result.body);
      return;
    }

    // 13. Read-Only Domain MCP Overview
    if (method === 'GET' && pathname === '/api/agents/overview') {
      const overview = await queryDomainMcpOverview(domainMcpTargets);
      sendJson(res, 200, overview);
      return;
    }

    // 14. 1-Click AI Client & Skills Sync
    if (method === 'GET' && pathname === '/api/mcp-sync/clients') {
      sendJson(res, 200, {
        clients: listDetectedAiClients(options.platformEnv),
      });
      return;
    }

    if (method === 'POST' && pathname === '/api/mcp-sync/preview') {
      const body = await readJsonBody(req);
      const preview = previewMcpSync(body, options.platformEnv);
      sendJson(res, 200, preview);
      return;
    }

    if (method === 'POST' && pathname === '/api/mcp-sync/apply') {
      const body = await readJsonBody(req);
      const applied = applyMcpSync(body, options.platformEnv);
      sendJson(res, 200, applied);
      return;
    }

    sendJson(res, 404, { code: 'ERR_NOT_FOUND', error: `Route not found: ${method} ${pathname}` });
  }

  const server = http.createServer((req, res) => {
    void routeRequest(req, res).catch((error: unknown) => {
      if (res.headersSent) {
        res.end();
        return;
      }
      if (isControlCenterError(error)) {
        logger.warn(
          { code: error.code, status: error.statusCode, details: redactForLogs(error.details) },
          String(redactForLogs(error.message)),
        );
        sendJson(res, error.statusCode, {
          code: error.code,
          error: error.message,
          ...(error.details !== undefined ? { details: redactForLogs(error.details) } : {}),
        });
        return;
      }

      logger.error(
        { error: redactForLogs(error instanceof Error ? error.message : String(error)) },
        'Unhandled Control Center request error',
      );
      sendJson(res, 500, {
        code: 'ERR_INTERNAL',
        error: 'Internal Control Center error',
      });
    });
  });

  const handle: ControlCenterServerHandle = {
    host,
    get port(): number {
      return boundPort;
    },
    get url(): string {
      const displayHost = host === '::1' ? '[::1]' : host;
      return `http://${displayHost}:${boundPort}`;
    },
    csrfToken,
    bridgeClient,
    async start() {
      // Re-validate bind host before opening socket
      assertLoopbackBindHost(host);
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(requestedPort, host, () => {
          server.removeListener('error', reject);
          const address = server.address() as AddressInfo | null;
          if (address && typeof address.port === 'number') {
            boundPort = address.port;
            allowedHosts = buildAllowedLoopbackHosts(boundPort);
            allowedOrigins = buildAllowedLoopbackOrigins(boundPort);
          }
          resolve();
        });
      });

      return {
        host,
        port: boundPort,
        url: handle.url,
      };
    },
    async stop() {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => {
          if (err) {
            reject(err);
          } else {
            resolve();
          }
        });
      });
    },
  };

  return handle;
}
