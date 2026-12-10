import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  McpSyncError,
  applyConfigSyncPlan,
  assertNoLiteralSecretsInRenderedText,
  createHermesProfile,
  createNegotiatorProfile,
  createOpsProfile,
  createWaReaderProfile,
  planConfigSync,
  renderClaudeCodeConfig,
  renderClaudeDesktopConfig,
  renderCodexConfig,
  renderCursorConfig,
  renderGeminiConfig,
  renderHermesConfig,
  renderOpenCodeConfig,
  validateProfileInvariants,
  type McpProfile,
  type McpServerSpec,
} from '../src/profiles.js';
import { CLIENT_NAMES } from '../src/client-paths.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-sync-profiles-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

const BILLCUTTER_PROPOSE_SERVER: McpServerSpec = {
  id: 'billcutter-agent',
  tomlKey: 'billcutter_agent',
  kind: 'domain-agent',
  url: 'http://127.0.0.1:8795/mcp',
  scopes: ['read', 'propose'],
  transport: 'http',
  tokenEnvVar: 'BILLCUTTER_MCP_TOKEN',
  timeoutSeconds: 60,
};

const BILLCUTTER_READ_SERVER: McpServerSpec = {
  id: 'billcutter-agent',
  tomlKey: 'billcutter_agent',
  kind: 'domain-agent',
  url: 'http://127.0.0.1:8795/mcp',
  scopes: ['read'],
  transport: 'http',
  tokenEnvVar: 'BILLCUTTER_MCP_READ_TOKEN',
  timeoutSeconds: 60,
};

const ALERT_NOTIFY_SERVER: McpServerSpec = {
  id: 'alert-notifier-agent',
  tomlKey: 'alert_notifier_agent',
  kind: 'domain-agent',
  url: 'http://127.0.0.1:8796/mcp',
  scopes: ['read', 'notify'],
  transport: 'http',
  tokenEnvVar: 'ALERT_NOTIFIER_MCP_TOKEN',
  timeoutSeconds: 60,
};

function firstServer(profile: McpProfile): McpServerSpec {
  const server = profile.servers[0];
  if (!server) {
    throw new Error('Expected at least one server in profile');
  }
  return server;
}

describe('generic profile builders and Security Invariant I7 enforcement', () => {
  it('builds wa-reader with ONLY wa-mcp-gateway read and sandbox reminder', () => {
    const profile = createWaReaderProfile();
    expect(profile.name).toBe('wa-reader');
    expect(profile.servers).toHaveLength(1);
    expect(profile.servers[0]?.id).toBe('whatsapp-gateway');
    expect(profile.servers[0]?.url).toBe('http://127.0.0.1:8788/mcp');
    expect(profile.servers[0]?.scopes).toEqual(['read']);
    expect(profile.sandboxReminder).toContain('I7/I8');
  });

  it('builds ops with caller-supplied domain agents ONLY (zero wa-mcp-gateway)', () => {
    const profile = createOpsProfile([BILLCUTTER_PROPOSE_SERVER, ALERT_NOTIFY_SERVER]);
    expect(profile.name).toBe('ops');
    expect(profile.servers.map((s) => s.id)).toEqual([
      'billcutter-agent',
      'alert-notifier-agent',
    ]);
    expect(profile.servers.some((s) => s.kind === 'wa-gateway')).toBe(false);
  });

  it('builds hermes with explicit aliasScope and strictly read-only domain servers', () => {
    const profile = createHermesProfile({
      aliasScope: ['alias_savings_group'],
      domainServers: [BILLCUTTER_READ_SERVER],
    });
    expect(profile.name).toBe('hermes');
    expect(profile.servers.map((s) => s.id)).toEqual(['whatsapp-gateway', 'billcutter-agent']);
    expect(profile.servers[0]?.aliasScope).toEqual(['alias_savings_group']);
    expect(profile.servers[1]?.scopes).toEqual(['read']);
  });

  it('builds negotiator with explicit aliasScope, bounded mandate scopes, and strictly read-only domain servers', () => {
    const profile = createNegotiatorProfile({
      aliasScope: ['alias_isp_support'],
      domainServers: [BILLCUTTER_READ_SERVER],
    });
    expect(profile.name).toBe('negotiator');
    expect(profile.servers.map((s) => s.id)).toEqual(['whatsapp-gateway', 'billcutter-agent']);
    expect(profile.servers[0]?.aliasScope).toEqual(['alias_isp_support']);
    expect(profile.servers[0]?.scopes).toEqual(['read', 'mandates:read', 'send:text', 'send:menu']);
    expect(profile.servers[1]?.scopes).toEqual(['read']);
    expect(profile.sandboxReminder).toContain('I7');
  });

  it('adversarially rejects mixing wa-gateway read with billcutter-agent propose or notify (ERR_INVARIANT_I7)', () => {
    const waHermesServer: McpServerSpec = {
      id: 'whatsapp-gateway',
      tomlKey: 'whatsapp_gateway',
      kind: 'wa-gateway',
      url: 'http://127.0.0.1:8788/mcp',
      scopes: ['read'],
      transport: 'http',
      tokenEnvVar: 'WA_MCP_HERMES_TOKEN',
      aliasScope: ['alias_savings_group'],
    };

    const expectI7 = (fn: () => void): void => {
      try {
        fn();
        expect.unreachable('Expected ERR_INVARIANT_I7');
      } catch (error: unknown) {
        expect(error).toBeInstanceOf(McpSyncError);
        expect((error as McpSyncError).code).toBe('ERR_INVARIANT_I7');
      }
    };

    // Mixing wa-gateway read with propose domain server
    expectI7(() => {
      validateProfileInvariants({
        name: 'hermes',
        description: 'Tampered hermes mixing WA read and billcutter propose',
        transportMode: 'loopback',
        servers: [waHermesServer, BILLCUTTER_PROPOSE_SERVER],
      });
    });

    // Mixing wa-gateway read with notify domain server
    expectI7(() => {
      validateProfileInvariants({
        name: 'hermes',
        description: 'Tampered hermes mixing WA read and notify',
        transportMode: 'loopback',
        servers: [waHermesServer, ALERT_NOTIFY_SERVER],
      });
    });

    // Mixing via createHermesProfile helper
    expectI7(() => {
      createHermesProfile({
        aliasScope: ['alias_savings_group'],
        domainServers: [BILLCUTTER_PROPOSE_SERVER],
      });
    });

    // Empty aliasScope on hermes fails closed
    expectI7(() => {
      createHermesProfile({
        aliasScope: [],
        domainServers: [BILLCUTTER_READ_SERVER],
      });
    });

    // negotiator fails closed on empty aliasScope, missing mandate scopes, or write-adjacent domain servers
    expectI7(() => {
      createNegotiatorProfile({
        aliasScope: [],
      });
    });
    expectI7(() => {
      createNegotiatorProfile({
        aliasScope: ['alias_isp_support'],
        waScopes: ['read'],
      });
    });
    expectI7(() => {
      createNegotiatorProfile({
        aliasScope: ['alias_isp_support'],
        domainServers: [BILLCUTTER_PROPOSE_SERVER],
      });
    });

    // ops profile with wa-gateway fails closed
    expectI7(() => {
      createOpsProfile([BILLCUTTER_PROPOSE_SERVER, firstServer(createWaReaderProfile())]);
    });

    // wa-reader profile with any domain server fails closed
    expectI7(() => {
      createWaReaderProfile({ extraServers: [BILLCUTTER_READ_SERVER] });
    });

    // Forbidden scopes: confirm and channel
    for (const forbidden of ['confirm', 'channel']) {
      expectI7(() => {
        createOpsProfile([
          {
            ...BILLCUTTER_PROPOSE_SERVER,
            scopes: ['read', forbidden],
          },
        ]);
      });
    }
  });

  it('rejects non-loopback URLs unless explicitly allowlisted in container transportMode', () => {
    const base = createWaReaderProfile();
    const baseServer = firstServer(base);
    const badUrls = [
      'http://0.0.0.0:8788/mcp',
      'http://192.168.1.44:8788/mcp',
      'https://evil.example.com/mcp',
      'http://127.0.0.2:8788/mcp',
      'http://wa-mcp-gateway:8788/mcp',
      'file:///etc/passwd',
    ];

    for (const url of badUrls) {
      expect(() => {
        validateProfileInvariants({
          ...base,
          servers: [{ ...baseServer, url }],
        });
      }).toThrow(McpSyncError);
    }

    // Explicit container bridge allowlist succeeds
    const containerHermes = createHermesProfile({
      aliasScope: ['alias_savings_group'],
      transportMode: 'container',
      allowedContainerHosts: ['wa-mcp-gateway', 'billcutter-agent'],
      waGatewayHost: 'wa-mcp-gateway',
      domainServers: [
        {
          ...BILLCUTTER_READ_SERVER,
          url: 'http://billcutter-agent:8795/mcp',
        },
      ],
    });
    expect(() => {
      validateProfileInvariants(containerHermes);
    }).not.toThrow();

    // Unlisted container host fails closed
    expect(() =>
      createHermesProfile({
        aliasScope: ['alias_savings_group'],
        transportMode: 'container',
        allowedContainerHosts: ['billcutter-agent'],
        waGatewayHost: 'wa-mcp-gateway',
      }),
    ).toThrow(McpSyncError);

    // Wildcard in allowedContainerHosts fails closed
    expect(() =>
      createHermesProfile({
        aliasScope: ['alias_savings_group'],
        transportMode: 'container',
        allowedContainerHosts: ['*'],
      }),
    ).toThrow(McpSyncError);
  });

  it('rejects literal secrets in tokenEnvVar, URLs, extraHeaders, stdio tokenFile, and rendered text', () => {
    const base = createWaReaderProfile();
    const baseServer = firstServer(base);

    for (const badEnvVar of [
      'wa_tok_live_secret_123456',
      'Bearer secret',
      '${WA_MCP_TOKEN}',
      'lowercase_var',
      'eyJhbGciOiJIUzI1NiJ9.payload.sig',
    ]) {
      expect(() => {
        validateProfileInvariants({
          ...base,
          servers: [{ ...baseServer, tokenEnvVar: badEnvVar }],
        });
      }).toThrow(McpSyncError);
    }

    expect(() => {
      validateProfileInvariants({
        ...base,
        servers: [{ ...baseServer, url: 'http://user:secret@127.0.0.1:8788/mcp' }],
      });
    }).toThrow(McpSyncError);

    expect(() => {
      validateProfileInvariants({
        ...base,
        servers: [
          {
            ...baseServer,
            extraHeaders: { Authorization: 'Bearer sk-real-secret-token' },
          },
        ],
      });
    }).toThrow(McpSyncError);

    expect(() => {
      validateProfileInvariants({
        ...base,
        servers: [
          {
            ...baseServer,
            transport: 'stdio',
            stdioCommand: 'node',
            stdioArgs: ['/opt/wa-mcp-gateway/apps/mcp-server/dist/stdio-bridge.js'],
            tokenFile: 'raw-token-not-a-path',
          },
        ],
      });
    }).toThrow(McpSyncError);

    // Direct rendered-text check
    expect(() => {
      assertNoLiteralSecretsInRenderedText('Authorization: "Bearer sk_live_abc123"');
    }).toThrow(McpSyncError);
    expect(() => {
      assertNoLiteralSecretsInRenderedText('Authorization: "Bearer ${WA_MCP_TOKEN}"');
    }).not.toThrow();
    expect(() => {
      assertNoLiteralSecretsInRenderedText('Authorization: "Bearer {env:WA_MCP_TOKEN}"');
    }).not.toThrow();
  });
});

describe('renderers, non-destructive merges, and timestamped backups for all 7 clients', () => {
  it('renders HTTP and stdio formats for Claude Desktop, Claude Code, Cursor, Gemini, OpenCode, Codex, and Hermes', () => {
    const waReaderHttp = createWaReaderProfile();
    const waReaderStdio = createWaReaderProfile({
      useStdioBridge: true,
      tokenFile: '/home/wa-agent/.config/wa-mcp/token',
    });
    const ops = createOpsProfile([BILLCUTTER_PROPOSE_SERVER, ALERT_NOTIFY_SERVER]);

    // Claude Desktop & Claude Code & Cursor HTTP
    const expectedClaudeHttp = {
      mcpServers: {
        'whatsapp-gateway': {
          type: 'http',
          url: 'http://127.0.0.1:8788/mcp',
          headers: {
            Authorization: 'Bearer ${WA_MCP_TOKEN}',
          },
        },
      },
    };
    expect(JSON.parse(renderClaudeDesktopConfig(waReaderHttp))).toEqual(expectedClaudeHttp);
    expect(JSON.parse(renderClaudeCodeConfig(waReaderHttp))).toEqual(expectedClaudeHttp);
    expect(JSON.parse(renderCursorConfig(waReaderHttp))).toEqual(expectedClaudeHttp);

    // Claude Desktop stdio
    expect(JSON.parse(renderClaudeDesktopConfig(waReaderStdio))).toEqual({
      mcpServers: {
        'whatsapp-gateway': {
          type: 'stdio',
          command: 'node',
          args: ['/opt/wa-mcp-gateway/apps/mcp-server/dist/stdio-bridge.js'],
          env: {
            WA_MCP_URL: 'http://127.0.0.1:8788/mcp',
            WA_MCP_TOKEN_FILE: '/home/wa-agent/.config/wa-mcp/token',
          },
        },
      },
    });

    // Gemini HTTP + stdio
    expect(JSON.parse(renderGeminiConfig(ops))).toEqual({
      mcpServers: {
        'billcutter-agent': {
          type: 'http',
          url: 'http://127.0.0.1:8795/mcp',
          headers: {
            Authorization: 'Bearer ${BILLCUTTER_MCP_TOKEN}',
          },
        },
        'alert-notifier-agent': {
          type: 'http',
          url: 'http://127.0.0.1:8796/mcp',
          headers: {
            Authorization: 'Bearer ${ALERT_NOTIFIER_MCP_TOKEN}',
          },
        },
      },
    });
    expect(JSON.parse(renderGeminiConfig(waReaderStdio))).toEqual({
      mcpServers: {
        'whatsapp-gateway': {
          command: 'node',
          args: ['/opt/wa-mcp-gateway/apps/mcp-server/dist/stdio-bridge.js'],
          env: {
            WA_MCP_URL: 'http://127.0.0.1:8788/mcp',
            WA_MCP_TOKEN_FILE: '/home/wa-agent/.config/wa-mcp/token',
          },
        },
      },
    });

    // OpenCode remote & local
    const opencodeJson = JSON.parse(renderOpenCodeConfig(ops)) as {
      $schema: string;
      mcp: Record<string, unknown>;
    };
    expect(opencodeJson.$schema).toBe('https://opencode.ai/config.json');
    expect(opencodeJson.mcp['billcutter-agent']).toEqual({
      type: 'remote',
      url: 'http://127.0.0.1:8795/mcp',
      headers: {
        Authorization: 'Bearer {env:BILLCUTTER_MCP_TOKEN}',
      },
      enabled: true,
    });
    const opencodeStdio = JSON.parse(renderOpenCodeConfig(waReaderStdio)) as {
      mcp: Record<string, unknown>;
    };
    expect(opencodeStdio.mcp['whatsapp-gateway']).toEqual({
      type: 'local',
      command: ['node', '/opt/wa-mcp-gateway/apps/mcp-server/dist/stdio-bridge.js'],
      environment: {
        WA_MCP_URL: 'http://127.0.0.1:8788/mcp',
        WA_MCP_TOKEN_FILE: '/home/wa-agent/.config/wa-mcp/token',
      },
      enabled: true,
    });

    // Codex TOML
    const codexToml = renderCodexConfig(ops);
    expect(codexToml).toContain('[mcp_servers.billcutter_agent]');
    expect(codexToml).toContain('url = "http://127.0.0.1:8795/mcp"');
    expect(codexToml).toContain('bearer_token_env_var = "BILLCUTTER_MCP_TOKEN"');
    expect(codexToml).toContain('[mcp_servers.alert_notifier_agent]');
    expect(codexToml).not.toContain('whatsapp_gateway');

    // Hermes YAML
    const hermesYaml = renderHermesConfig(
      createHermesProfile({
        aliasScope: ['alias_savings_group'],
        domainServers: [BILLCUTTER_READ_SERVER],
      }),
    );
    expect(hermesYaml).toContain('mcp_servers:');
    expect(hermesYaml).toContain('  whatsapp_gateway:');
    expect(hermesYaml).toContain('      Authorization: "Bearer ${WA_MCP_HERMES_TOKEN}"');
    expect(hermesYaml).toContain('  billcutter_agent:');
    expect(hermesYaml).toContain('      Authorization: "Bearer ${BILLCUTTER_MCP_READ_TOKEN}"');
  });

  it('performs non-destructive merges preserving user servers across all 7 clients and creates timestamped backups on apply', () => {
    const outDir = makeTempDir();
    const ops = createOpsProfile([BILLCUTTER_PROPOSE_SERVER]);

    // Seed existing configs for all 7 clients with unrelated user servers + stale whatsapp-gateway
    const existingContents: Record<(typeof CLIENT_NAMES)[number], string> = {
      'claude-desktop': JSON.stringify(
        {
          globalShortcut: 'Ctrl+Space',
          mcpServers: {
            github: { type: 'http', url: 'https://api.githubcopilot.com/mcp/' },
            'whatsapp-gateway': { type: 'http', url: 'http://127.0.0.1:8788/mcp' },
          },
        },
        null,
        2,
      ),
      'claude-code': JSON.stringify(
        {
          mcpServers: {
            linear: { type: 'http', url: 'https://mcp.linear.app/mcp' },
            'whatsapp-gateway': { type: 'http', url: 'http://127.0.0.1:8788/mcp' },
          },
        },
        null,
        2,
      ),
      opencode: JSON.stringify(
        {
          $schema: 'https://opencode.ai/config.json',
          theme: 'custom',
          mcp: {
            'basic-memory': { type: 'local', command: ['bm', 'mcp'], enabled: true },
            'whatsapp-gateway': { type: 'remote', url: 'http://127.0.0.1:8788/mcp', enabled: true },
          },
        },
        null,
        2,
      ),
      codex: [
        'model = "o3"',
        '',
        '[mcp_servers.github]',
        'url = "https://api.githubcopilot.com/mcp/"',
        '',
        '[mcp_servers.whatsapp_gateway]',
        'url = "http://127.0.0.1:8788/mcp"',
        'bearer_token_env_var = "WA_MCP_TOKEN"',
        '',
      ].join('\n'),
      cursor: JSON.stringify(
        {
          mcpServers: {
            figma: { type: 'http', url: 'https://mcp.figma.com/mcp' },
            'whatsapp-gateway': { type: 'http', url: 'http://127.0.0.1:8788/mcp' },
          },
        },
        null,
        2,
      ),
      gemini: JSON.stringify(
        {
          hooks: { PreToolUse: [] },
          mcpServers: {
            docs: { type: 'http', url: 'https://docs.example.com/mcp' },
            'whatsapp-gateway': { command: '/usr/local/bin/wa-bridge', args: ['gemini'] },
          },
        },
        null,
        2,
      ),
      hermes: [
        'model: claude-sonnet',
        '',
        'mcp_servers:',
        '  custom_notes:',
        '    url: "http://127.0.0.1:9000/mcp"',
        '    timeout: 30',
        '  whatsapp_gateway:',
        '    url: "http://127.0.0.1:8788/mcp"',
        '    timeout: 60',
        '',
        'logging:',
        '  level: info',
        '',
      ].join('\n'),
    };

    const seedPlan = planConfigSync({
      profile: ops,
      clients: CLIENT_NAMES,
      outDir,
    });
    for (const f of seedPlan.files) {
      fs.writeFileSync(f.targetPath, existingContents[f.client], 'utf8');
    }

    const plan = planConfigSync({
      profile: ops,
      clients: CLIENT_NAMES,
      outDir,
    });

    expect(plan.invariantI7Passed).toBe(true);
    expect(plan.files).toHaveLength(7);

    const claudeDesktop = plan.files.find((f) => f.client === 'claude-desktop');
    expect(claudeDesktop?.preservedUserServers).toEqual(['github']);
    expect(claudeDesktop?.removedManagedServers).toEqual(['whatsapp-gateway']);
    expect(claudeDesktop?.addedServers).toEqual(['billcutter-agent']);
    expect(claudeDesktop?.nextContent).toContain('"globalShortcut": "Ctrl+Space"');
    expect(claudeDesktop?.nextContent).toContain('"github"');
    expect(claudeDesktop?.nextContent).not.toContain('whatsapp-gateway');

    const cursorPlan = plan.files.find((f) => f.client === 'cursor');
    expect(cursorPlan?.preservedUserServers).toEqual(['figma']);
    expect(cursorPlan?.removedManagedServers).toEqual(['whatsapp-gateway']);
    expect(cursorPlan?.nextContent).toContain('"figma"');
    expect(cursorPlan?.nextContent).toContain('"billcutter-agent"');

    const codexPlan = plan.files.find((f) => f.client === 'codex');
    expect(codexPlan?.preservedUserServers).toEqual(['github']);
    expect(codexPlan?.removedManagedServers).toEqual(['whatsapp_gateway']);
    expect(codexPlan?.nextContent).toContain('model = "o3"');

    const hermesPlan = plan.files.find((f) => f.client === 'hermes');
    expect(hermesPlan?.preservedUserServers).toEqual(['custom_notes']);
    expect(hermesPlan?.removedManagedServers).toEqual(['whatsapp_gateway']);
    expect(hermesPlan?.nextContent).toContain('logging:');

    // Apply with deterministic timestamp -> creates 7 timestamped backups
    const fixedDate = new Date('2026-12-09T15:30:45Z');
    const applied = applyConfigSyncPlan(plan, { now: fixedDate });
    expect(applied.writtenPaths).toHaveLength(7);
    expect(applied.backupPaths).toHaveLength(7);

    for (const backupPath of applied.backupPaths) {
      expect(backupPath).toMatch(/\.bak-20261209T153045Z$/);
      expect(fs.existsSync(backupPath)).toBe(true);
      const stat = fs.statSync(backupPath);
      expect(stat.mode & 0o777).toBe(0o600);
    }

    // Re-plan after apply -> all 7 clients report UP_TO_DATE (changed === false)
    const afterPlan = planConfigSync({
      profile: ops,
      clients: CLIENT_NAMES,
      outDir,
    });
    expect(afterPlan.files.every((f) => !f.changed)).toBe(true);

    // Re-applying when up to date writes nothing and creates no redundant backups
    const noopApply = applyConfigSyncPlan(afterPlan, { now: fixedDate });
    expect(noopApply.writtenPaths).toEqual([]);
    expect(noopApply.backupPaths).toEqual([]);
  });
});
