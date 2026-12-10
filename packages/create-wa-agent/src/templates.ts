export const AGENT_ROLES = ['bot', 'personal'] as const;
export type AgentRole = (typeof AGENT_ROLES)[number];

export const NOTIFICATION_SINKS = [
  'whatsapp-group',
  'whatsapp-dm',
  'mcp-pull',
  'ics-export',
] as const;
export type NotificationSink = (typeof NOTIFICATION_SINKS)[number];

export const DEFAULT_AGENT_ROLE: AgentRole = 'bot';
export const DEFAULT_AGENT_PORT = 8792;
export const MIN_AGENT_PORT = 1024;
export const MAX_AGENT_PORT = 65535;
export const MAX_AGENT_NAME_LENGTH = 64;

const KEBAB_CASE_AGENT_NAME_REGEX = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

export type CreateWaAgentErrorCode =
  | 'ERR_INVALID_AGENT_NAME'
  | 'ERR_INVALID_OPTION'
  | 'ERR_TARGET_NOT_EMPTY'
  | 'ERR_CLI_ARGS';

export class CreateWaAgentError extends Error {
  readonly code: CreateWaAgentErrorCode;

  constructor(code: CreateWaAgentErrorCode, message: string) {
    super(message);
    this.name = 'CreateWaAgentError';
    this.code = code;
  }
}

export interface GeneratedFile {
  readonly relativePath: string;
  readonly content: string;
}

export interface TemplateRenderOptions {
  readonly agentName: string;
  readonly role: AgentRole;
  readonly sink: NotificationSink;
  readonly port: number;
}

export function defaultSinkForRole(role: AgentRole): NotificationSink {
  return role === 'personal' ? 'mcp-pull' : 'whatsapp-group';
}

export function validateAgentName(rawName: string): string {
  const trimmed = rawName.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > MAX_AGENT_NAME_LENGTH ||
    trimmed.includes('..') ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed.includes('\0') ||
    !KEBAB_CASE_AGENT_NAME_REGEX.test(trimmed)
  ) {
    throw new CreateWaAgentError(
      'ERR_INVALID_AGENT_NAME',
      `Invalid agent name '${rawName}': must be strict kebab-case matching /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/ (max ${MAX_AGENT_NAME_LENGTH} chars) with no path separators or traversal.`,
    );
  }
  return trimmed;
}

export function validateAgentRole(rawRole: string): AgentRole {
  if (rawRole === 'bot' || rawRole === 'personal') {
    return rawRole;
  }
  throw new CreateWaAgentError(
    'ERR_INVALID_OPTION',
    `Invalid --role '${rawRole}': expected one of ${AGENT_ROLES.join(', ')}.`,
  );
}

export function validateNotificationSink(rawSink: string): NotificationSink {
  if (
    rawSink === 'whatsapp-group' ||
    rawSink === 'whatsapp-dm' ||
    rawSink === 'mcp-pull' ||
    rawSink === 'ics-export'
  ) {
    return rawSink;
  }
  throw new CreateWaAgentError(
    'ERR_INVALID_OPTION',
    `Invalid --sink '${rawSink}': expected one of ${NOTIFICATION_SINKS.join(', ')}.`,
  );
}

export function validateAgentPort(rawPort: number | string): number {
  const num = typeof rawPort === 'number' ? rawPort : Number(rawPort);
  if (
    typeof rawPort === 'string' &&
    !/^\d+$/.test(rawPort.trim())
  ) {
    throw new CreateWaAgentError(
      'ERR_INVALID_OPTION',
      `Invalid --port '${rawPort}': expected an integer between ${MIN_AGENT_PORT} and ${MAX_AGENT_PORT}.`,
    );
  }
  if (!Number.isInteger(num) || num < MIN_AGENT_PORT || num > MAX_AGENT_PORT) {
    throw new CreateWaAgentError(
      'ERR_INVALID_OPTION',
      `Invalid --port '${rawPort}': expected an integer between ${MIN_AGENT_PORT} and ${MAX_AGENT_PORT}.`,
    );
  }
  return num;
}

function deriveSafeSummaryToolName(agentName: string): string {
  const snake = agentName.replace(/-/g, '_');
  if (snake.includes('confirm') || snake.includes('channel_handle_inbound')) {
    return 'agent_summary';
  }
  return `${snake}_summary`;
}

function renderPackageJson(opts: TemplateRenderOptions): string {
  return `${JSON.stringify(
    {
      name: opts.agentName,
      version: '0.1.0',
      private: true,
      license: 'MIT',
      type: 'module',
      engines: {
        node: '>=24.0.0',
      },
      scripts: {
        build: 'tsc',
        typecheck: 'tsc --noEmit',
        test: 'vitest run',
        start: 'node dist/index.js',
      },
      dependencies: {
        '@whatsapp-agents/sdk': '^0.1.0',
        zod: '^4.6.7',
      },
      devDependencies: {
        '@types/node': '^26.0.0',
        typescript: '^5.9.3',
        vitest: '^5.1.2',
      },
    },
    null,
    2,
  )}\n`;
}

function renderTsConfig(): string {
  return `${JSON.stringify(
    {
      compilerOptions: {
        target: 'ES2024',
        module: 'NodeNext',
        moduleResolution: 'NodeNext',
        lib: ['ES2024'],
        strict: true,
        noUncheckedIndexedAccess: true,
        noImplicitOverride: true,
        noFallthroughCasesInSwitch: true,
        noUnusedLocals: true,
        noUnusedParameters: true,
        verbatimModuleSyntax: true,
        isolatedModules: true,
        forceConsistentCasingInFileNames: true,
        resolveJsonModule: true,
        declaration: true,
        sourceMap: true,
        skipLibCheck: true,
        rootDir: 'src',
        outDir: 'dist',
      },
      include: ['src/**/*.ts'],
    },
    null,
    2,
  )}\n`;
}

function renderVitestConfig(): string {
  return [
    "import { defineConfig } from 'vitest/config';",
    '',
    'export default defineConfig({',
    '  test: {',
    "    environment: 'node',",
    "    include: ['tests/**/*.test.ts'],",
    '    passWithNoTests: false,',
    '    testTimeout: 15_000,',
    '  },',
    '});',
    '',
  ].join('\n');
}

function renderGitignore(): string {
  return [
    'node_modules/',
    'dist/',
    'data/',
    '.env',
    '*.sqlite',
    '*.sqlite-wal',
    '*.sqlite-shm',
    '*.db',
    '*.db-wal',
    '*.db-shm',
    '*.lock',
    '*.ics',
    '',
  ].join('\n');
}

function renderEnvExample(opts: TemplateRenderOptions): string {
  const defaultAccountId = opts.role === 'bot' ? 'acct_bot_primary' : 'acct_personal_primary';
  const defaultAliasId = opts.role === 'bot' ? 'alias_updates_group' : 'alias_target_chat';

  return [
    '# Copy to .env (never commit real tokens or personal identifiers)',
    'WA_GATEWAY_URL=http://127.0.0.1:8788/mcp',
    `WA_ACCOUNT_ID=${defaultAccountId}`,
    `WA_ACCOUNT_ROLE=${opts.role}`,
    `WA_READ_ALIAS_ID=${defaultAliasId}`,
    `AGENT_NOTIFICATION_SINK=${opts.sink}`,
    'WA_REACTIVE_TOKEN_FILE=/path/to/wa-reactive.token',
    'WA_PROACTIVE_TOKEN_FILE=/path/to/wa-proactive.token',
    `AGENT_MCP_PORT=${opts.port}`,
    'AGENT_MCP_READ_TOKEN_FILE=/path/to/agent-mcp-read.token',
    `AGENT_DB_PATH=./data/${opts.agentName}.sqlite`,
    'AGENT_TIMEZONE=UTC',
    `AGENT_ICS_PATH=./data/${opts.agentName}.ics`,
    '',
  ].join('\n');
}

function renderReadme(opts: TemplateRenderOptions): string {
  const toolName = deriveSafeSummaryToolName(opts.agentName);
  return [
    `# ${opts.agentName}`,
    '',
    'Deterministic, pull-only WhatsApp domain agent scaffolded with `create-wa-agent` and `@whatsapp-agents/sdk`.',
    '',
    '## Configuration',
    '',
    `- **Account role**: \`${opts.role}\``,
    `- **Notification sink**: \`${opts.sink}\``,
    `- **Loopback Domain MCP port**: \`127.0.0.1:${opts.port}\``,
    `- **Sample read-only MCP tool**: \`${toolName}\` (plus auto-registered \`schedule_status\`)`,
    '',
    '## Quickstart',
    '',
    '```bash',
    'cp .env.example .env',
    'npm install',
    'npm run typecheck',
    'npm test',
    'npm run build',
    'npm start',
    '```',
    '',
    '## Security Defaults',
    '',
    '- Enforces the V1.2 gateway startup capability gate (`DEFAULT_V1_2_REQUIRED_CAPABILITIES`) and explicit `readAliasIds` scoping.',
    '- Verifies the bound gateway account role (`bot` vs `personal`) fail-closed before serving traffic.',
    '- Binds the Domain MCP server exclusively to `127.0.0.1` with bearer-token scope filtering (`read` only by default).',
    '- Uses a single SQLite database (`WAL`, `synchronous=FULL`, exclusive lock) for cursors, outbox, schedules, and domain state.',
    '',
  ].join('\n');
}

function renderSrcIndex(opts: TemplateRenderOptions): string {
  const toolName = deriveSafeSummaryToolName(opts.agentName);
  const defaultAccountId = opts.role === 'bot' ? 'acct_bot_primary' : 'acct_personal_primary';
  const defaultAliasId = opts.role === 'bot' ? 'alias_updates_group' : 'alias_target_chat';

  return `import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import {
  AgentSdkError,
  DEFAULT_V1_2_REQUIRED_CAPABILITIES,
  createAgentRuntime,
  createBotDmDeliveryChannel,
  createBotGroupDeliveryChannel,
  createDeliveryDispatcher,
  createIcsExportDeliveryChannel,
  createMcpPullDeliveryChannel,
  defineDomainTool,
  defineSchedule,
  normalizeAccountRole,
  openAgentStore,
  validateAccountRolePolicy,
  type AccountRole,
  type AccountUsageKind,
  type AgentRuntime,
  type AgentRuntimeStartResult,
  type AgentStore,
  type DeliveryChannel,
  type DeliveryDispatchSummary,
  type DeliveryDispatcher,
  type DeliveryEvent,
  type GatewayMcpClient,
} from '@whatsapp-agents/sdk';

export type NotificationSink = 'whatsapp-group' | 'whatsapp-dm' | 'mcp-pull' | 'ics-export';

export const DEFAULT_AGENT_ID = ${JSON.stringify(opts.agentName)};
export const DEFAULT_ACCOUNT_ROLE: AccountRole = ${JSON.stringify(opts.role)};
export const DEFAULT_NOTIFICATION_SINK: NotificationSink = ${JSON.stringify(opts.sink)};
export const DEFAULT_MCP_PORT = ${opts.port};
export const SUMMARY_TOOL_NAME = ${JSON.stringify(toolName)};

export interface StarterAgentConfig {
  readonly agentId: string;
  readonly gatewayUrl?: string;
  readonly accountId: string;
  readonly accountRole: AccountRole;
  readonly readAliasId: string;
  readonly sink: NotificationSink;
  readonly allowPersonalRecurringOverride?: boolean;
  readonly reactiveToken?: string;
  readonly reactiveTokenFile?: string;
  readonly proactiveToken?: string;
  readonly proactiveTokenFile?: string;
  readonly mcpPort: number;
  readonly mcpReadToken?: string;
  readonly mcpReadTokenFile?: string;
  readonly dbPath: string;
  readonly timezone: string;
  readonly icsOutputPath?: string;
}

export interface StarterAgentDependencies {
  readonly reactiveClient?: GatewayMcpClient;
  readonly proactiveClient?: GatewayMcpClient;
  readonly store?: AgentStore;
  readonly nowMs?: () => number;
}

export interface StarterAgent {
  readonly config: StarterAgentConfig;
  readonly runtime: AgentRuntime;
  readonly dispatcher: DeliveryDispatcher;
  readonly deliveryChannel: DeliveryChannel;
  start(): Promise<AgentRuntimeStartResult>;
  stop(): Promise<void>;
  dispatchUpdate(event: DeliveryEvent): Promise<DeliveryDispatchSummary>;
}

const SummaryInputSchema = z.strictObject({});
const SummaryOutputSchema = z.strictObject({
  agentId: z.string().min(1),
  accountRole: z.enum(['bot', 'personal']),
  sink: z.enum(['whatsapp-group', 'whatsapp-dm', 'mcp-pull', 'ics-export']),
  ready: z.boolean(),
  recordedNotesCount: z.number().int().min(0),
  deliveryFeedCount: z.number().int().min(0),
});

function resolveAccountUsage(sink: NotificationSink): AccountUsageKind {
  if (sink === 'whatsapp-group') {
    return 'group_channel';
  }
  if (sink === 'whatsapp-dm') {
    return 'recurring_notification';
  }
  return 'interactive';
}

function buildDeliveryChannel(config: StarterAgentConfig, store: AgentStore): DeliveryChannel {
  switch (config.sink) {
    case 'whatsapp-group':
      return createBotGroupDeliveryChannel({
        agentId: config.agentId,
        store,
        accountId: config.accountId,
        aliasId: config.readAliasId,
        accountRole: config.accountRole,
        ...(config.allowPersonalRecurringOverride !== undefined
          ? { allowPersonalRecurringOverride: config.allowPersonalRecurringOverride }
          : {}),
      });
    case 'whatsapp-dm':
      return createBotDmDeliveryChannel({
        agentId: config.agentId,
        store,
        accountId: config.accountId,
        aliasId: config.readAliasId,
        accountRole: config.accountRole,
        ...(config.allowPersonalRecurringOverride !== undefined
          ? { allowPersonalRecurringOverride: config.allowPersonalRecurringOverride }
          : {}),
      });
    case 'mcp-pull':
      return createMcpPullDeliveryChannel({ store });
    case 'ics-export':
      return createIcsExportDeliveryChannel({
        agentId: config.agentId,
        store,
        ...(config.icsOutputPath !== undefined ? { outputPath: config.icsOutputPath } : {}),
        calendarName: \`\${config.agentId} Reminders\`,
      });
  }
}

export function createStarterAgent(
  config: StarterAgentConfig,
  deps: StarterAgentDependencies = {},
): StarterAgent {
  // Enforce bot vs personal account-role policy fail-closed before touching external systems.
  validateAccountRolePolicy({
    accountId: config.accountId,
    role: config.accountRole,
    usage: resolveAccountUsage(config.sink),
    aliasIds: [config.readAliasId],
    ...(config.allowPersonalRecurringOverride !== undefined
      ? { allowPersonalRecurringOverride: config.allowPersonalRecurringOverride }
      : {}),
  });

  const ownsStore = deps.store === undefined;
  const store = deps.store ?? openAgentStore({ dbPath: config.dbPath });

  try {
    store.db.exec(\`
      CREATE TABLE IF NOT EXISTS starter_notes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        message_id TEXT NOT NULL UNIQUE,
        alias_id TEXT NOT NULL,
        preview TEXT NOT NULL,
        created_at_ms INTEGER NOT NULL
      );
    \`);

    const deliveryChannel = buildDeliveryChannel(config, store);
    const dispatcher = createDeliveryDispatcher({
      channels: [deliveryChannel],
      ...(deps.nowMs !== undefined ? { nowMs: deps.nowMs } : {}),
    });

    let runtimeRef: AgentRuntime | undefined;

    const summaryTool = defineDomainTool({
      name: SUMMARY_TOOL_NAME,
      title: 'Agent Summary',
      description: 'Read-only health and recorded state counts for this domain agent.',
      requiredScope: 'read',
      inputSchema: SummaryInputSchema,
      outputSchema: SummaryOutputSchema,
      handler: () => {
        const countRow = store.db
          .prepare('SELECT COUNT(*) AS count FROM starter_notes')
          .get() as { count?: number } | undefined;
        const recordedNotesCount = Number(countRow?.count ?? 0);
        const deliveryFeedCount = store.listDeliveryFeed({
          channelId: deliveryChannel.id,
          limit: 100,
        }).length;
        return {
          agentId: config.agentId,
          accountRole: config.accountRole,
          sink: config.sink,
          ready: runtimeRef?.isReady() ?? false,
          recordedNotesCount,
          deliveryFeedCount,
        };
      },
    });

    const weeklyDigestSchedule = defineSchedule({
      id: 'weekly_digest',
      spec: {
        days: ['Mon'],
        hour: 9,
        minute: 0,
        tz: config.timezone,
      },
      ttlMs: 3_600_000,
      render: ({ slotIso, nowMs }) => {
        if (config.sink === 'whatsapp-group' || config.sink === 'whatsapp-dm') {
          return {
            accountId: config.accountId,
            aliasId: config.readAliasId,
            text: \`[\${config.agentId}] Weekly summary (\${slotIso}).\`,
          };
        }
        // Local pull / ICS sinks persist deterministically without calling wa_send_text.
        void deliveryChannel.deliver(
          {
            eventId: \`weekly:\${slotIso}\`,
            eventType: 'weekly_digest',
            title: \`\${config.agentId} weekly digest\`,
            body: \`Scheduled summary for \${slotIso}.\`,
            occurredAtMs: nowMs,
          },
          nowMs,
        );
        return null;
      },
    });

    const mcpTokenConfig =
      config.mcpReadToken !== undefined
        ? { token: config.mcpReadToken, principal: 'reader', scopes: ['read'] as const }
        : {
            tokenFile: config.mcpReadTokenFile ?? '',
            principal: 'reader',
            scopes: ['read'] as const,
          };

    const runtime = createAgentRuntime({
      agentId: config.agentId,
      store,
      gateway: {
        ...(config.gatewayUrl !== undefined ? { endpointUrl: config.gatewayUrl } : {}),
        ...(deps.reactiveClient !== undefined ? { reactiveClient: deps.reactiveClient } : {}),
        ...(deps.proactiveClient !== undefined ? { proactiveClient: deps.proactiveClient } : {}),
        ...(config.reactiveToken !== undefined ? { reactiveToken: config.reactiveToken } : {}),
        ...(config.reactiveTokenFile !== undefined
          ? { reactiveTokenFile: config.reactiveTokenFile }
          : {}),
        ...(config.proactiveToken !== undefined ? { proactiveToken: config.proactiveToken } : {}),
        ...(config.proactiveTokenFile !== undefined
          ? { proactiveTokenFile: config.proactiveTokenFile }
          : {}),
      },
      capabilityGate: {
        mode: 'strict',
        requiredCapabilities: DEFAULT_V1_2_REQUIRED_CAPABILITIES,
        expectedReadAliasIds: [config.readAliasId],
      },
      pull: {
        accountId: config.accountId,
        aliasIds: [config.readAliasId],
        onMessage: ({ message, db, occurredAtMs }) => {
          const text = message.fields.text?.value ?? '';
          db.prepare(
            'INSERT OR IGNORE INTO starter_notes (message_id, alias_id, preview, created_at_ms) VALUES (?, ?, ?, ?)',
          ).run(message.messageId, message.aliasId, text.slice(0, 200), occurredAtMs);
          return 'processed';
        },
      },
      schedules: [weeklyDigestSchedule],
      mcp: {
        listenHost: '127.0.0.1',
        listenPort: config.mcpPort,
        tokens: [mcpTokenConfig],
        tools: [summaryTool],
      },
      ...(deps.nowMs !== undefined ? { nowMs: deps.nowMs } : {}),
    });

    runtimeRef = runtime;

    return {
      config,
      runtime,
      dispatcher,
      deliveryChannel,

      async start(): Promise<AgentRuntimeStartResult> {
        const result = await runtime.start();
        const boundAccount = result.capabilityGate?.accounts.find(
          (account) => account.id === config.accountId,
        );
        if (boundAccount === undefined) {
          await runtime.stop();
          if (ownsStore) {
            store.close();
          }
          throw new AgentSdkError(
            'ERR_CAPABILITY_GATE_FAILED',
            \`Configured account '\${config.accountId}' was not returned by wa_accounts_list.\`,
          );
        }

        const reportedRole = normalizeAccountRole(boundAccount.role);
        if (reportedRole !== config.accountRole) {
          await runtime.stop();
          if (ownsStore) {
            store.close();
          }
          throw new AgentSdkError(
            'ERR_PERSONAL_ACCOUNT_POLICY',
            \`Account '\${config.accountId}' reports role '\${reportedRole}', but agent expects '\${config.accountRole}'. Use a dedicated 'bot' account for automated notifications.\`,
            {
              details: {
                accountId: config.accountId,
                expectedRole: config.accountRole,
                reportedRole,
              },
            },
          );
        }

        return result;
      },

      async stop(): Promise<void> {
        await runtime.stop();
        if (ownsStore) {
          store.close();
        }
      },

      async dispatchUpdate(event: DeliveryEvent): Promise<DeliveryDispatchSummary> {
        return dispatcher.dispatch(event);
      },
    };
  } catch (err: unknown) {
    if (ownsStore) {
      store.close();
    }
    throw err;
  }
}

export function createStarterAgentConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): StarterAgentConfig {
  const roleRaw = env.WA_ACCOUNT_ROLE ?? DEFAULT_ACCOUNT_ROLE;
  if (roleRaw !== 'bot' && roleRaw !== 'personal') {
    throw new AgentSdkError(
      'ERR_VALIDATION',
      \`Invalid WA_ACCOUNT_ROLE '\${roleRaw}'; expected 'bot' or 'personal'.\`,
    );
  }

  const sinkRaw = env.AGENT_NOTIFICATION_SINK ?? DEFAULT_NOTIFICATION_SINK;
  if (
    sinkRaw !== 'whatsapp-group' &&
    sinkRaw !== 'whatsapp-dm' &&
    sinkRaw !== 'mcp-pull' &&
    sinkRaw !== 'ics-export'
  ) {
    throw new AgentSdkError(
      'ERR_VALIDATION',
      \`Invalid AGENT_NOTIFICATION_SINK '\${sinkRaw}'.\`,
    );
  }

  const portRaw = env.AGENT_MCP_PORT !== undefined ? Number(env.AGENT_MCP_PORT) : DEFAULT_MCP_PORT;
  if (!Number.isInteger(portRaw) || portRaw < 1 || portRaw > 65535) {
    throw new AgentSdkError('ERR_VALIDATION', \`Invalid AGENT_MCP_PORT '\${env.AGENT_MCP_PORT ?? ''}'.\`);
  }

  return {
    agentId: DEFAULT_AGENT_ID,
    gatewayUrl: env.WA_GATEWAY_URL ?? 'http://127.0.0.1:8788/mcp',
    accountId: env.WA_ACCOUNT_ID ?? ${JSON.stringify(defaultAccountId)},
    accountRole: roleRaw,
    readAliasId: env.WA_READ_ALIAS_ID ?? ${JSON.stringify(defaultAliasId)},
    sink: sinkRaw,
    ...(env.WA_REACTIVE_TOKEN_FILE !== undefined
      ? { reactiveTokenFile: env.WA_REACTIVE_TOKEN_FILE }
      : {}),
    ...(env.WA_PROACTIVE_TOKEN_FILE !== undefined
      ? { proactiveTokenFile: env.WA_PROACTIVE_TOKEN_FILE }
      : {}),
    mcpPort: portRaw,
    ...(env.AGENT_MCP_READ_TOKEN_FILE !== undefined
      ? { mcpReadTokenFile: env.AGENT_MCP_READ_TOKEN_FILE }
      : {}),
    dbPath: env.AGENT_DB_PATH ?? ${JSON.stringify(`./data/${opts.agentName}.sqlite`)},
    timezone: env.AGENT_TIMEZONE ?? 'UTC',
    ...(env.AGENT_ICS_PATH !== undefined ? { icsOutputPath: env.AGENT_ICS_PATH } : {}),
  };
}

function isExecutedDirectly(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return import.meta.url === pathToFileURL(fs.realpathSync(entry)).href;
  } catch {
    return false;
  }
}

if (isExecutedDirectly()) {
  const agent = createStarterAgent(createStarterAgentConfigFromEnv());
  const shutdown = (): void => {
    void agent.stop().finally(() => {
      process.exit(0);
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  void agent.start().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(\`Failed to start \${DEFAULT_AGENT_ID}: \${message}\\n\`);
    process.exitCode = 1;
  });
}
`;
}

function renderStarterTest(opts: TemplateRenderOptions): string {
  const needsPersonalOverride =
    opts.role === 'personal' && (opts.sink === 'whatsapp-group' || opts.sink === 'whatsapp-dm');
  const oppositeRole: AgentRole = opts.role === 'bot' ? 'personal' : 'bot';

  return `import { afterEach, describe, expect, it } from 'vitest';
import {
  GATEWAY_CAPABILITIES,
  GATEWAY_V1_1_CAPABILITIES,
  type AccountRole,
  type GatewayMcpClient,
} from '@whatsapp-agents/sdk';
import {
  DEFAULT_ACCOUNT_ROLE,
  DEFAULT_AGENT_ID,
  DEFAULT_NOTIFICATION_SINK,
  SUMMARY_TOOL_NAME,
  createStarterAgent,
  type StarterAgent,
} from '../src/index.js';

function createMockGatewayClient(options: {
  readonly accountId: string;
  readonly accountRole: AccountRole;
  readonly readAliasIds: readonly string[];
  readonly capabilities?: readonly string[];
}): GatewayMcpClient {
  return {
    listAccounts: () =>
      Promise.resolve({
        accounts: [
          {
            id: options.accountId,
            displayName: 'Test Account',
            role: options.accountRole,
            status: 'connected',
            policyProfiles: ['group-allowlist'],
            linkedAt: '2026-12-01T00:00:00.000Z',
          },
        ],
        gatewayCapabilities: [...(options.capabilities ?? GATEWAY_CAPABILITIES)],
        readAliasIds: [...options.readAliasIds],
      }),
    listAliases: () =>
      Promise.resolve({
        accountId: options.accountId,
        aliases: [],
      }),
    listMessages: () =>
      Promise.resolve({
        accountId: options.accountId,
        messages: [],
        nextCursor: null,
        cursorExpired: false,
      }),
    waitMessages: (_input, signal) =>
      new Promise((resolve) => {
        const done = (): void => {
          resolve({
            accountId: options.accountId,
            messages: [],
            cursor: null,
            timedOut: true,
            cursorExpired: false,
          });
        };
        if (signal?.aborted) {
          done();
          return;
        }
        const timer = setTimeout(done, 5_000);
        timer.unref();
        signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            done();
          },
          { once: true },
        );
      }),
    sendText: () =>
      Promise.resolve({
        outboxId: 'ob-test-1',
        status: 'queued',
        messageId: 'msg-test-1',
        replayed: false,
      }),
    replyMenu: () =>
      Promise.resolve({
        outboxId: 'ob-menu-1',
        status: 'queued',
        messageId: 'msg-menu-1',
        replayed: false,
      }),
    downloadMedia: () =>
      Promise.reject(new Error('downloadMedia not used in starter unit test')),
    listMandates: () =>
      Promise.resolve({
        accountId: options.accountId,
        mandates: [],
      }),
    getOutboxStatus: () =>
      Promise.reject(new Error('getOutboxStatus not used in starter unit test')),
  };
}

async function callDomainMcpTool(
  url: string,
  bearerToken: string,
  toolName: string,
): Promise<Record<string, unknown>> {
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Accept: 'application/json, text/event-stream',
      'Content-Type': 'application/json',
      Authorization: \`Bearer \${bearerToken}\`,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: toolName,
        arguments: {},
      },
    }),
  });
  expect(response.status).toBe(200);
  const envelope = (await response.json()) as {
    result?: { structuredContent?: Record<string, unknown> };
  };
  return envelope.result?.structuredContent ?? {};
}

describe(\`\${DEFAULT_AGENT_ID} starter agent\`, () => {
  const agentsToStop: StarterAgent[] = [];

  afterEach(async () => {
    while (agentsToStop.length > 0) {
      const agent = agentsToStop.pop();
      if (agent !== undefined) {
        await agent.stop();
      }
    }
  });

  it('passes V1.2 capability gate, serves the sample read-only Domain MCP tool, and dispatches updates idempotently', async () => {
    const readToken = 'starter-mcp-read-token';
    const mockGateway = createMockGatewayClient({
      accountId: 'acct_test',
      accountRole: DEFAULT_ACCOUNT_ROLE,
      readAliasIds: ['alias_test'],
    });

    const agent = createStarterAgent(
      {
        agentId: DEFAULT_AGENT_ID,
        accountId: 'acct_test',
        accountRole: DEFAULT_ACCOUNT_ROLE,
        readAliasId: 'alias_test',
        sink: DEFAULT_NOTIFICATION_SINK,${needsPersonalOverride ? '\n        allowPersonalRecurringOverride: true,' : ''}
        mcpPort: 0,
        mcpReadToken: readToken,
        dbPath: ':memory:',
        timezone: 'UTC',
      },
      {
        reactiveClient: mockGateway,
        proactiveClient: mockGateway,
      },
    );
    agentsToStop.push(agent);

    const started = await agent.start();
    expect(started.capabilityGate?.degraded).toBe(false);
    expect(started.mcp?.url).toMatch(/^http:\\/\\/127\\.0\\.0\\.1:\\d+\\/mcp$/);

    const firstDispatch = await agent.dispatchUpdate({
      eventId: 'evt-starter-1',
      eventType: 'status_update',
      title: 'Starter ready',
      body: 'Initial verification event.',
    });
    expect(firstDispatch.dispatchedCount).toBe(1);

    const duplicateDispatch = await agent.dispatchUpdate({
      eventId: 'evt-starter-1',
      eventType: 'status_update',
      title: 'Starter ready',
      body: 'Initial verification event.',
    });
    expect(duplicateDispatch.deduplicatedCount).toBe(1);

    const summary = await callDomainMcpTool(
      started.mcp?.url ?? '',
      readToken,
      SUMMARY_TOOL_NAME,
    );
    expect(summary).toMatchObject({
      agentId: DEFAULT_AGENT_ID,
      accountRole: DEFAULT_ACCOUNT_ROLE,
      sink: DEFAULT_NOTIFICATION_SINK,
      ready: true,
      recordedNotesCount: 0,
    });
  });

  it('fails closed when gateway lacks V1.2 capabilities or reports a mismatched account role', async () => {
    const v11OnlyGateway = createMockGatewayClient({
      accountId: 'acct_test',
      accountRole: DEFAULT_ACCOUNT_ROLE,
      readAliasIds: ['alias_test'],
      capabilities: GATEWAY_V1_1_CAPABILITIES,
    });

    const agentMissingCaps = createStarterAgent(
      {
        agentId: DEFAULT_AGENT_ID,
        accountId: 'acct_test',
        accountRole: DEFAULT_ACCOUNT_ROLE,
        readAliasId: 'alias_test',
        sink: DEFAULT_NOTIFICATION_SINK,${needsPersonalOverride ? '\n        allowPersonalRecurringOverride: true,' : ''}
        mcpPort: 0,
        mcpReadToken: 'starter-read-token',
        dbPath: ':memory:',
        timezone: 'UTC',
      },
      { reactiveClient: v11OnlyGateway },
    );

    await expect(agentMissingCaps.start()).rejects.toMatchObject({
      code: 'ERR_CAPABILITY_GATE_FAILED',
    });
    await agentMissingCaps.stop();

    const mismatchedRoleGateway = createMockGatewayClient({
      accountId: 'acct_test',
      accountRole: ${JSON.stringify(oppositeRole)},
      readAliasIds: ['alias_test'],
    });

    const agentWrongRole = createStarterAgent(
      {
        agentId: DEFAULT_AGENT_ID,
        accountId: 'acct_test',
        accountRole: DEFAULT_ACCOUNT_ROLE,
        readAliasId: 'alias_test',
        sink: DEFAULT_NOTIFICATION_SINK,${needsPersonalOverride ? '\n        allowPersonalRecurringOverride: true,' : ''}
        mcpPort: 0,
        mcpReadToken: 'starter-read-token',
        dbPath: ':memory:',
        timezone: 'UTC',
      },
      { reactiveClient: mismatchedRoleGateway },
    );

    await expect(agentWrongRole.start()).rejects.toMatchObject({
      code: 'ERR_PERSONAL_ACCOUNT_POLICY',
    });
  });
});
`;
}

export function renderStarterFiles(options: TemplateRenderOptions): readonly GeneratedFile[] {
  const agentName = validateAgentName(options.agentName);
  const role = validateAgentRole(options.role);
  const sink = validateNotificationSink(options.sink);
  const port = validateAgentPort(options.port);
  const normalized: TemplateRenderOptions = { agentName, role, sink, port };

  return [
    { relativePath: 'package.json', content: renderPackageJson(normalized) },
    { relativePath: 'tsconfig.json', content: renderTsConfig() },
    { relativePath: 'vitest.config.ts', content: renderVitestConfig() },
    { relativePath: '.gitignore', content: renderGitignore() },
    { relativePath: '.env.example', content: renderEnvExample(normalized) },
    { relativePath: 'README.md', content: renderReadme(normalized) },
    { relativePath: 'src/index.ts', content: renderSrcIndex(normalized) },
    { relativePath: 'tests/agent.test.ts', content: renderStarterTest(normalized) },
  ];
}
