import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  AgentSdkError,
  assertLoopbackBindHost,
  createAgentLogger,
  createAgentRuntime,
  createAgentScheduler,
  createDomainMcpServer,
  createGatewayMcpClient,
  DEFAULT_V1_2_REQUIRED_CAPABILITIES,
  defineDomainTool,
  defineSchedule,
  GATEWAY_CAPABILITIES,
  GATEWAY_V1_1_CAPABILITIES,
  openAgentStore,
  ScheduleStatusOutputSchema,
  verifyGatewayCapabilities,
  type AgentStore,
  type DomainMcpScope,
  type DomainMcpServer,
} from '../src/index.js';

async function rawHttpRequest(options: {
  port: number;
  method: string;
  path: string;
  headers?: Record<string, string>;
  body?: string;
}): Promise<{ status: number; headers: http.IncomingHttpHeaders; text: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: options.port,
        method: options.method,
        path: options.path,
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => {
          chunks.push(chunk);
        });
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            text: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('error', reject);
    if (options.body !== undefined) {
      req.write(options.body);
    }
    req.end();
  });
}

async function connectMcpClient(url: string, bearerToken: string): Promise<Client> {
  const client = new Client({ name: 'sdk-test-client', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    requestInit: {
      headers: {
        Authorization: `Bearer ${bearerToken}`,
      },
    },
  });
  await client.connect(transport);
  return client;
}

interface FakeGatewayServer {
  readonly url: string;
  readonly port: number;
  responseMode: 'json' | 'sse';
  capabilities: string[];
  readAliasIds: string[] | null | undefined;
  sendErrorCode: string | null;
  stop(): Promise<void>;
}

const gatewayAlias = {
  id: 'alias-alerts-group',
  accountId: 'acct-bot',
  alias: 'alerts_group',
  type: 'group',
  displayName: 'Savings Alerts',
  allowlisted: true,
};

async function startFakeGatewayMcpServer(
  expectedToken: string,
  inventory: { aliases?: Record<string, unknown>; mandates?: Record<string, unknown> } = {},
): Promise<FakeGatewayServer> {
  const state: {
    responseMode: 'json' | 'sse';
    capabilities: string[];
    readAliasIds: string[] | null | undefined;
    sendErrorCode: string | null;
  } = {
    responseMode: 'json',
    capabilities: [...GATEWAY_CAPABILITIES],
    readAliasIds: ['alias-alerts-group'],
    sendErrorCode: null,
  };

  const server = http.createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${expectedToken}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          code: 'ERR_UNAUTHORIZED',
          message: 'Invalid bearer token',
          retryable: false,
        }),
      );
      return;
    }

    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        id: number;
        method: string;
        params?: { name?: string; arguments?: Record<string, unknown> };
      };

      const toolName = body.params?.name ?? '';
      let rpcResult: Record<string, unknown>;

      if (toolName === 'wa_accounts_list') {
        const structured: Record<string, unknown> = {
          accounts: [
            {
              id: 'acct-bot',
              displayName: 'Bot Account',
              role: 'bot',
              status: 'connected',
              policyProfiles: ['group-allowlist'],
              linkedAt: '2026-12-01T00:00:00.000Z',
            },
            {
              id: 'acct-personal',
              displayName: 'Primary Personal Account',
              role: 'personal',
              status: 'connected',
              policyProfiles: ['mandate-scoped'],
              linkedAt: '2026-12-02T00:00:00.000Z',
            },
          ],
          gatewayCapabilities: state.capabilities,
        };
        if (state.readAliasIds !== undefined) {
          structured.readAliasIds = state.readAliasIds;
        }
        rpcResult = {
          content: [{ type: 'text', text: JSON.stringify(structured) }],
          structuredContent: structured,
        };
      } else if (toolName === 'wa_aliases_list') {
        const structured = inventory.aliases ?? {
          accountId: 'acct-bot',
          aliases: [gatewayAlias],
        };
        rpcResult = {
          content: [{ type: 'text', text: JSON.stringify(structured) }],
          structuredContent: structured,
        };
      } else if (toolName === 'wa_messages_list') {
        const structured = {
          accountId: 'acct-bot',
          messages: [],
          nextCursor: 'cur-1',
          cursorExpired: false,
        };
        rpcResult = {
          content: [{ type: 'text', text: JSON.stringify(structured) }],
          structuredContent: structured,
        };
      } else if (toolName === 'wa_messages_wait') {
        const structured = {
          accountId: 'acct-bot',
          messages: [
            {
              messageId: 'msg-gw-1',
              accountId: 'acct-bot',
              aliasId: 'alias-alerts-group',
              direction: 'inbound',
              origin: 'device',
              participantAliasId: 'alias-alice',
              timestamp: '2026-12-04T15:00:00.000Z',
              cursor: 'cur-gw-1',
              untrusted: true,
              fields: {
                untrusted: true,
                text: { untrusted: true, value: 'Choose an option', truncated: false },
                directText: true,
                truncated: false,
              },
              menuOptions: {
                untrusted: true,
                menuKind: 'list',
                options: [
                  {
                    id: 'opt_billing',
                    label: { untrusted: true, value: 'Billing & Discounts', truncated: false },
                    description: { untrusted: true, value: 'Check active offers', truncated: false },
                  },
                  {
                    id: 'opt_agent',
                    label: { untrusted: true, value: 'Talk to an advisor', truncated: false },
                  },
                ],
                expiresAtHint: '2026-12-04T15:15:00.000Z',
                truncated: false,
              },
            },
          ],
          cursor: 'cur-gw-1',
          timedOut: false,
          cursorExpired: false,
        };
        rpcResult = {
          content: [{ type: 'text', text: JSON.stringify(structured) }],
          structuredContent: structured,
        };
      } else if (toolName === 'wa_send_text' || toolName === 'wa_menu_reply') {
        if (state.sendErrorCode !== null) {
          rpcResult = {
            isError: true,
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  code: state.sendErrorCode,
                  message: `Simulated ${state.sendErrorCode}`,
                  retryable: state.sendErrorCode === 'ERR_RATE_LIMITED',
                }),
              },
            ],
          };
        } else {
          const structured = {
            outboxId: toolName === 'wa_menu_reply' ? 'ob-menu-100' : 'ob-100',
            status: 'queued',
            messageId: toolName === 'wa_menu_reply' ? 'msg-menu-100' : 'msg-out-100',
            replayed: false,
          };
          rpcResult = {
            content: [{ type: 'text', text: JSON.stringify(structured) }],
            structuredContent: structured,
          };
        }
      } else if (toolName === 'wa_media_download') {
        const structured = {
          messageId: 'msg-media-1',
          mimeType: 'image/jpeg',
          sha256: 'a'.repeat(64),
          sizeBytes: 4,
          fileName: 'receipt.jpg',
          contentBase64: 'AQIDBA==',
        };
        rpcResult = {
          content: [{ type: 'text', text: JSON.stringify(structured) }],
          structuredContent: structured,
        };
      } else if (toolName === 'wa_mandates_list') {
        const structured = inventory.mandates ?? {
          accountId: 'acct-bot',
          mandates: [],
        };
        rpcResult = {
          content: [{ type: 'text', text: JSON.stringify(structured) }],
          structuredContent: structured,
        };
      } else if (toolName === 'wa_outbox_status') {
        const structured = {
          item: {
            outboxId: 'ob-100',
            accountId: 'acct-bot',
            aliasId: 'alias-alerts-group',
            action: 'send:text',
            status: 'delivered',
            messageId: 'msg-out-100',
            createdAt: '2026-12-04T15:00:00.000Z',
            updatedAt: '2026-12-04T15:00:05.000Z',
          },
        };
        rpcResult = {
          content: [{ type: 'text', text: JSON.stringify(structured) }],
          structuredContent: structured,
        };
      } else {
        rpcResult = {
          isError: true,
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                code: 'ERR_VALIDATION',
                message: `Unknown tool ${toolName}`,
                retryable: false,
              }),
            },
          ],
        };
      }

      const rpcEnvelope = { jsonrpc: '2.0', id: body.id, result: rpcResult };
      if (state.responseMode === 'sse') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
        res.end(`event: message\ndata: ${JSON.stringify(rpcEnvelope)}\n\n`);
      } else {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(rpcEnvelope));
      }
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve();
    });
  });

  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    port,
    get responseMode() {
      return state.responseMode;
    },
    set responseMode(v) {
      state.responseMode = v;
    },
    get capabilities() {
      return state.capabilities;
    },
    set capabilities(v) {
      state.capabilities = v;
    },
    get readAliasIds() {
      return state.readAliasIds;
    },
    set readAliasIds(v) {
      state.readAliasIds = v;
    },
    get sendErrorCode() {
      return state.sendErrorCode;
    },
    set sendErrorCode(v) {
      state.sendErrorCode = v;
    },
    async stop(): Promise<void> {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => {
          if (err !== undefined) {
            reject(err);
            return;
          }
          resolve();
        });
      });
    },
  };
}

describe('packages/sdk — V1.1/V1.2 capability gate, GatewayMcpClient & hardened Domain MCP server', () => {
  const serversToStop: { stop(): Promise<void> }[] = [];
  const storesToClose: AgentStore[] = [];
  const tempDirs: string[] = [];

  afterEach(async () => {
    for (const srv of serversToStop.splice(0)) {
      await srv.stop();
    }
    for (const s of storesToClose.splice(0)) {
      s.close();
    }
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  describe('GatewayMcpClient + verifyGatewayCapabilities (V1.1 & V1.2 over real loopback HTTP)', () => {
    it('roundtrips V1.1/V1.2 tools over JSON and SSE, parses account.role and menuOptions, and classifies errors', async () => {
      const gwToken = 'gw-token-1234567890';
      const fakeGw = await startFakeGatewayMcpServer(gwToken);
      serversToStop.push(fakeGw);

      const client = createGatewayMcpClient({
        endpointUrl: fakeGw.url,
        bearerToken: gwToken,
      });

      const accounts = await client.listAccounts();
      expect(accounts.accounts).toHaveLength(2);
      expect(accounts.accounts[0]?.role).toBe('bot');
      expect(accounts.accounts[1]?.role).toBe('personal');
      expect(accounts.readAliasIds).toEqual(['alias-alerts-group']);

      const aliases = await client.listAliases('acct-bot');
      expect(aliases).toEqual({ accountId: 'acct-bot', aliases: [gatewayAlias] });

      const listRes = await client.listMessages({ accountId: 'acct-bot' });
      expect(listRes.nextCursor).toBe('cur-1');

      fakeGw.responseMode = 'sse';
      const waitRes = await client.waitMessages({
        accountId: 'acct-bot',
        aliasIds: ['alias-alerts-group'],
        timeoutSeconds: 5,
      });
      expect(waitRes.messages).toHaveLength(1);
      expect(waitRes.messages[0]?.origin).toBe('device');
      expect(waitRes.messages[0]?.fields.directText).toBe(true);
      expect(waitRes.messages[0]?.menuOptions).toEqual({
        untrusted: true,
        menuKind: 'list',
        options: [
          {
            id: 'opt_billing',
            label: { untrusted: true, value: 'Billing & Discounts', truncated: false },
            description: { untrusted: true, value: 'Check active offers', truncated: false },
          },
          {
            id: 'opt_agent',
            label: { untrusted: true, value: 'Talk to an advisor', truncated: false },
          },
        ],
        expiresAtHint: '2026-12-04T15:15:00.000Z',
        truncated: false,
      });

      const sendRes = await client.sendText({
        accountId: 'acct-bot',
        aliasId: 'alias-alerts-group',
        text: 'Hello via SSE',
        idempotencyKey: 'idem-sse-1',
      });
      expect(sendRes.outboxId).toBe('ob-100');

      const menuRes = await client.replyMenu({
        accountId: 'acct-bot',
        aliasId: 'alias-alerts-group',
        targetMessageId: 'msg-gw-1',
        selectedOptionId: 'opt_billing',
        selectedText: 'Billing & Discounts',
        idempotencyKey: 'idem-menu-1',
      });
      expect(menuRes.outboxId).toBe('ob-menu-100');

      const mediaRes = await client.downloadMedia({
        accountId: 'acct-bot',
        messageId: 'msg-media-1',
      });
      expect(mediaRes.mimeType).toBe('image/jpeg');

      const mandatesRes = await client.listMandates('acct-bot');
      expect(mandatesRes).toEqual({ accountId: 'acct-bot', mandates: [] });

      const outboxStatus = await client.getOutboxStatus({
        accountId: 'acct-bot',
        outboxId: 'ob-100',
      });
      expect(outboxStatus.item.status).toBe('delivered');

      fakeGw.sendErrorCode = 'ERR_MANDATE_EXPIRED';
      await expect(
        client.sendText({
          accountId: 'acct-bot',
          aliasId: 'alias-alerts-group',
          text: 'fail',
          idempotencyKey: 'idem-fail-1',
        }),
      ).rejects.toMatchObject({
        code: 'ERR_MANDATE_EXPIRED',
        retryable: false,
      });

      fakeGw.sendErrorCode = 'ERR_RATE_LIMITED';
      await expect(
        client.sendText({
          accountId: 'acct-bot',
          aliasId: 'alias-alerts-group',
          text: 'rate-limited',
          idempotencyKey: 'idem-fail-2',
        }),
      ).rejects.toMatchObject({
        code: 'ERR_RATE_LIMITED',
        retryable: true,
      });

      const badClient = createGatewayMcpClient({
        endpointUrl: fakeGw.url,
        bearerToken: 'wrong-token',
      });
      await expect(badClient.listAccounts()).rejects.toMatchObject({
        code: 'ERR_UNAUTHORIZED',
        httpStatus: 401,
      });
    });

    const elevation = {
      id: 'elevation-1',
      accountId: 'acct-bot',
      actions: ['send:text', 'send:menu', 'send:media'],
      targetMode: 'all_except_blacklist',
      aliasIds: [],
      budgetTotal: 100,
      budgetRemaining: 0,
      rateLimit: { count: 1000, periodSeconds: 3600 },
      rateUsedInWindow: 7,
      approvalMode: 'required',
      expiresAt: '2026-12-04T16:00:00.000Z',
      createdAt: '2026-12-04T15:00:00.000Z',
    };

    it.each(['inventory-cursor', null])('preserves extended inventory with cursor %s and checks only scoped read aliases', async (nextCursor) => {
      const aliases = {
        accountId: 'acct-bot',
        aliases: [
          { ...gatewayAlias, source: 'owner' },
          { ...gatewayAlias, id: 'alias-other-group', alias: 'other_group', source: 'auto' },
        ],
        nextCursor,
      };
      const mandates = {
        accountId: 'acct-bot',
        mandates: [],
        elevations: [
          elevation,
          { ...elevation, id: 'elevation-2', rateLimit: null, rateUsedInWindow: null },
        ],
      };
      const gwToken = 'gw-inventory-token';
      const fakeGw = await startFakeGatewayMcpServer(gwToken, { aliases, mandates });
      serversToStop.push(fakeGw);
      const client = createGatewayMcpClient({ endpointUrl: fakeGw.url, bearerToken: gwToken });
      const capabilityGate = { mode: 'strict', expectedReadAliasIds: ['alias-alerts-group'] } as const;

      await expect(client.listAliases('acct-bot')).resolves.toEqual(aliases);
      await expect(client.listMandates('acct-bot')).resolves.toEqual(mandates);
      await expect(verifyGatewayCapabilities(client, capabilityGate)).resolves.toMatchObject({
        readAliasIds: ['alias-alerts-group'],
      });

      fakeGw.readAliasIds = ['alias-alerts-group', 'alias-other-group'];
      await expect(verifyGatewayCapabilities(client, capabilityGate)).rejects.toMatchObject({
        code: 'ERR_CAPABILITY_GATE_FAILED',
      });
    });

    it.each([
      ['unsupported source', { aliases: [{ ...gatewayAlias, source: 'manual' }] }],
      ['non-string cursor', { nextCursor: 12 }],
      ['unknown alias field', { aliases: [{ ...gatewayAlias, privateField: true }] }],
    ])('rejects alias inventory with %s', async (_description, invalidFields) => {
      const gwToken = 'gw-inventory-token';
      const fakeGw = await startFakeGatewayMcpServer(gwToken, {
        aliases: { accountId: 'acct-bot', aliases: [gatewayAlias], ...invalidFields },
      });
      serversToStop.push(fakeGw);
      const client = createGatewayMcpClient({ endpointUrl: fakeGw.url, bearerToken: gwToken });

      await expect(client.listAliases('acct-bot')).rejects.toMatchObject({
        code: 'ERR_GATEWAY_PROTOCOL',
        details: { tool: 'wa_aliases_list' },
      });
    });

    it.each([
      ['a non-array elevation field', {}],
      ['a missing elevation id', [{ ...elevation, id: undefined }]],
      ['an unsupported elevation action', [{ ...elevation, actions: ['media:download'] }]],
      ['an unsupported elevation target mode', [{ ...elevation, targetMode: 'all' }]],
      ['an out-of-range elevation budget', [{ ...elevation, budgetTotal: 101 }]],
      ['an out-of-range elevation rate', [{ ...elevation, rateLimit: { count: 1001, periodSeconds: 3600 } }]],
      ['an unknown elevation field', [{ ...elevation, privateField: true }]],
    ])('rejects mandate inventory with %s', async (_description, elevations) => {
      const gwToken = 'gw-inventory-token';
      const fakeGw = await startFakeGatewayMcpServer(gwToken, {
        mandates: { accountId: 'acct-bot', mandates: [], elevations },
      });
      serversToStop.push(fakeGw);
      const client = createGatewayMcpClient({ endpointUrl: fakeGw.url, bearerToken: gwToken });

      await expect(client.listMandates('acct-bot')).rejects.toMatchObject({
        code: 'ERR_GATEWAY_PROTOCOL',
        details: { tool: 'wa_mandates_list' },
      });
    });

    it('verifies V1.2 capability flags (owner_group_create, structured_menu_options, account_role_metadata) and fails closed on missing capability or unscoped readAliasIds', async () => {
      const gwToken = 'gw-cap-token';
      const fakeGw = await startFakeGatewayMcpServer(gwToken);
      serversToStop.push(fakeGw);

      const client = createGatewayMcpClient({
        endpointUrl: fakeGw.url,
        bearerToken: gwToken,
      });

      // Full V1.2 strict pass
      const okV12 = await verifyGatewayCapabilities(client, {
        mode: 'strict',
        requiredCapabilities: DEFAULT_V1_2_REQUIRED_CAPABILITIES,
        expectedReadAliasIds: ['alias-alerts-group'],
      });
      expect(okV12.degraded).toBe(false);
      expect(okV12.readAliasIds).toEqual(['alias-alerts-group']);
      expect(okV12.advertisedCapabilities).toContain('owner_group_create');
      expect(okV12.advertisedCapabilities).toContain('structured_menu_options');
      expect(okV12.advertisedCapabilities).toContain('account_role_metadata');

      // Fail closed in strict mode when V1.2 `structured_menu_options` is missing
      fakeGw.capabilities = [...GATEWAY_V1_1_CAPABILITIES, 'owner_group_create', 'account_role_metadata'];
      await expect(
        verifyGatewayCapabilities(client, {
          mode: 'strict',
          requiredCapabilities: DEFAULT_V1_2_REQUIRED_CAPABILITIES,
          expectedReadAliasIds: ['alias-alerts-group'],
        }),
      ).rejects.toMatchObject({
        code: 'ERR_CAPABILITY_GATE_FAILED',
        details: expect.objectContaining({
          missingCapabilities: ['structured_menu_options'],
        }) as unknown,
      });

      // Fail closed on unexpected extra alias
      fakeGw.capabilities = [...GATEWAY_CAPABILITIES];
      fakeGw.readAliasIds = ['alias-alerts-group', 'alias-other-group'];
      await expect(
        verifyGatewayCapabilities(client, {
          mode: 'strict',
          expectedReadAliasIds: ['alias-alerts-group'],
        }),
      ).rejects.toMatchObject({ code: 'ERR_CAPABILITY_GATE_FAILED' });

      // Fail closed on null readAliasIds (unscoped token)
      fakeGw.readAliasIds = null;
      await expect(
        verifyGatewayCapabilities(client, { mode: 'strict' }),
      ).rejects.toMatchObject({ code: 'ERR_CAPABILITY_GATE_FAILED' });
      await expect(
        verifyGatewayCapabilities(client, { mode: 'degraded' }),
      ).rejects.toMatchObject({ code: 'ERR_CAPABILITY_GATE_FAILED' });

      // Degraded mode allows missing optional capability while returning degraded=true
      fakeGw.readAliasIds = ['alias-alerts-group'];
      fakeGw.capabilities = [...GATEWAY_V1_1_CAPABILITIES];
      const degraded = await verifyGatewayCapabilities(client, {
        mode: 'degraded',
        requiredCapabilities: DEFAULT_V1_2_REQUIRED_CAPABILITIES,
      });
      expect(degraded.degraded).toBe(true);
      expect(degraded.missingCapabilities).toEqual([
        'owner_group_create',
        'structured_menu_options',
        'account_role_metadata',
      ]);
    });
  });

  describe('Hardened Domain MCP Server (I1-I5 invariants, loopback bind, Host/Origin, Bearer auth, scope filtering)', () => {
    it('hard-rejects forbidden tool names (*confirm*, *channel_handle_inbound*), non-loopback bind (0.0.0.0), and forbidden scopes at startup', () => {
      const dummySchema = z.strictObject({});

      // I1: bill_confirm_cancel rejected with ERR_FORBIDDEN_TOOL_NAME
      try {
        defineDomainTool({
          name: 'bill_confirm_cancel',
          title: 'Forbidden',
          description: 'Must never exist',
          requiredScope: 'propose',
          inputSchema: dummySchema,
          outputSchema: dummySchema,
          handler: () => ({}),
        });
        expect.unreachable('bill_confirm_cancel should throw ERR_FORBIDDEN_TOOL_NAME');
      } catch (err: unknown) {
        expect(err).toBeInstanceOf(AgentSdkError);
        expect((err as AgentSdkError).code).toBe('ERR_FORBIDDEN_TOOL_NAME');
      }

      // I1: *channel_handle_inbound* rejected with ERR_FORBIDDEN_TOOL_NAME
      for (const forbiddenName of ['channel_handle_inbound', 'billing_channel_handle_inbound']) {
        try {
          defineDomainTool({
            name: forbiddenName,
            title: 'Forbidden',
            description: 'Must never exist',
            requiredScope: 'notify',
            inputSchema: dummySchema,
            outputSchema: dummySchema,
            handler: () => ({}),
          });
          expect.unreachable(`${forbiddenName} should throw ERR_FORBIDDEN_TOOL_NAME`);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(AgentSdkError);
          expect((err as AgentSdkError).code).toBe('ERR_FORBIDDEN_TOOL_NAME');
        }
      }

      // Bypassing defineDomainTool manually STILL caught by createDomainMcpServer!
      expect(() =>
        createDomainMcpServer({
          agentId: 'billing-agent',
          listenPort: 0,
          tokens: [{ token: 'tok-1', principal: 'ops', scopes: ['read'] }],
          tools: [
            {
              name: 'bill_confirm_cancel',
              title: 'Forbidden',
              description: 'Must fail startup',
              requiredScope: 'propose',
              inputSchema: dummySchema,
              outputSchema: dummySchema,
              execute: () => Promise.resolve({}),
            },
          ],
        }),
      ).toThrow(expect.objectContaining({ code: 'ERR_FORBIDDEN_TOOL_NAME' }));

      // Non-loopback bind (0.0.0.0, ::, LAN IP) MUST fail startup with ERR_INVALID_URL
      for (const badHost of ['0.0.0.0', '::', '192.168.1.50', 'example.com']) {
        try {
          createDomainMcpServer({
            agentId: 'billing-agent',
            listenHost: badHost,
            listenPort: 0,
            tokens: [{ token: 'tok-1', principal: 'ops', scopes: ['read'] }],
            tools: [],
          });
          expect.unreachable(`listenHost=${badHost} should throw ERR_INVALID_URL`);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(AgentSdkError);
          expect((err as AgentSdkError).code).toBe('ERR_INVALID_URL');
        }
      }

      // I4: forbidden scopes ('channel', 'confirm') rejected at startup!
      expect(() =>
        createDomainMcpServer({
          agentId: 'billing-agent',
          listenPort: 0,
          tokens: [
            {
              token: 'tok-1',
              principal: 'bad-principal',
              scopes: ['read', 'confirm' as unknown as DomainMcpScope],
            },
          ],
          tools: [],
        }),
      ).toThrow(expect.objectContaining({ code: 'ERR_FORBIDDEN_SCOPE' }));

      expect(() =>
        createDomainMcpServer({
          agentId: 'billing-agent',
          listenPort: 0,
          tokens: [
            {
              token: 'tok-1',
              principal: 'bad-principal',
              scopes: ['channel' as unknown as DomainMcpScope],
            },
          ],
          tools: [],
        }),
      ).toThrow(expect.objectContaining({ code: 'ERR_FORBIDDEN_SCOPE' }));
    });

    it('enforces Host/Origin 403, Bearer 401, scope-filtered tools/list & tools/call, and auto schedule_status', async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-sdk-mcp-'));
      tempDirs.push(dir);
      const proposeTokenFile = path.join(dir, 'propose.token');
      fs.writeFileSync(proposeTokenFile, 'tok-ops-propose-secret\n', { mode: 0o600 });
      fs.chmodSync(proposeTokenFile, 0o600);

      const store = openAgentStore({ dbPath: ':memory:' });
      storesToClose.push(store);
      const scheduler = createAgentScheduler({
        agentId: 'billing-agent',
        store,
        schedules: [
          defineSchedule({
            id: 'weekly_recap',
            spec: {
              days: ['Mon'],
              hour: 9,
              minute: 0,
              tz: 'America/Argentina/Buenos_Aires',
            },
            ttlMs: 3600_000,
            render: () => null,
          }),
        ],
      });

      const statusTool = defineDomainTool({
        name: 'billing_status',
        title: 'Billing Status',
        description: 'Read-only status',
        requiredScope: 'read',
        inputSchema: z.strictObject({}),
        outputSchema: z.strictObject({ ok: z.boolean(), principal: z.string() }),
        handler: (_input, ctx) => ({ ok: true, principal: ctx.principal }),
      });

      const proposeTool = defineDomainTool({
        name: 'billing_propose',
        title: 'Propose Renewal Action',
        description: 'Creates immutable proposal without modifying external accounts',
        requiredScope: 'propose',
        inputSchema: z.strictObject({ amountMinor: z.number().int().positive() }),
        outputSchema: z.strictObject({ proposalId: z.string(), amountMinor: z.number().int() }),
        handler: (input) => ({ proposalId: 'prop-999', amountMinor: input.amountMinor }),
      });

      const READ_TOKEN = 'tok-reader-secret';
      const PROPOSE_TOKEN = 'tok-ops-propose-secret';

      const domainServer: DomainMcpServer = createDomainMcpServer({
        agentId: 'billing-agent',
        listenPort: 0,
        maxBodyBytes: 4096,
        store,
        scheduler,
        tokens: [
          { token: READ_TOKEN, principal: 'reader-client', scopes: ['read'] },
          { tokenFile: proposeTokenFile, principal: 'ops-cli', scopes: ['read', 'propose'] },
        ],
        tools: [statusTool, proposeTool],
      });

      const started = await domainServer.start();
      serversToStop.push(domainServer);

      const healthRes = await rawHttpRequest({
        port: started.port,
        method: 'GET',
        path: '/healthz',
        headers: { Host: `127.0.0.1:${started.port}` },
      });
      expect(healthRes.status).toBe(200);
      expect(JSON.parse(healthRes.text)).toMatchObject({
        ok: true,
        agentId: 'billing-agent',
        ready: true,
      });

      const originRes = await rawHttpRequest({
        port: started.port,
        method: 'POST',
        path: '/mcp',
        headers: {
          Host: `127.0.0.1:${started.port}`,
          Origin: 'https://evil.example',
          Authorization: `Bearer ${READ_TOKEN}`,
        },
        body: '{}',
      });
      expect(originRes.status).toBe(403);

      const emptyOriginRes = await rawHttpRequest({
        port: started.port,
        method: 'GET',
        path: '/healthz',
        headers: {
          Host: `127.0.0.1:${started.port}`,
          Origin: '',
        },
      });
      expect(emptyOriginRes.status).toBe(403);

      const badHostRes = await rawHttpRequest({
        port: started.port,
        method: 'GET',
        path: '/healthz',
        headers: { Host: 'attacker.local:8791' },
      });
      expect(badHostRes.status).toBe(403);

      const noAuthRes = await rawHttpRequest({
        port: started.port,
        method: 'POST',
        path: '/mcp',
        headers: { Host: `127.0.0.1:${started.port}`, 'Content-Type': 'application/json' },
        body: '{}',
      });
      expect(noAuthRes.status).toBe(401);
      expect(noAuthRes.headers['www-authenticate']).toBe('Bearer');

      const badAuthRes = await rawHttpRequest({
        port: started.port,
        method: 'POST',
        path: '/mcp',
        headers: {
          Host: `127.0.0.1:${started.port}`,
          Authorization: 'Bearer wrong-secret-token',
          'Content-Type': 'application/json',
        },
        body: '{}',
      });
      expect(badAuthRes.status).toBe(401);

      const hugeRes = await rawHttpRequest({
        port: started.port,
        method: 'POST',
        path: '/mcp',
        headers: {
          Host: `127.0.0.1:${started.port}`,
          Authorization: `Bearer ${READ_TOKEN}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ pad: 'x'.repeat(5000) }),
      });
      expect(hugeRes.status).toBe(413);

      const readClient = await connectMcpClient(started.url, READ_TOKEN);
      try {
        const list = await readClient.listTools();
        const names = list.tools.map((t) => t.name).sort();
        expect(names).toEqual(['billing_status', 'schedule_status']);

        const statusCall = await readClient.callTool({ name: 'billing_status', arguments: {} });
        expect(statusCall.isError).not.toBe(true);
        expect(statusCall.structuredContent).toEqual({ ok: true, principal: 'reader-client' });

        const schedCall = await readClient.callTool({ name: 'schedule_status', arguments: {} });
        expect(schedCall.isError).not.toBe(true);
        const parsedSched = ScheduleStatusOutputSchema.parse(schedCall.structuredContent);
        expect(parsedSched.agentId).toBe('billing-agent');
        expect(parsedSched.schedules).toHaveLength(1);
        expect(parsedSched.schedules[0]?.id).toBe('weekly_recap');

        const deniedCall = await readClient.callTool({
          name: 'billing_propose',
          arguments: { amountMinor: 5000 },
        });
        expect(deniedCall.isError).toBe(true);
        const firstDenied = (deniedCall.content as { type: string; text?: string }[])[0];
        expect(JSON.parse(firstDenied?.text ?? '{}')).toMatchObject({
          code: 'ERR_POLICY_DENIED',
        });
      } finally {
        await readClient.close();
      }

      const proposeClient = await connectMcpClient(started.url, PROPOSE_TOKEN);
      try {
        const list = await proposeClient.listTools();
        const names = list.tools.map((t) => t.name).sort();
        expect(names).toEqual(['billing_propose', 'billing_status', 'schedule_status']);

        const okPropose = await proposeClient.callTool({
          name: 'billing_propose',
          arguments: { amountMinor: 42500 },
        });
        expect(okPropose.isError).not.toBe(true);
        expect(okPropose.structuredContent).toEqual({
          proposalId: 'prop-999',
          amountMinor: 42500,
        });

        const extraFieldCall = await proposeClient.callTool({
          name: 'billing_propose',
          arguments: { amountMinor: 100, rawJid: '15550001234@s.whatsapp.net' },
        });
        expect(extraFieldCall.isError).toBe(true);
        const firstErr = (extraFieldCall.content as { type: string; text?: string }[])[0];
        expect(JSON.parse(firstErr?.text ?? '{}')).toMatchObject({
          code: 'ERR_VALIDATION',
        });
      } finally {
        await proposeClient.close();
      }
    });
  });

  describe('AgentRuntime end-to-end lifecycle', () => {
    it('starts cleanly after strict V1.2 capability gate, serves /healthz + MCP, and stops cleanly', async () => {
      const gwToken = 'runtime-gw-token';
      const fakeGw = await startFakeGatewayMcpServer(gwToken);
      serversToStop.push(fakeGw);

      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-sdk-runtime-'));
      tempDirs.push(dir);
      const dbPath = path.join(dir, 'runtime.sqlite');

      const runtime = createAgentRuntime({
        agentId: 'test-runtime-agent',
        dbPath,
        logger: createAgentLogger('test-runtime-agent', 'silent'),
        gateway: {
          endpointUrl: fakeGw.url,
          reactiveToken: gwToken,
          proactiveToken: gwToken,
        },
        capabilityGate: {
          mode: 'strict',
          requiredCapabilities: DEFAULT_V1_2_REQUIRED_CAPABILITIES,
          expectedReadAliasIds: ['alias-alerts-group'],
        },
        outbox: { shadowMode: true, pollIntervalMs: 100 },
        mcp: {
          listenPort: 0,
          tokens: [{ token: 'rt-read-tok', principal: 'ops', scopes: ['read'] }],
          tools: [],
        },
      });

      const started = await runtime.start();
      serversToStop.push(runtime);

      expect(runtime.isReady()).toBe(true);
      expect(started.capabilityGate?.degraded).toBe(false);
      expect(started.mcp).toBeDefined();

      const healthRes = await rawHttpRequest({
        port: started.mcp?.port ?? 0,
        method: 'GET',
        path: '/healthz',
        headers: { Host: `127.0.0.1:${started.mcp?.port ?? 0}` },
      });
      expect(healthRes.status).toBe(200);
      expect(JSON.parse(healthRes.text)).toMatchObject({
        ok: true,
        agentId: 'test-runtime-agent',
        ready: true,
        degraded: false,
      });

      await runtime.stop();
      expect(runtime.isReady()).toBe(false);
    });

    it('fails closed during runtime.start() before binding MCP port if capability gate rejects gateway', async () => {
      const gwToken = 'runtime-fail-token';
      const fakeGw = await startFakeGatewayMcpServer(gwToken);
      fakeGw.readAliasIds = null;
      serversToStop.push(fakeGw);

      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-sdk-runtime-fail-'));
      tempDirs.push(dir);
      const dbPath = path.join(dir, 'runtime-fail.sqlite');

      const runtime = createAgentRuntime({
        agentId: 'strict-fail-agent',
        dbPath,
        logger: createAgentLogger('strict-fail-agent', 'silent'),
        gateway: {
          endpointUrl: fakeGw.url,
          reactiveToken: gwToken,
        },
        capabilityGate: {
          mode: 'strict',
        },
        mcp: {
          listenPort: 0,
          tokens: [{ token: 'rt-read-tok', principal: 'ops', scopes: ['read'] }],
          tools: [],
        },
      });
      serversToStop.push(runtime);

      await expect(runtime.start()).rejects.toMatchObject({
        code: 'ERR_CAPABILITY_GATE_FAILED',
      });
      expect(runtime.isReady()).toBe(false);
      expect(runtime.mcpServer?.server.listening).toBe(false);
    });

    it('rejects 0.0.0.0 bind by default and allows it only with explicit allowContainerBind opt-in', () => {
      expect(() => assertLoopbackBindHost('0.0.0.0')).toThrow(AgentSdkError);
      expect(assertLoopbackBindHost('0.0.0.0', { allowContainerBind: true })).toBe('0.0.0.0');
      expect(assertLoopbackBindHost('::', { allowContainerBind: true })).toBe('::');
      expect(() => assertLoopbackBindHost('192.168.1.50', { allowContainerBind: true })).toThrow(
        AgentSdkError,
      );
    });
  });
});
