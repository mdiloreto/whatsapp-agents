import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  AgentSdkError,
  callDomainMcpTool,
  collapseSingleLine,
  formatScheduleStatusText,
  resolveMcpCliToken,
  validateLoopbackMcpUrl,
} from '../src/index.js';

const SimpleOutputSchema = z.strictObject({
  ok: z.boolean(),
  value: z.number().int(),
});

describe('packages/sdk — domain-mcp-cli helpers', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  describe('validateLoopbackMcpUrl', () => {
    it('accepts valid 127.0.0.1 and localhost http URLs', () => {
      expect(validateLoopbackMcpUrl('  http://127.0.0.1:8792/mcp  ', 'AGENT_MCP_URL')).toBe(
        'http://127.0.0.1:8792/mcp',
      );
      expect(validateLoopbackMcpUrl('http://localhost:8791/mcp', 'BILLING_MCP_URL')).toBe(
        'http://localhost:8791/mcp',
      );
    });

    it('rejects non-loopback hosts, https, embedded credentials, and malformed URLs with ERR_INVALID_URL', () => {
      expect(() => validateLoopbackMcpUrl('http://10.0.0.5:8792/mcp', 'TEST_URL')).toThrow(
        expect.objectContaining({ code: 'ERR_INVALID_URL' }),
      );
      expect(() => validateLoopbackMcpUrl('https://127.0.0.1:8792/mcp', 'TEST_URL')).toThrow(
        /must use http:\/\/ on loopback/,
      );
      expect(() =>
        validateLoopbackMcpUrl('http://user:pass@127.0.0.1:8792/mcp', 'TEST_URL'),
      ).toThrow(/embedded credentials/);
      expect(() => validateLoopbackMcpUrl('not a url', 'TEST_URL')).toThrow(/Invalid TEST_URL/);
      try {
        validateLoopbackMcpUrl('http://0.0.0.0:8792/mcp', 'TEST_URL');
        expect.unreachable('should reject 0.0.0.0');
      } catch (err: unknown) {
        expect(err).toBeInstanceOf(AgentSdkError);
        expect((err as AgentSdkError).code).toBe('ERR_INVALID_URL');
      }
    });
  });

  describe('resolveMcpCliToken', () => {
    it('reads a 0400 token file and rejects overly permissive token files', () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-sdk-cli-token-'));
      tempDirs.push(dir);
      const secureFile = path.join(dir, 'secure.token');
      fs.writeFileSync(secureFile, 'secret-token-value\n', { mode: 0o400 });

      expect(
        resolveMcpCliToken(
          { MY_TOKEN_FILE: secureFile },
          { tokenFileEnvVar: 'MY_TOKEN_FILE', tokenEnvVar: 'MY_TOKEN' },
        ),
      ).toBe('secret-token-value');

      const looseFile = path.join(dir, 'loose.token');
      fs.writeFileSync(looseFile, 'secret-token-value\n', { mode: 0o644 });
      fs.chmodSync(looseFile, 0o644);

      expect(() =>
        resolveMcpCliToken(
          { MY_TOKEN_FILE: looseFile },
          { tokenFileEnvVar: 'MY_TOKEN_FILE', tokenEnvVar: 'MY_TOKEN' },
        ),
      ).toThrow(expect.objectContaining({ code: 'ERR_SECRET_PERMISSIONS' }));

      expect(
        resolveMcpCliToken(
          { MY_TOKEN_FILE: looseFile, ALLOW_INSECURE: 'true' },
          {
            tokenFileEnvVar: 'MY_TOKEN_FILE',
            tokenEnvVar: 'MY_TOKEN',
            allowInsecureEnvVar: 'ALLOW_INSECURE',
          },
        ),
      ).toBe('secret-token-value');
    });

    it('falls back to inline token env var and throws ERR_UNAUTHORIZED when both are missing', () => {
      expect(
        resolveMcpCliToken(
          { MY_TOKEN: '  inline-tok  ' },
          { tokenFileEnvVar: 'MY_TOKEN_FILE', tokenEnvVar: 'MY_TOKEN' },
        ),
      ).toBe('inline-tok');

      expect(() =>
        resolveMcpCliToken({}, { tokenFileEnvVar: 'MY_TOKEN_FILE', tokenEnvVar: 'MY_TOKEN' }),
      ).toThrow(expect.objectContaining({ code: 'ERR_UNAUTHORIZED' }));
    });
  });

  describe('callDomainMcpTool', () => {
    it('parses JSON structuredContent responses and validates schema', async () => {
      const fakeFetch: typeof fetch = (_input, init) => {
        expect(init?.method).toBe('POST');
        expect(init?.redirect).toBe('error');
        return Promise.resolve(
          new Response(
            JSON.stringify({
              jsonrpc: '2.0',
              id: 1,
              result: {
                structuredContent: { ok: true, value: 42 },
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
        );
      };

      const res = await callDomainMcpTool({
        url: 'http://127.0.0.1:8792/mcp',
        token: 'tok',
        toolName: 'test_tool',
        args: {},
        outputSchema: SimpleOutputSchema,
        fetchFn: fakeFetch,
      });
      expect(res).toEqual({ ok: true, value: 42 });
    });

    it('parses SSE responses with text JSON fallback', async () => {
      const sseBody = [
        ': keepalive',
        '',
        'event: message',
        `data: ${JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          result: {
            content: [{ type: 'text', text: JSON.stringify({ ok: false, value: 7 }) }],
          },
        })}`,
        '',
      ].join('\n');

      const fakeFetch: typeof fetch = () =>
        Promise.resolve(
          new Response(sseBody, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
        );

      const res = await callDomainMcpTool({
        url: 'http://127.0.0.1:8792/mcp',
        token: 'tok',
        toolName: 'test_tool',
        args: {},
        outputSchema: SimpleOutputSchema,
        fetchFn: fakeFetch,
      });
      expect(res).toEqual({ ok: false, value: 7 });
    });

    it('maps HTTP 401, HTTP 403 error envelope, tool isError envelope, schema mismatch, and network errors', async () => {
      const fetch401: typeof fetch = () => Promise.resolve(new Response('unauthorized', { status: 401 }));
      await expect(
        callDomainMcpTool({
          url: 'http://127.0.0.1:8792/mcp',
          token: 'bad',
          toolName: 'test_tool',
          args: {},
          outputSchema: SimpleOutputSchema,
          fetchFn: fetch401,
        }),
      ).rejects.toMatchObject({ code: 'ERR_UNAUTHORIZED', httpStatus: 401 });

      const fetch403: typeof fetch = () =>
        Promise.resolve(
          new Response(
            JSON.stringify({ code: 'ERR_POLICY_DENIED', message: 'Insufficient scope', retryable: false }),
            { status: 403, headers: { 'content-type': 'application/json' } },
          ),
        );
      await expect(
        callDomainMcpTool({
          url: 'http://127.0.0.1:8792/mcp',
          token: 'read-only',
          toolName: 'billing_propose',
          args: {},
          outputSchema: SimpleOutputSchema,
          fetchFn: fetch403,
        }),
      ).rejects.toMatchObject({ code: 'ERR_POLICY_DENIED', httpStatus: 403 });

      const fetchToolErr: typeof fetch = () =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              jsonrpc: '2.0',
              id: 1,
              result: {
                isError: true,
                content: [
                  {
                    type: 'text',
                    text: JSON.stringify({
                      code: 'ERR_VALIDATION',
                      message: 'Invalid argument',
                      retryable: false,
                    }),
                  },
                ],
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
        );
      await expect(
        callDomainMcpTool({
          url: 'http://127.0.0.1:8792/mcp',
          token: 'tok',
          toolName: 'test_tool',
          args: {},
          outputSchema: SimpleOutputSchema,
          fetchFn: fetchToolErr,
        }),
      ).rejects.toMatchObject({ code: 'ERR_VALIDATION', message: 'Invalid argument' });

      const fetchBadSchema: typeof fetch = () =>
        Promise.resolve(
          new Response(
            JSON.stringify({ jsonrpc: '2.0', id: 1, result: { structuredContent: { wrong: 1 } } }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
        );
      await expect(
        callDomainMcpTool({
          url: 'http://127.0.0.1:8792/mcp',
          token: 'tok',
          toolName: 'test_tool',
          args: {},
          outputSchema: SimpleOutputSchema,
          fetchFn: fetchBadSchema,
        }),
      ).rejects.toMatchObject({ code: 'ERR_GATEWAY_PROTOCOL' });

      const fetchDown: typeof fetch = () => Promise.reject(new Error('ECONNREFUSED'));
      await expect(
        callDomainMcpTool({
          url: 'http://127.0.0.1:8792/mcp',
          token: 'tok',
          toolName: 'test_tool',
          args: {},
          outputSchema: SimpleOutputSchema,
          fetchFn: fetchDown,
        }),
      ).rejects.toMatchObject({ code: 'ERR_TRANSPORT_DISCONNECTED' });
    });
  });

  describe('collapseSingleLine & formatScheduleStatusText', () => {
    it('strips bidi/control characters and collapses whitespace', () => {
      expect(collapseSingleLine('  Hello\u202E\n\tWorld  ')).toBe('Hello World');
    });

    it('formats schedule_status payloads cleanly', () => {
      const rendered = formatScheduleStatusText({
        agentId: 'reminder-agent',
        checkedAt: '2026-12-07T18:00:00.000Z',
        schedules: [
          {
            id: 'weekly_agenda',
            tz: 'America/Argentina/Buenos_Aires',
            nextSlotIso: '2026-12-14T08:00@America/Argentina/Buenos_Aires',
            nextSlotAt: '2026-12-14T11:00:00.000Z',
            lastRun: null,
            expiredRunCount: 0,
            queuedRunCount: 2,
            skippedRunCount: 0,
            errorRunCount: 0,
          },
        ],
        recentConditionMonitors: [],
        alerts: {
          blockedMandateCount: 0,
          cursorExpired: false,
          pendingOutboxCount: 0,
        },
      });
      expect(rendered).toContain('Agent: reminder-agent');
      expect(rendered).toContain('weekly_agenda');
      expect(rendered).toContain('blockedMandates=0');
    });
  });
});
