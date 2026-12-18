import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Writable } from 'node:stream';
import pino from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import {
  assertLoopbackBindHost,
  assertLoopbackUrl,
  createControlCenterServer,
  escapeHtml,
  renderControlCenterHtml,
  renderQrSvg,
  type ControlCenterServerHandle,
} from '../src/index.js';

function rawHttpRequest(options: {
  readonly port: number;
  readonly method: string;
  readonly path: string;
  readonly headers?: Record<string, string>;
  readonly body?: string;
}): Promise<{ readonly statusCode: number; readonly body: string; readonly headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: options.port,
        method: options.method,
        path: options.path,
        headers: options.body === undefined
          ? options.headers
          : { ...options.headers, 'content-length': Buffer.byteLength(options.body) },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
            headers: res.headers,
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

describe('Control Center Loopback BFF Security', () => {
  const serversToClose: ControlCenterServerHandle[] = [];
  const rawServersToClose: http.Server[] = [];

  afterEach(async () => {
    while (serversToClose.length > 0) {
      const srv = serversToClose.pop();
      if (srv) await srv.stop().catch(() => undefined);
    }
    while (rawServersToClose.length > 0) {
      const srv = rawServersToClose.pop();
      if (srv) {
        await new Promise<void>((resolve) => {
          srv.close(() => {
            resolve();
          });
        });
      }
    }
  });

  it('refuses non-loopback bind hosts fail-closed', () => {
    for (const badHost of ['0.0.0.0', '::', '192.168.1.10', '10.0.0.5', 'example.com']) {
      expect(() => assertLoopbackBindHost(badHost)).toThrow(/loopback/i);
      expect(() => createControlCenterServer({ host: badHost, port: 0 })).toThrow(/loopback/i);
    }

    expect(assertLoopbackBindHost('127.0.0.1')).toBe('127.0.0.1');
    expect(assertLoopbackBindHost('localhost')).toBe('localhost');
    expect(assertLoopbackBindHost('::1')).toBe('::1');
  });

  it('refuses non-loopback bridge or Domain MCP URLs', () => {
    expect(() => assertLoopbackUrl('http://0.0.0.0:8790', 'Bridge')).toThrow(/loopback/i);
    expect(() => assertLoopbackUrl('https://evil.example/mcp', 'MCP')).toThrow(/http:\/\//i);
    expect(() => assertLoopbackUrl('http://192.168.0.2:8790', 'Bridge')).toThrow(/loopback/i);
    expect(() => assertLoopbackUrl('http://user:pass@127.0.0.1:8790', 'Bridge')).toThrow(
      /credentials/i,
    );
    expect(assertLoopbackUrl('http://127.0.0.1:8790', 'Bridge').hostname).toBe('127.0.0.1');
  });

  it('rejects non-loopback Host headers with HTTP 403', async () => {
    const cc = createControlCenterServer({ host: '127.0.0.1', port: 0 });
    serversToClose.push(cc);
    const { port } = await cc.start();

    const evilHostRes = await rawHttpRequest({
      port,
      method: 'GET',
      path: '/api/session',
      headers: { Host: `evil.example:${port}` },
    });
    expect(evilHostRes.statusCode).toBe(403);
    expect(JSON.parse(evilHostRes.body)).toMatchObject({ code: 'ERR_FORBIDDEN_HOST' });

    const wildcardHostRes = await rawHttpRequest({
      port,
      method: 'GET',
      path: '/api/session',
      headers: { Host: `0.0.0.0:${port}` },
    });
    expect(wildcardHostRes.statusCode).toBe(403);
  });

  it('rejects foreign Origin headers with HTTP 403 and allows same-origin loopback', async () => {
    const cc = createControlCenterServer({ host: '127.0.0.1', port: 0 });
    serversToClose.push(cc);
    const { port } = await cc.start();

    const foreignOriginRes = await rawHttpRequest({
      port,
      method: 'GET',
      path: '/api/session',
      headers: {
        Host: `127.0.0.1:${port}`,
        Origin: 'https://attacker.example',
      },
    });
    expect(foreignOriginRes.statusCode).toBe(403);
    expect(JSON.parse(foreignOriginRes.body)).toMatchObject({ code: 'ERR_FORBIDDEN_ORIGIN' });

    const wrongPortOriginRes = await rawHttpRequest({
      port,
      method: 'POST',
      path: '/api/bridge/revoke',
      headers: {
        Host: `127.0.0.1:${port}`,
        Origin: 'http://127.0.0.1:9999',
        'x-csrf-token': cc.csrfToken,
        'content-type': 'application/json',
      },
      body: '{}',
    });
    expect(wrongPortOriginRes.statusCode).toBe(403);

    const sameOriginRes = await rawHttpRequest({
      port,
      method: 'GET',
      path: '/api/session',
      headers: {
        Host: `127.0.0.1:${port}`,
        Origin: `http://127.0.0.1:${port}`,
      },
    });
    expect(sameOriginRes.statusCode).toBe(200);
  });

  it('rejects missing or invalid CSRF token on every mutating method with HTTP 403', async () => {
    const cc = createControlCenterServer({ host: '127.0.0.1', port: 0 });
    serversToClose.push(cc);
    const { port } = await cc.start();

    const mutations: readonly { method: string; path: string }[] = [
      { method: 'POST', path: '/api/bridge/revoke' },
      { method: 'PUT', path: '/api/policies/acc_1' },
      { method: 'PATCH', path: '/api/accounts/acc_1' },
      { method: 'DELETE', path: '/api/aliases/alias_1' },
    ];

    for (const mut of mutations) {
      const missingRes = await rawHttpRequest({
        port,
        method: mut.method,
        path: mut.path,
        headers: { Host: `127.0.0.1:${port}`, 'content-type': 'application/json' },
        body: '{}',
      });
      expect(missingRes.statusCode).toBe(403);
      expect(JSON.parse(missingRes.body)).toMatchObject({ code: 'ERR_CSRF_INVALID' });

      const wrongRes = await rawHttpRequest({
        port,
        method: mut.method,
        path: mut.path,
        headers: {
          Host: `127.0.0.1:${port}`,
          'x-csrf-token': 'forged_csrf_value',
          'content-type': 'application/json',
        },
        body: '{}',
      });
      expect(wrongRes.statusCode).toBe(403);
      expect(JSON.parse(wrongRes.body)).toMatchObject({ code: 'ERR_CSRF_INVALID' });
    }
  });

  it('keeps obs_* strictly in server memory, never echoes it, and forwards step-up without caching', async () => {
    const receivedStepUps: unknown[] = [];
    const bridgeSecret = 'obs_super_secret_in_memory_only_12345';

    const mockBridge = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const body = chunks.length > 0 ? (JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>) : {};
        if (req.method === 'POST' && req.url === '/owner-bridge/pair') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              sessionSecret: bridgeSecret,
              expiresAt: '2026-12-10T10:00:00Z',
              ttlSeconds: 3600,
            }),
          );
          return;
        }
        if (req.headers['x-owner-bridge-secret'] !== bridgeSecret) {
          res.writeHead(401, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'unauthorized' }));
          return;
        }
        if (req.method === 'GET' && req.url === '/owner/health') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ status: 'ok', version: '1.2.0' }));
          return;
        }
        if (req.method === 'POST' && req.url === '/owner/stepup/challenge') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ challengeId: 'chal_1', factorType: 'totp' }));
          return;
        }
        if (req.method === 'POST' && req.url === '/owner/outbox/out_1/approve') {
          receivedStepUps.push(body.stepUp);
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ id: 'out_1', status: 'approved' }));
          return;
        }
        res.writeHead(404);
        res.end('{}');
      });
    });
    rawServersToClose.push(mockBridge);
    await new Promise<void>((resolve) => {
      mockBridge.listen(0, '127.0.0.1', resolve);
    });
    const bridgePort = (mockBridge.address() as AddressInfo).port;

    const logChunks: string[] = [];
    const logStream = new Writable({
      write(chunk: Buffer | string, _enc, cb) {
        logChunks.push(chunk.toString());
        cb();
      },
    });
    const logger = pino({ level: 'debug' }, logStream);

    const cc = createControlCenterServer({
      host: '127.0.0.1',
      port: 0,
      bridgeUrl: `http://127.0.0.1:${bridgePort}`,
      logger,
    });
    serversToClose.push(cc);
    const { port } = await cc.start();

    // Pair
    const pairRes = await rawHttpRequest({
      port,
      method: 'POST',
      path: '/api/bridge/pair',
      headers: {
        Host: `127.0.0.1:${port}`,
        'x-csrf-token': cc.csrfToken,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ pairingSecret: 'obp_temp_pairing_token_999' }),
    });
    expect(pairRes.statusCode).toBe(200);
    expect(pairRes.body).not.toContain(bridgeSecret);
    expect(pairRes.body).not.toContain('obs_');
    expect(JSON.parse(pairRes.body)).toMatchObject({ paired: true });

    // Session, Health, HTML, and serialized client must never echo obs_*
    const sessionRes = await rawHttpRequest({
      port,
      method: 'GET',
      path: '/api/session',
      headers: { Host: `127.0.0.1:${port}` },
    });
    const healthRes = await rawHttpRequest({
      port,
      method: 'GET',
      path: '/api/health',
      headers: { Host: `127.0.0.1:${port}` },
    });
    const htmlRes = await rawHttpRequest({
      port,
      method: 'GET',
      path: '/',
      headers: { Host: `127.0.0.1:${port}` },
    });

    expect(sessionRes.body).not.toContain(bridgeSecret);
    expect(healthRes.body).not.toContain(bridgeSecret);
    expect(htmlRes.body).not.toContain(bridgeSecret);
    expect(JSON.stringify(cc.bridgeClient)).not.toContain(bridgeSecret);

    // Step-up forwarded once and never cached for a subsequent approve
    const approve1 = await rawHttpRequest({
      port,
      method: 'POST',
      path: '/api/outbox/out_1/approve',
      headers: {
        Host: `127.0.0.1:${port}`,
        'x-csrf-token': cc.csrfToken,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ stepUp: { code: '123456' } }),
    });
    expect(approve1.statusCode).toBe(200);
    expect(receivedStepUps).toEqual([{ challengeId: 'chal_1', code: '123456' }]);

    const approve2Missing = await rawHttpRequest({
      port,
      method: 'POST',
      path: '/api/outbox/out_1/approve',
      headers: {
        Host: `127.0.0.1:${port}`,
        'x-csrf-token': cc.csrfToken,
        'content-type': 'application/json',
      },
      body: JSON.stringify({}),
    });
    expect(approve2Missing.statusCode).toBe(400);
    expect(receivedStepUps).toHaveLength(1);

    const allLogs = logChunks.join('\n');
    expect(allLogs).not.toContain(bridgeSecret);
    expect(allLogs).not.toContain('obp_temp_pairing_token_999');
    expect(allLogs).not.toContain('123456');
  });

  it('serves zero-CDN HTML UI without localStorage secret persistence and renders offline QR SVG', () => {
    const html = renderControlCenterHtml({
      csrfToken: 'csrf_test_token',
      bridgeUrl: 'http://127.0.0.1:8790',
    });

    // Zero external CDN links/scripts
    expect(html).not.toMatch(/https?:\/\/(?!127\.0\.0\.1|localhost)/i);
    expect(html).not.toContain('localStorage');
    expect(html).not.toContain('sessionStorage');
    expect(html).not.toContain('document.cookie');
    expect(html).toContain('csrf_test_token');

    expect(escapeHtml('<script>alert("xss")</script>')).toBe(
      '&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;',
    );

    const qrPayload = '2@syntheticPayloadAlpha1234567890,betaKey0987654321,gammaToken112233,deltaSig445566';
    const svg = renderQrSvg(qrPayload);
    expect(svg.startsWith('<svg ')).toBe(true);
    expect(svg.endsWith('</svg>')).toBe(true);
    expect(svg).toContain('aria-label="WhatsApp linking QR code"');
    expect(svg).toContain('<path d="M');
  });
});
