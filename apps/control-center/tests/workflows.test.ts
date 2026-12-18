import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  buildMandatePayloadFromPreset,
  createControlCenterServer,
  CreateMandatePresetInputSchema,
  type ControlCenterServerHandle,
} from '../src/index.js';

const StrictOwnerAccountAddBodySchema = z.strictObject({
  id: z.string().min(1).max(128),
  displayName: z.string().min(1).max(128).optional(),
  role: z.enum(['bot', 'personal']).optional(),
  slotId: z.string().min(1).optional(),
  pnJid: z.string().min(1).nullable().optional(),
  lidJid: z.string().min(1).nullable().optional(),
});

const StrictOwnerAccountUpdateBodySchema = z.strictObject({
  displayName: z.string().min(1).max(128).optional(),
  role: z.enum(['bot', 'personal']).optional(),
  readMode: z.enum(['allowlist_only', 'auto_alias_dm', 'auto_alias_all']).optional(),
  allowUnresolvedLidAutoAlias: z.boolean().optional(),
  purgeAutoAliases: z.boolean().optional(),
  stepUp: z.unknown().optional(),
});

const StrictOwnerTokenIssueBodySchema = z.strictObject({
  name: z.string().min(1).max(128),
  accountIds: z.array(z.string().min(1)),
  scopes: z.array(z.string().min(1)).min(1),
  expiresAt: z.string().min(1).nullable().optional(),
  readAliasIds: z.array(z.string().min(1)).min(1).nullable().optional(),
  identityAliasIds: z.array(z.string().min(1)).min(1).nullable().optional(),
  replacesTokenId: z.string().min(1).optional(),
  permissionTier: z.string().min(1).nullable().optional(),
  revealTokens: z.boolean().optional(),
  stepUp: z.unknown().optional(),
});

const StrictOwnerMandateCreateBodySchema = z.strictObject({
  accountId: z.string().min(1),
  tokenIds: z.array(z.string().min(1)).min(1),
  aliasIds: z.array(z.string().min(1)).min(1),
  actions: z.array(z.enum(['send:text', 'send:media', 'send:menu', 'media:download'])).min(1),
  budgetTotal: z.number().int().min(0),
  expiresAt: z.string().min(1),
  approvalMode: z.enum(['required', 'auto']).optional(),
  rateLimit: z
    .strictObject({
      count: z.number().int().min(1),
      periodSeconds: z.number().int().min(10),
    })
    .nullable()
    .optional(),
  allowMultiAliasPersonal: z.boolean().optional(),
  allowUnthrottledPersonal: z.boolean().optional(),
  stepUp: z.unknown().optional(),
});

const StrictOwnerStepUpChallengeBodySchema = z.strictObject({
  operation: z.literal('outbox:approve'),
  params: z.strictObject({ outboxId: z.string().min(1) }),
  mode: z.literal('factor'),
});

const StrictOwnerOutboxApproveBodySchema = z.strictObject({
  stepUp: z.strictObject({
    challengeId: z.string().min(1),
    code: z.string().min(1).optional(),
    passphrase: z.string().min(1).optional(),
    webAuthnAssertion: z.unknown().optional(),
  }),
});

type MockStepUpFactor = 'totp' | 'passphrase' | 'passkey';

interface MockStepUpControl {
  factorType: MockStepUpFactor;
  challengeFailure: boolean;
}

function mockOutboxItem(
  outboxId: string,
  action: string,
  payloadPreview: Record<string, unknown>,
): Record<string, unknown> {
  return {
    outboxId,
    accountId: 'acc_demo',
    aliasId: 'alias_isp_support',
    action,
    status: 'pending_approval',
    messageId: `msg_${outboxId}`,
    approvalReason: 'personal_negotiation_mandate_requires_approval',
    createdAt: '2026-12-10T10:00:00Z',
    updatedAt: '2026-12-10T10:00:00Z',
    payloadPreview,
  };
}

interface RecordedBridgeCall {
  readonly method: string;
  readonly url: string;
  readonly body: unknown;
}

describe('Control Center End-to-End Workflows', () => {
  const controlCenters: ControlCenterServerHandle[] = [];
  const rawServers: http.Server[] = [];
  const tempDirs: string[] = [];

  afterEach(async () => {
    while (controlCenters.length > 0) {
      const cc = controlCenters.pop();
      if (cc) await cc.stop().catch(() => undefined);
    }
    while (rawServers.length > 0) {
      const srv = rawServers.pop();
      if (srv) {
        await new Promise<void>((resolve) => {
          srv.close(() => {
            resolve();
          });
        });
      }
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  async function startMockOwnerBridge(): Promise<{
    readonly url: string;
    readonly calls: RecordedBridgeCall[];
    readonly stepUp: MockStepUpControl;
  }> {
    const calls: RecordedBridgeCall[] = [];
    const stepUp: MockStepUpControl = { factorType: 'totp', challengeFailure: false };
    const challengeBindings = new Map<string, string>();
    let currentSecret = 'obs_mock_session_v1';
    const accounts: {
      id: string;
      displayName: string;
      role: 'bot' | 'personal';
      readMode?: string;
    }[] = [];

    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        const body = raw.length > 0 ? (JSON.parse(raw) as Record<string, unknown>) : {};
        const method = req.method ?? 'GET';
        const url = req.url ?? '/';
        calls.push({ method, url, body });

        if (method === 'POST' && url === '/owner-bridge/pair') {
          if (body.pairingSecret !== 'obp_valid_secret') {
            res.writeHead(401, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ error: 'Invalid pairing secret' }));
            return;
          }
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              sessionSecret: currentSecret,
              expiresAt: '2026-12-10T12:00:00Z',
              ttlSeconds: 3600,
            }),
          );
          return;
        }

        if (req.headers['x-owner-bridge-secret'] !== currentSecret) {
          res.writeHead(401, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'Missing or invalid bridge session secret' }));
          return;
        }

        if (method === 'POST' && url === '/owner-bridge/session/rotate') {
          currentSecret = 'obs_mock_session_v2';
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              sessionSecret: currentSecret,
              expiresAt: '2026-12-10T13:00:00Z',
              ttlSeconds: 3600,
            }),
          );
          return;
        }

        if (method === 'POST' && url === '/owner-bridge/session/revoke') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ revoked: true }));
          return;
        }

        if (method === 'GET' && url === '/owner/health') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              ok: true,
              profile: 'desktop',
              gatewayVersion: '1.2.0',
              warnings: ['shared_desktop_os_user', 'ptrace_scope_unverified_on_desktop'],
            }),
          );
          return;
        }

        if (method === 'POST' && url === '/owner/init') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ initialized: true }));
          return;
        }

        if (method === 'GET' && url === '/owner/accounts') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ accounts }));
          return;
        }

        if (method === 'POST' && url === '/owner/accounts') {
          const parsedAccount = StrictOwnerAccountAddBodySchema.safeParse(body);
          if (!parsedAccount.success) {
            res.writeHead(400, { 'content-type': 'application/json' });
            res.end(
              JSON.stringify({
                code: 'ERR_VALIDATION',
                error: parsedAccount.error.message,
              }),
            );
            return;
          }
          const role = parsedAccount.data.role === 'personal' ? 'personal' : 'bot';
          const created = {
            id: parsedAccount.data.id,
            displayName: parsedAccount.data.displayName ?? parsedAccount.data.id,
            role,
          };
          accounts.push(created);
          res.writeHead(201, { 'content-type': 'application/json' });
          res.end(JSON.stringify(created));
          return;
        }

        const patchAccountMatch = /^\/owner\/accounts\/([^/]+)$/.exec(url);
        if (method === 'PATCH' && patchAccountMatch?.[1]) {
          const parsedPatch = StrictOwnerAccountUpdateBodySchema.safeParse(body);
          if (!parsedPatch.success) {
            res.writeHead(400, { 'content-type': 'application/json' });
            res.end(
              JSON.stringify({
                code: 'ERR_VALIDATION',
                error: parsedPatch.error.message,
              }),
            );
            return;
          }
          const targetId = decodeURIComponent(patchAccountMatch[1]);
          const existing = accounts.find((acc) => acc.id === targetId);
          if (!existing) {
            res.writeHead(404, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ error: 'Account not found' }));
            return;
          }
          if (parsedPatch.data.displayName !== undefined) {
            existing.displayName = parsedPatch.data.displayName;
          }
          if (parsedPatch.data.role !== undefined) {
            existing.role = parsedPatch.data.role;
          }
          if (parsedPatch.data.readMode !== undefined) {
            existing.readMode = parsedPatch.data.readMode;
          }
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ account: existing }));
          return;
        }

        if (method === 'POST' && /^\/owner\/accounts\/[^/]+\/link$/.test(url)) {
          res.writeHead(200, { 'content-type': 'application/x-ndjson' });
          res.write(`${JSON.stringify({ type: 'qr', qr: '2@syntheticLinkQrPayload1234567890' })}\n`);
          res.write(`${JSON.stringify({ type: 'connected', status: 'linked' })}\n`);
          res.end();
          return;
        }

        if (method === 'GET' && /^\/owner\/accounts\/[^/]+\/chats$/.test(url)) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              knownChats: [
                {
                  jid: '15550001111@s.whatsapp.net',
                  displayName: 'Example ISP Support',
                  isGroup: false,
                  registeredAliasId: null,
                },
                {
                  jid: '120363000000000001@g.us',
                  displayName: 'Household Updates',
                  isGroup: true,
                  registeredAliasId: 'alias_household',
                },
              ],
            }),
          );
          return;
        }

        if (method === 'POST' && url === '/owner/aliases') {
          res.writeHead(201, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              id: 'alias_isp_support',
              alias: body.alias,
              displayName: body.displayName,
            }),
          );
          return;
        }

        if (method === 'POST' && url === '/owner/groups') {
          res.writeHead(201, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              groupId: '120363000000000099@g.us',
              aliasId: `alias_${String(body.alias)}`,
              subject: body.subject,
              allowlisted: body.allowlisted,
            }),
          );
          return;
        }

        if (method === 'POST' && url === '/owner/tokens') {
          const parsedToken = StrictOwnerTokenIssueBodySchema.safeParse(body);
          if (!parsedToken.success) {
            res.writeHead(400, { 'content-type': 'application/json' });
            res.end(
              JSON.stringify({
                code: 'ERR_VALIDATION',
                error: parsedToken.error.message,
              }),
            );
            return;
          }
          res.writeHead(201, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              tokenId: 'tok_proactive_1',
              name: parsedToken.data.name,
              scopes: parsedToken.data.scopes,
              readAliasIds: parsedToken.data.readAliasIds ?? null,
              token: 'wat_one_time_proactive_display',
            }),
          );
          return;
        }

        if (method === 'POST' && url === '/owner/mandates') {
          const parsedMandate = StrictOwnerMandateCreateBodySchema.safeParse(body);
          if (!parsedMandate.success) {
            res.writeHead(400, { 'content-type': 'application/json' });
            res.end(
              JSON.stringify({
                code: 'ERR_VALIDATION',
                error: parsedMandate.error.message,
              }),
            );
            return;
          }
          res.writeHead(201, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              mandate: {
                id: 'mnd_1',
                accountId: parsedMandate.data.accountId,
                tokenIds: parsedMandate.data.tokenIds,
                aliasIds: parsedMandate.data.aliasIds,
                actions: parsedMandate.data.actions,
                budgetTotal: parsedMandate.data.budgetTotal,
                expiresAt: parsedMandate.data.expiresAt,
                rateLimit: parsedMandate.data.rateLimit,
                approvalMode: parsedMandate.data.approvalMode,
              },
              warnings:
                parsedMandate.data.allowMultiAliasPersonal === false
                  ? ['single_alias_personal_enforced']
                  : [],
            }),
          );
          return;
        }

        if (method === 'GET' && url === '/owner/outbox?status=pending_approval') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              items: [
                mockOutboxItem('out_42', 'send:text', {
                  text: 'Hello, can we review my promotional discount? <script>bad</script>',
                }),
                mockOutboxItem('out_43', 'send:media', {
                  fileName: 'invoice-demo.pdf',
                  caption: 'March invoice',
                }),
                mockOutboxItem('out_44', 'send:menu', {
                  selectedOptionId: 'opt_yes',
                  selectedText: 'Yes, proceed',
                }),
                mockOutboxItem('out_45', 'send:text', {}),
                mockOutboxItem('out_46', 'send:text', { text: `${'x'.repeat(253)}...` }),
              ],
            }),
          );
          return;
        }

        if (method === 'POST' && url === '/owner/stepup/challenge') {
          const parsedChallenge = StrictOwnerStepUpChallengeBodySchema.safeParse(body);
          if (!parsedChallenge.success) {
            res.writeHead(400, { 'content-type': 'application/json' });
            res.end(
              JSON.stringify({
                code: 'ERR_VALIDATION',
                message: parsedChallenge.error.message,
                retryable: false,
              }),
            );
            return;
          }
          if (stepUp.challengeFailure) {
            res.writeHead(429, { 'content-type': 'application/json' });
            res.end(
              JSON.stringify({
                code: 'ERR_RATE_LIMITED',
                message: 'Too many step-up challenges',
                retryable: true,
              }),
            );
            return;
          }
          const challengeId = `chal_${challengeBindings.size + 1}`;
          challengeBindings.set(challengeId, parsedChallenge.data.params.outboxId);
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              challengeId,
              factorId: 'fac_1',
              factorType: stepUp.factorType,
              mode: 'factor',
              operation: parsedChallenge.data.operation,
              opHash: 'hash_demo',
              expiresAt: '2026-12-10T10:05:00Z',
              maxAttempts: 3,
            }),
          );
          return;
        }

        const approveOutboxMatch = /^\/owner\/outbox\/([^/]+)\/approve$/.exec(url);
        if (method === 'POST' && approveOutboxMatch?.[1]) {
          const parsedApprove = StrictOwnerOutboxApproveBodySchema.safeParse(body);
          if (!parsedApprove.success) {
            res.writeHead(400, { 'content-type': 'application/json' });
            res.end(
              JSON.stringify({
                code: 'ERR_VALIDATION',
                message: parsedApprove.error.message,
                retryable: false,
              }),
            );
            return;
          }
          const outboxId = decodeURIComponent(approveOutboxMatch[1]);
          const factorCredential =
            stepUp.factorType === 'passphrase'
              ? parsedApprove.data.stepUp.passphrase
              : parsedApprove.data.stepUp.code;
          if (
            challengeBindings.get(parsedApprove.data.stepUp.challengeId) !== outboxId ||
            factorCredential === undefined
          ) {
            res.writeHead(403, { 'content-type': 'application/json' });
            res.end(
              JSON.stringify({
                code: 'ERR_STEP_UP_REQUIRED',
                message: 'Step-up challenge does not match this operation',
                retryable: false,
              }),
            );
            return;
          }
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ item: { outboxId, status: 'queued_for_delivery' } }));
          return;
        }

        const rejectOutboxMatch = /^\/owner\/outbox\/([^/]+)\/reject$/.exec(url);
        if (method === 'POST' && rejectOutboxMatch?.[1]) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              item: {
                outboxId: decodeURIComponent(rejectOutboxMatch[1]),
                status: 'owner_rejected',
              },
            }),
          );
          return;
        }

        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: `Unhandled mock route: ${method} ${url}` }));
      });
    });

    rawServers.push(server);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', resolve);
    });
    const port = (server.address() as AddressInfo).port;
    return { url: `http://127.0.0.1:${port}`, calls, stepUp };
  }

  async function startMockDomainMcp(): Promise<{
    readonly url: string;
    readonly readToken: string;
    readonly invokedTools: string[];
    readonly sawOriginHeader: () => boolean;
    readonly setReportAnnotations: (annotations: { readOnlyHint?: boolean; destructiveHint?: boolean }) => void;
  }> {
    const readToken = 'dom_read_only_token_123';
    const invokedTools: string[] = [];
    let originSeen = false;
    let reportAnnotations: { readOnlyHint?: boolean; destructiveHint?: boolean } = { readOnlyHint: true };

    const server = http.createServer((req, res) => {
      if (req.headers.origin !== undefined) {
        originSeen = true;
        res.writeHead(403, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'Origin forbidden' }));
        return;
      }
      if (req.headers.authorization !== `Bearer ${readToken}`) {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'Unauthorized' }));
        return;
      }

      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const rpc = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
          id: number;
          method: string;
          params?: { name?: string };
        };

        if (rpc.method === 'initialize') {
          res.writeHead(200, {
            'content-type': 'application/json',
            'mcp-session-id': 'sess_mock_1',
          });
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: rpc.id,
              result: { protocolVersion: '2025-03-26', capabilities: { tools: {} } },
            }),
          );
          return;
        }

        if (rpc.method === 'tools/list') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: rpc.id,
              result: {
                tools: [
                  {
                    name: 'schedule_status',
                    description: 'Read-only schedule next-run ledger',
                    annotations: { readOnlyHint: true },
                  },
                  {
                    name: 'billcutter_savings_summary',
                    description: 'Read-only accumulated savings summary',
                    annotations: { readOnlyHint: true },
                  },
                  { name: 'billcutter_savings_report', annotations: reportAnnotations },
                  {
                    name: 'billcutter_propose_negotiation',
                    description: 'Write-adjacent proposal tool (must never be called by overview)',
                    annotations: { readOnlyHint: false },
                  },
                ],
              },
            }),
          );
          return;
        }

        if (rpc.method === 'tools/call' && typeof rpc.params?.name === 'string') {
          invokedTools.push(rpc.params.name);
          const payload =
            rpc.params.name === 'schedule_status'
              ? { jobs: [{ id: 'weekly-audit', nextRunAt: '2026-12-14T12:00:00Z' }] }
              : rpc.params.name === 'billcutter_savings_report'
                ? { version: 2, byCurrency: [{ currency: 'ARS', realizedSavingsMinor: 200 }] }
                : { estimatedMonthlySavingsUsd: 42.5, openNegotiations: 1 };
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: rpc.id,
              result: { structuredContent: payload },
            }),
          );
          return;
        }

        res.writeHead(400);
        res.end('{}');
      });
    });

    rawServers.push(server);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', resolve);
    });
    const port = (server.address() as AddressInfo).port;
    return {
      url: `http://127.0.0.1:${port}/mcp`,
      readToken,
      invokedTools,
      sawOriginHeader: () => originSeen,
      setReportAnnotations(annotations) { reportAnnotations = annotations; },
    };
  }

  it('executes full onboarding, QR stream, alias picker, savings group, presets, approvals, overview, and mcp-sync workflows', async () => {
    const bridge = await startMockOwnerBridge();
    const domainMcp = await startMockDomainMcp();

    const cc = createControlCenterServer({
      host: '127.0.0.1',
      port: 0,
      bridgeUrl: bridge.url,
      domainMcpTargets: [
        {
          id: 'billcutter-agent',
          name: 'Billcutter Agent',
          url: domainMcp.url,
          readToken: domainMcp.readToken,
        },
      ],
    });
    controlCenters.push(cc);
    const { url } = await cc.start();

    const api = async (method: string, route: string, body?: unknown) => {
      const headers: Record<string, string> = { accept: 'application/json' };
      if (method !== 'GET') {
        headers['x-csrf-token'] = cc.csrfToken;
      }
      if (body !== undefined) {
        headers['content-type'] = 'application/json';
      }
      const res = await fetch(`${url}${route}`, {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      return { status: res.status, json: (await res.json()) as Record<string, unknown> };
    };

    // 1. Pair & Health with explicit Desktop Tradeoffs
    const pairRes = await api('POST', '/api/bridge/pair', { pairingSecret: 'obp_valid_secret' });
    expect(pairRes.status).toBe(200);
    expect(pairRes.json.paired).toBe(true);

    const healthRes = await api('GET', '/api/health');
    expect(healthRes.status).toBe(200);
    expect(healthRes.json.paired).toBe(true);
    const tradeoffs = healthRes.json.desktopTradeoffs as { code: string }[];
    expect(tradeoffs.map((t) => t.code)).toEqual([
      'shared_desktop_os_user',
      'ptrace_scope_unverified_on_desktop',
    ]);

    // Rotate session works transparently in memory
    const rotateRes = await api('POST', '/api/bridge/rotate', {});
    expect(rotateRes.status).toBe(200);
    expect(rotateRes.json.paired).toBe(true);

    // 2. Accounts (bot & personal) + PATCH + Live QR NDJSON stream proxy
    const botAcc = await api('POST', '/api/accounts', { label: 'Savings Bot', role: 'bot' });
    expect(botAcc.status).toBe(201);
    const botAccountId = String(botAcc.json.id);
    expect(botAccountId).toBe('savings-bot');

    const botCreateBridgeCall = bridge.calls.find(
      (c) => c.method === 'POST' && c.url === '/owner/accounts',
    );
    expect(botCreateBridgeCall?.body).toEqual({
      id: 'savings-bot',
      displayName: 'Savings Bot',
      role: 'bot',
    });
    expect(botCreateBridgeCall?.body).not.toHaveProperty('label');
    expect(botCreateBridgeCall?.body).not.toHaveProperty('name');

    const personalAcc = await api('POST', '/api/accounts', {
      label: 'Primary Personal',
      role: 'personal',
    });
    expect(personalAcc.status).toBe(201);
    const personalAccountId = String(personalAcc.json.id);
    expect(personalAccountId).toBe('primary-personal');

    const unnamedAcc = await api('POST', '/api/accounts', { role: 'bot' });
    expect(unnamedAcc.status).toBe(201);
    expect(String(unnamedAcc.json.id)).toMatch(/^acc-bot-[a-f0-9]+$/);

    const patchBotAcc = await api('PATCH', `/api/accounts/${botAccountId}`, {
      label: 'Savings Bot Renamed',
      readMode: 'allowlist_only',
      stepUp: { code: '654321' },
    });
    expect(patchBotAcc.status).toBe(200);
    const patchAccountCall = bridge.calls.find(
      (c) => c.method === 'PATCH' && c.url === `/owner/accounts/${botAccountId}`,
    );
    expect(patchAccountCall?.body).toEqual({
      displayName: 'Savings Bot Renamed',
      readMode: 'allowlist_only',
      stepUp: { code: '654321' },
    });
    expect(patchAccountCall?.body).not.toHaveProperty('label');

    const linkStreamRes = await fetch(`${url}/api/accounts/${botAccountId}/link`, {
      method: 'POST',
      headers: {
        'x-csrf-token': cc.csrfToken,
        'content-type': 'application/json',
      },
      body: '{}',
    });
    expect(linkStreamRes.status).toBe(200);
    const ndjsonLines = (await linkStreamRes.text()).trim().split('\n');
    expect(ndjsonLines).toHaveLength(2);
    const firstEvent = JSON.parse(ndjsonLines[0] ?? '{}') as { type?: string; qrSvg?: string };
    expect(firstEvent.type).toBe('qr');
    expect(firstEvent.qrSvg).toContain('<svg ');
    expect(JSON.parse(ndjsonLines[1] ?? '{}')).toMatchObject({ type: 'connected' });

    // 3. Visual knownChats Alias Picker
    const chatsRes = await api('GET', `/api/accounts/${personalAccountId}/chats`);
    expect(chatsRes.status).toBe(200);
    const chats = chatsRes.json.chats as { displayName: string; chatId: string }[];
    expect(chats[0]?.displayName).toBe('Example ISP Support');

    const aliasRes = await api('POST', '/api/aliases', {
      accountId: personalAccountId,
      alias: 'isp_support',
      chatId: chats[0]?.chatId,
      displayName: chats[0]?.displayName,
    });
    expect(aliasRes.status).toBe(201);
    expect(aliasRes.json.id).toBe('alias_isp_support');

    // 4. 1-Click Dedicated Savings Group Creation (rejects personal, succeeds on bot)
    const badGroup = await api('POST', '/api/groups/setup', {
      accountId: personalAccountId,
      subject: 'Billcutter Savings',
      alias: 'billcutter_group',
      stepUp: { code: '654321' },
    });
    expect(badGroup.status).toBe(400);
    expect(badGroup.json.code).toBe('ERR_POLICY_DENIED');

    const goodGroup = await api('POST', '/api/groups/setup', {
      accountId: botAccountId,
      subject: 'Billcutter Savings',
      alias: 'billcutter_group',
      tokenName: 'billcutter-proactive',
      issueProactiveToken: true,
      stepUp: { code: '654321' },
    });
    expect(goodGroup.status).toBe(201);
    expect(goodGroup.json.proactiveSendOnly).toBe(true);
    expect(goodGroup.json.group).toMatchObject({
      aliasId: 'alias_billcutter_group',
      subject: 'Billcutter Savings',
    });
    expect(goodGroup.json.token).toMatchObject({
      scopes: ['send:text', 'mandates:read'],
      readAliasIds: null,
    });
    const tokenIssueCall = bridge.calls.find(
      (c) => c.method === 'POST' && c.url === '/owner/tokens',
    );
    expect(tokenIssueCall?.body).toEqual({
      name: 'billcutter-proactive',
      accountIds: [botAccountId],
      scopes: ['send:text', 'mandates:read'],
      readAliasIds: null,
      stepUp: { code: '654321' },
    });

    // 5. Role-Aware Mandate Presets (Personal Negotiation & Bot Control Group)
    const presetsRes = await api('GET', '/api/mandates/presets');
    expect(presetsRes.status).toBe(200);
    const presetList = presetsRes.json.presets as { id: string }[];
    expect(presetList.map((p) => p.id)).toEqual(['bot-control-group', 'personal-negotiation']);

    // Missing tokenIds rejected with ERR_VALIDATION
    const missingTokenIdsReject = await api('POST', '/api/mandates', {
      preset: 'personal-negotiation',
      accountId: personalAccountId,
      aliasIds: ['alias_isp_support'],
      stepUp: { code: '654321' },
    });
    expect(missingTokenIdsReject.status).toBe(400);
    expect(missingTokenIdsReject.json.code).toBe('ERR_VALIDATION');

    // Multi-alias rejected by default on personal-negotiation
    const multiAliasReject = await api('POST', '/api/mandates', {
      preset: 'personal-negotiation',
      accountId: personalAccountId,
      tokenIds: ['tok_negotiator_1'],
      aliasIds: ['alias_isp_support', 'alias_second'],
      stepUp: { code: '654321' },
    });
    expect(multiAliasReject.status).toBe(400);
    expect(multiAliasReject.json.code).toBe('ERR_POLICY_DENIED');

    const validPersonalMandate = await api('POST', '/api/mandates', {
      preset: 'personal-negotiation',
      accountId: personalAccountId,
      tokenIds: ['tok_negotiator_1'],
      aliasIds: ['alias_isp_support'],
      ttlMinutes: 180,
      maxMessages: 25,
      reason: 'Negotiate monthly ISP discount',
      stepUp: { code: '654321' },
    });
    expect(validPersonalMandate.status).toBe(201);
    expect(validPersonalMandate.json.preset).toBe('personal-negotiation');
    expect(String(validPersonalMandate.json.riskNotice)).toContain('Personal Account Risk Notice');
    expect(validPersonalMandate.json.mandate).toMatchObject({
      tokenIds: ['tok_negotiator_1'],
      actions: ['send:text', 'send:menu'],
      budgetTotal: 25,
      approvalMode: 'required',
      rateLimit: { count: 5, periodSeconds: 600 },
    });

    const mandateCalls = bridge.calls.filter(
      (c) => c.method === 'POST' && c.url === '/owner/mandates',
    );
    expect(mandateCalls).toHaveLength(1);
    const personalMandateBridgeBody = mandateCalls[0]?.body as Record<string, unknown>;
    expect(Object.keys(personalMandateBridgeBody).sort()).toEqual([
      'accountId',
      'actions',
      'aliasIds',
      'allowMultiAliasPersonal',
      'approvalMode',
      'budgetTotal',
      'expiresAt',
      'rateLimit',
      'stepUp',
      'tokenIds',
    ]);
    expect(personalMandateBridgeBody).not.toHaveProperty('ttlMinutes');
    expect(personalMandateBridgeBody).not.toHaveProperty('maxMessages');
    expect(personalMandateBridgeBody).not.toHaveProperty('reason');
    expect(personalMandateBridgeBody.rateLimit).toEqual({ count: 5, periodSeconds: 600 });

    // Bot control group preset with legacy rateLimit shape normalized to { count, periodSeconds }
    const validBotMandate = await api('POST', '/api/mandates', {
      preset: 'bot-control-group',
      accountId: botAccountId,
      tokenIds: ['tok_proactive_1'],
      aliasIds: ['alias_billcutter_group'],
      budgetTotal: 60,
      rateLimit: { maxMessages: 8, windowSeconds: 1800 },
      stepUp: { code: '654321' },
    });
    expect(validBotMandate.status).toBe(201);
    expect(validBotMandate.json.mandate).toMatchObject({
      tokenIds: ['tok_proactive_1'],
      actions: ['send:text'],
      budgetTotal: 60,
      approvalMode: 'auto',
      rateLimit: { count: 8, periodSeconds: 1800 },
    });

    // Personal preset also accepts canonical { count, periodSeconds } rateLimit directly
    const canonicalPersonalMandate = await api('POST', '/api/mandates', {
      preset: 'personal-negotiation',
      accountId: personalAccountId,
      tokenIds: ['tok_negotiator_1'],
      aliasIds: ['alias_isp_support'],
      budgetTotal: 22,
      rateLimit: { count: 4, periodSeconds: 600 },
      stepUp: { code: '654321' },
    });
    expect(canonicalPersonalMandate.status).toBe(201);
    expect(canonicalPersonalMandate.json.mandate).toMatchObject({
      budgetTotal: 22,
      rateLimit: { count: 4, periodSeconds: 600 },
    });

    // 6. Pending Approvals Inbox (Approve & Reject)
    const pendingRes = await api('GET', '/api/outbox/pending');
    expect(pendingRes.status).toBe(200);
    expect((pendingRes.json.items as { id: string }[])[0]?.id).toBe('out_42');

    const approveRes = await api('POST', '/api/outbox/out_42/approve', {
      stepUp: { code: '111222' },
    });
    expect(approveRes.status).toBe(200);
    expect((approveRes.json.item as { status: string }).status).toBe('queued_for_delivery');

    const rejectRes = await api('POST', '/api/outbox/out_42/reject', {});
    expect(rejectRes.status).toBe(200);
    expect((rejectRes.json.item as { status: string }).status).toBe('owner_rejected');

    // 7. Read-Only Domain MCP Overview
    const overviewRes = await api('GET', '/api/agents/overview');
    expect(overviewRes.status).toBe(200);
    expect(overviewRes.json.readOnlyEnforced).toBe(true);
    expect(domainMcp.sawOriginHeader()).toBe(false);
    expect(domainMcp.invokedTools).toEqual(['schedule_status', 'billcutter_savings_summary', 'billcutter_savings_report']);
    expect(domainMcp.invokedTools).not.toContain('billcutter_propose_negotiation');
    const overviewAgents = overviewRes.json.agents as {
      id: string;
      status: string;
      summaries: Record<string, unknown>;
    }[];
    expect(overviewAgents[0]?.status).toBe('ok');
    expect(overviewAgents[0]?.summaries.billcutter_savings_summary).toEqual({
      estimatedMonthlySavingsUsd: 42.5,
      openNegotiations: 1,
    });
    expect(overviewAgents[0]?.summaries.billcutter_savings_report).toEqual({
      version: 2,
      byCurrency: [{ currency: 'ARS', realizedSavingsMinor: 200 }],
    });
    for (const annotations of [{}, { readOnlyHint: true, destructiveHint: true }]) {
      domainMcp.setReportAnnotations(annotations);
      domainMcp.invokedTools.length = 0;
      expect((await api('GET', '/api/agents/overview')).status).toBe(200);
      expect(domainMcp.invokedTools).toEqual(['schedule_status', 'billcutter_savings_summary']);
    }

    // 8. 1-Click AI Client Sync: Dry-Run Preview, Atomic Backup Apply, and Invariant I7 check
    const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-sync-test-'));
    tempDirs.push(tmpOut);

    const previewRes = await api('POST', '/api/mcp-sync/preview', {
      profile: 'ops',
      clients: ['claude-desktop', 'opencode'],
      outDir: tmpOut,
    });
    expect(previewRes.status).toBe(200);
    expect(previewRes.json.dryRun).toBe(true);
    expect(previewRes.json.invariantI7Passed).toBe(true);
    // Dry-run must NOT write any files to disk
    expect(fs.readdirSync(tmpOut)).toHaveLength(0);

    // Pre-populate an existing file to verify atomic backup + unmanaged server preservation
    const claudePath = path.join(tmpOut, 'claude_desktop_config.json');
    fs.writeFileSync(
      claudePath,
      JSON.stringify({ mcpServers: { 'existing-user-tool': { url: 'http://127.0.0.1:9999/mcp' } } }),
      'utf8',
    );

    const applyRes = await api('POST', '/api/mcp-sync/apply', {
      profile: 'ops',
      clients: ['claude-desktop'],
      outDir: tmpOut,
    });
    expect(applyRes.status).toBe(200);
    expect(applyRes.json.dryRun).toBe(false);
    const configResult = applyRes.json.configResult as {
      writtenPaths: string[];
      backupPaths: string[];
    };
    expect(configResult.writtenPaths).toEqual([claudePath]);
    expect(configResult.backupPaths).toHaveLength(1);
    const mergedContent = JSON.parse(fs.readFileSync(claudePath, 'utf8')) as {
      mcpServers: Record<string, unknown>;
    };
    expect(mergedContent.mcpServers['existing-user-tool']).toBeDefined();
    expect(mergedContent.mcpServers['billcutter-agent']).toBeDefined();

    // Mixing wa-gateway read with domain propose in wa-reader profile fails closed with ERR_INVARIANT_I7
    const i7Fail = await api('POST', '/api/mcp-sync/preview', {
      profile: 'wa-reader',
      clients: ['claude-desktop'],
      outDir: tmpOut,
      extraServers: [
        {
          id: 'billcutter-agent',
          tomlKey: 'billcutter_agent',
          kind: 'domain-agent',
          url: 'http://127.0.0.1:8791/mcp',
          scopes: ['propose'],
          transport: 'http',
          tokenEnvVar: 'BILLCUTTER_MCP_TOKEN',
        },
      ],
    });
    expect(i7Fail.status).toBe(400);
    expect(i7Fail.json.code).toBe('ERR_INVARIANT_I7');
  });

  describe('pending approvals inbox against the gateway contract', () => {
    async function startPairedApp(): Promise<{
      readonly bridge: Awaited<ReturnType<typeof startMockOwnerBridge>>;
      readonly api: (
        method: string,
        route: string,
        body?: unknown,
      ) => Promise<{ status: number; json: Record<string, unknown> }>;
    }> {
      const bridge = await startMockOwnerBridge();
      const cc = createControlCenterServer({ host: '127.0.0.1', port: 0, bridgeUrl: bridge.url });
      controlCenters.push(cc);
      const { url } = await cc.start();
      const api = async (method: string, route: string, body?: unknown) => {
        const headers: Record<string, string> = { accept: 'application/json' };
        if (method !== 'GET') headers['x-csrf-token'] = cc.csrfToken;
        if (body !== undefined) headers['content-type'] = 'application/json';
        const res = await fetch(`${url}${route}`, {
          method,
          headers,
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });
        return { status: res.status, json: (await res.json()) as Record<string, unknown> };
      };
      const paired = await api('POST', '/api/bridge/pair', { pairingSecret: 'obp_valid_secret' });
      expect(paired.status).toBe(200);
      return { bridge, api };
    }

    const callsTo = (bridge: { readonly calls: RecordedBridgeCall[] }, pattern: RegExp) =>
      bridge.calls.filter((c) => c.method === 'POST' && pattern.test(c.url));

    it('maps gateway items so text, media, menu and empty previews are all readable', async () => {
      const { api } = await startPairedApp();
      const res = await api('GET', '/api/outbox/pending');
      expect(res.status).toBe(200);
      const reason = 'personal_negotiation_mandate_requires_approval';
      const base = { aliasId: 'alias_isp_support', approvalReason: reason };
      expect(res.json.items).toEqual([
        {
          ...base,
          id: 'out_42',
          action: 'send:text',
          text: 'Hello, can we review my promotional discount? <script>bad</script>',
        },
        {
          ...base,
          id: 'out_43',
          action: 'send:media',
          text: 'File: invoice-demo.pdf\nCaption: March invoice',
        },
        {
          ...base,
          id: 'out_44',
          action: 'send:menu',
          text: 'Option: opt_yes\nLabel: Yes, proceed',
        },
        { ...base, id: 'out_45', action: 'send:text', text: '[no preview available]' },
        {
          ...base,
          id: 'out_46',
          action: 'send:text',
          text: `${'x'.repeat(253)}...\n[this preview may be cut; the full content is what gets approved]`,
        },
      ]);
    });

    it('approves with a TOTP code bound to the item through a fresh challenge', async () => {
      const { bridge, api } = await startPairedApp();
      const res = await api('POST', '/api/outbox/out_44/approve', { stepUp: { code: '111222' } });
      expect(res.status).toBe(200);
      expect((res.json.item as { status: string }).status).toBe('queued_for_delivery');

      const challenges = callsTo(bridge, /^\/owner\/stepup\/challenge$/);
      expect(challenges.map((c) => c.body)).toEqual([
        { operation: 'outbox:approve', params: { outboxId: 'out_44' }, mode: 'factor' },
      ]);
      const approvals = callsTo(bridge, /^\/owner\/outbox\/out_44\/approve$/);
      expect(approvals.map((c) => c.body)).toEqual([
        { stepUp: { challengeId: 'chal_1', code: '111222' } },
      ]);
    });

    it('sends the typed credential as passphrase when the gateway picks the passphrase factor', async () => {
      const { bridge, api } = await startPairedApp();
      bridge.stepUp.factorType = 'passphrase';
      const res = await api('POST', '/api/outbox/out_43/approve', {
        stepUp: { code: 'synthetic passphrase value' },
      });
      expect(res.status).toBe(200);
      const approvals = callsTo(bridge, /^\/owner\/outbox\/out_43\/approve$/);
      expect(approvals.map((c) => c.body)).toEqual([
        { stepUp: { challengeId: 'chal_1', passphrase: 'synthetic passphrase value' } },
      ]);
    });

    it('refuses a passkey factor without calling approve', async () => {
      const { bridge, api } = await startPairedApp();
      bridge.stepUp.factorType = 'passkey';
      const res = await api('POST', '/api/outbox/out_42/approve', { stepUp: { code: '111222' } });
      expect(res.status).toBe(403);
      expect(res.json.code).toBe('ERR_POLICY_DENIED');
      expect(String(res.json.error)).toContain('passkey');
      expect(String(res.json.error)).toContain('wa-owner outbox approve out_42 --wait-passkey');
      expect(callsTo(bridge, /\/approve$/)).toHaveLength(0);
    });

    it('passes a failed challenge through without calling approve', async () => {
      const { bridge, api } = await startPairedApp();
      bridge.stepUp.challengeFailure = true;
      const res = await api('POST', '/api/outbox/out_42/approve', { stepUp: { code: '111222' } });
      expect(res.status).toBe(429);
      expect(res.json).toEqual({
        code: 'ERR_RATE_LIMITED',
        message: 'Too many step-up challenges',
        retryable: true,
      });
      expect(callsTo(bridge, /\/approve$/)).toHaveLength(0);
    });

    it('forwards a caller-supplied challengeId unchanged and creates no challenge', async () => {
      const { bridge, api } = await startPairedApp();
      const stepUp = { challengeId: 'chal_external', code: '111222' };
      await api('POST', '/api/outbox/out_42/approve', { stepUp });
      expect(callsTo(bridge, /^\/owner\/stepup\/challenge$/)).toHaveLength(0);
      expect(callsTo(bridge, /^\/owner\/outbox\/out_42\/approve$/).map((c) => c.body)).toEqual([
        { stepUp },
      ]);
    });

    it('still requires a non-empty step-up credential before contacting the gateway', async () => {
      const { bridge, api } = await startPairedApp();
      const res = await api('POST', '/api/outbox/out_42/approve', { stepUp: { code: '  ' } });
      expect(res.status).toBe(400);
      expect(callsTo(bridge, /^\/owner\/stepup\/challenge$/)).toHaveLength(0);
      expect(callsTo(bridge, /\/approve$/)).toHaveLength(0);
    });

    it('refuses a step-up object without a usable credential before creating a challenge', async () => {
      const { bridge, api } = await startPairedApp();
      const res = await api('POST', '/api/outbox/out_42/approve', { stepUp: { unknownKey: 'abc' } });
      expect(res.status).toBe(400);
      expect(callsTo(bridge, /^\/owner\/stepup\/challenge$/)).toHaveLength(0);
      expect(callsTo(bridge, /\/approve$/)).toHaveLength(0);
    });

    it('rejects using the mapped item id', async () => {
      const { bridge, api } = await startPairedApp();
      const pending = await api('GET', '/api/outbox/pending');
      const first = (pending.json.items as { id: string }[])[0];
      const res = await api('POST', `/api/outbox/${String(first?.id)}/reject`, {});
      expect(res.status).toBe(200);
      expect(callsTo(bridge, /^\/owner\/outbox\/out_42\/reject$/)).toHaveLength(1);
    });
  });

  it('preserves explicit expiresAt verbatim for step-up opHash binding and rejects timestamps outside preset TTL window', () => {
    const nowMs = Date.now();
    // Valid personal-negotiation timestamp within [119, 241] minutes (including 60s grace window)
    const exactExpiresAt = new Date(nowMs + 180 * 60_000 + 347).toISOString();
    const parsedValid = CreateMandatePresetInputSchema.parse({
      preset: 'personal-negotiation',
      accountId: 'primary-personal',
      tokenIds: ['tok_negotiator_1'],
      aliasIds: ['alias_isp_support'],
      expiresAt: exactExpiresAt,
      stepUp: { challengeId: 'ch_1', code: '654321' },
    });
    const built = buildMandatePayloadFromPreset(parsedValid);
    expect(built.bridgePayload.expiresAt).toBe(exactExpiresAt);

    // Within 60s lower grace window (119.5 min for personal-negotiation minTtlMinutes=120)
    const graceExpiresAt = new Date(nowMs + 119.5 * 60_000).toISOString();
    const parsedGrace = CreateMandatePresetInputSchema.parse({
      preset: 'personal-negotiation',
      accountId: 'primary-personal',
      tokenIds: ['tok_negotiator_1'],
      aliasIds: ['alias_isp_support'],
      expiresAt: graceExpiresAt,
      stepUp: { challengeId: 'ch_2', code: '654321' },
    });
    expect(buildMandatePayloadFromPreset(parsedGrace).bridgePayload.expiresAt).toBe(graceExpiresAt);

    // Too soon (below minTtlMinutes - 1 = 119 minutes)
    const tooSoonExpiresAt = new Date(nowMs + 110 * 60_000).toISOString();
    expect(() =>
      buildMandatePayloadFromPreset(
        CreateMandatePresetInputSchema.parse({
          preset: 'personal-negotiation',
          accountId: 'primary-personal',
          tokenIds: ['tok_negotiator_1'],
          aliasIds: ['alias_isp_support'],
          expiresAt: tooSoonExpiresAt,
          stepUp: { challengeId: 'ch_3', code: '654321' },
        }),
      ),
    ).toThrow(/requires expiresAt within \[119, 241\] minutes/);

    // Too far (above maxTtlMinutes + 1 = 241 minutes)
    const tooFarExpiresAt = new Date(nowMs + 250 * 60_000).toISOString();
    expect(() =>
      buildMandatePayloadFromPreset(
        CreateMandatePresetInputSchema.parse({
          preset: 'personal-negotiation',
          accountId: 'primary-personal',
          tokenIds: ['tok_negotiator_1'],
          aliasIds: ['alias_isp_support'],
          expiresAt: tooFarExpiresAt,
          stepUp: { challengeId: 'ch_4', code: '654321' },
        }),
      ),
    ).toThrow(/requires expiresAt within \[119, 241\] minutes/);

    // Unparseable timestamp
    expect(() =>
      buildMandatePayloadFromPreset(
        CreateMandatePresetInputSchema.parse({
          preset: 'personal-negotiation',
          accountId: 'primary-personal',
          tokenIds: ['tok_negotiator_1'],
          aliasIds: ['alias_isp_support'],
          expiresAt: 'not-an-iso-timestamp',
          stepUp: { challengeId: 'ch_5', code: '654321' },
        }),
      ),
    ).toThrow(/Invalid expiresAt timestamp/);
  });
});
