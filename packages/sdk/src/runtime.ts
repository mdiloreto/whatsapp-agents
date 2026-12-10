import type { Logger } from 'pino';
import {
  verifyGatewayCapabilities,
  type CapabilityGateOptions,
  type CapabilityGateResult,
} from './capability-gate.js';
import {
  createGatewayMcpClient,
  type GatewayMcpClient,
} from './gateway-client.js';
import {
  createAgentLogger,
  createDomainMcpServer,
  type DomainMcpServer,
  type DomainMcpTokenConfig,
  type RegisteredDomainMcpTool,
} from './mcp-server.js';
import {
  createOutboxSender,
  createPullLoop,
  type OutboxSender,
  type PullLoop,
  type PullMessageContext,
  type PullMessageOutcome,
} from './pull-loop.js';
import {
  createAgentScheduler,
  type AgentScheduler,
  type ConditionMonitorDefinition,
  type ScheduleDefinition,
} from './scheduler.js';
import { readSecretFile } from './security.js';
import { openAgentStore, type AgentStore, type OutboxRow } from './store.js';
import { AgentSdkError, type AgentMessage } from './types.js';

export interface AgentRuntimeGatewayConfig {
  readonly endpointUrl?: string;
  readonly reactiveClient?: GatewayMcpClient;
  readonly proactiveClient?: GatewayMcpClient;
  readonly reactiveToken?: string;
  readonly reactiveTokenFile?: string;
  readonly proactiveToken?: string;
  readonly proactiveTokenFile?: string;
  readonly allowInsecureTokenFilePermissions?: boolean;
  readonly timeoutMs?: number;
  readonly waitTimeoutMs?: number;
  readonly fetchFn?: typeof fetch;
}

export interface AgentRuntimePullConfig {
  readonly accountId: string;
  readonly aliasIds?: readonly string[];
  readonly onMessage: (ctx: PullMessageContext) => PullMessageOutcome;
  readonly stalenessTtlMs?: number;
  readonly isStaleGuardActive?: (message: AgentMessage) => boolean;
  readonly staleReplyText?: string | ((message: AgentMessage) => string | null) | null;
  readonly quoteStaleReply?: boolean;
  readonly onCursorExpired?: (info: {
    readonly accountId: string;
    readonly previousCursor: string | null;
  }) => void | Promise<void>;
  readonly waitTimeoutSeconds?: number;
  readonly waitLimit?: number;
  readonly errorBackoffMs?: number;
  readonly maxErrorBackoffMs?: number;
}

export interface AgentRuntimeOutboxConfig {
  readonly shadowMode?: boolean;
  readonly pollIntervalMs?: number;
  readonly batchSize?: number;
  readonly maxAttempts?: number;
  readonly onMandateBlocked?: (row: OutboxRow, error: AgentSdkError) => void;
}

export interface AgentRuntimeMcpConfig {
  readonly version?: string;
  readonly listenHost?: string;
  readonly listenPort: number;
  readonly allowContainerBind?: boolean;
  readonly mcpPath?: string;
  readonly allowedHosts?: readonly string[];
  readonly extraAllowedHosts?: readonly string[];
  readonly maxBodyBytes?: number;
  readonly enableJsonResponse?: boolean;
  readonly tokens: readonly DomainMcpTokenConfig[];
  readonly tools: readonly RegisteredDomainMcpTool[];
  readonly registerScheduleStatusTool?: boolean;
  readonly getHealthStatus?: () => Record<string, unknown>;
}

export interface AgentRuntimeOptions {
  readonly agentId: string;
  readonly dbPath?: string;
  readonly lockPath?: string;
  readonly store?: AgentStore;
  readonly gateway: AgentRuntimeGatewayConfig;
  readonly capabilityGate?: Omit<CapabilityGateOptions, 'logger'>;
  readonly pull?: AgentRuntimePullConfig;
  readonly outbox?: AgentRuntimeOutboxConfig;
  readonly schedules?: readonly ScheduleDefinition[];
  readonly conditionMonitors?: readonly ConditionMonitorDefinition[];
  readonly schedulerTickIntervalMs?: number;
  readonly mcp?: AgentRuntimeMcpConfig;
  readonly nowMs?: () => number;
  readonly logger?: Logger;
}

export interface AgentRuntimeStartResult {
  readonly capabilityGate: CapabilityGateResult | null;
  readonly mcp?: { readonly host: string; readonly port: number; readonly url: string };
}

export interface AgentRuntime {
  readonly agentId: string;
  readonly store: AgentStore;
  readonly reactiveClient: GatewayMcpClient;
  readonly proactiveClient: GatewayMcpClient | undefined;
  readonly pullLoop: PullLoop | undefined;
  readonly outboxSender: OutboxSender;
  readonly scheduler: AgentScheduler;
  readonly mcpServer: DomainMcpServer | undefined;
  readonly logger: Logger;
  isReady(): boolean;
  getCapabilityGateResult(): CapabilityGateResult | null;
  start(): Promise<AgentRuntimeStartResult>;
  stop(): Promise<void>;
}

function resolveGatewayClient(
  explicitClient: GatewayMcpClient | undefined,
  endpointUrl: string | undefined,
  token: string | undefined,
  tokenFile: string | undefined,
  config: AgentRuntimeGatewayConfig,
  required: boolean,
  label: string,
): GatewayMcpClient | undefined {
  if (explicitClient !== undefined) {
    return explicitClient;
  }

  let resolvedToken: string | undefined;
  if (typeof token === 'string' && token.trim().length > 0) {
    resolvedToken = token.trim();
  } else if (typeof tokenFile === 'string' && tokenFile.trim().length > 0) {
    resolvedToken = readSecretFile(tokenFile, {
      ...(config.allowInsecureTokenFilePermissions !== undefined
        ? { allowInsecurePermissions: config.allowInsecureTokenFilePermissions }
        : {}),
    });
  }

  if (resolvedToken === undefined) {
    if (required) {
      throw new AgentSdkError(
        'ERR_VALIDATION',
        `Gateway ${label} client requires either an explicit client or token/tokenFile`,
      );
    }
    return undefined;
  }

  if (endpointUrl === undefined || endpointUrl.trim().length === 0) {
    throw new AgentSdkError(
      'ERR_VALIDATION',
      `Gateway endpointUrl is required when constructing ${label} client from token`,
    );
  }

  return createGatewayMcpClient({
    endpointUrl,
    bearerToken: resolvedToken,
    ...(config.timeoutMs !== undefined ? { timeoutMs: config.timeoutMs } : {}),
    ...(config.waitTimeoutMs !== undefined ? { waitTimeoutMs: config.waitTimeoutMs } : {}),
    ...(config.fetchFn !== undefined ? { fetchFn: config.fetchFn } : {}),
  });
}

export function createAgentRuntime(options: AgentRuntimeOptions): AgentRuntime {
  const agentId = options.agentId.trim();
  if (agentId.length === 0) {
    throw new AgentSdkError('ERR_VALIDATION', 'AgentRuntime agentId must be non-empty');
  }

  const logger = options.logger ?? createAgentLogger(agentId);
  const nowMs = options.nowMs ?? (() => Date.now());

  const ownsStore = options.store === undefined;
  let store: AgentStore;
  if (options.store !== undefined) {
    store = options.store;
  } else if (options.dbPath !== undefined) {
    store = openAgentStore({
      dbPath: options.dbPath,
      ...(options.lockPath !== undefined ? { lockPath: options.lockPath } : {}),
    });
  } else {
    throw new AgentSdkError('ERR_VALIDATION', 'AgentRuntime requires either store or dbPath');
  }

  let reactiveClient: GatewayMcpClient;
  let proactiveClient: GatewayMcpClient | undefined;
  try {
    const resolvedReactive = resolveGatewayClient(
      options.gateway.reactiveClient,
      options.gateway.endpointUrl,
      options.gateway.reactiveToken,
      options.gateway.reactiveTokenFile,
      options.gateway,
      true,
      'reactive',
    );
    if (resolvedReactive === undefined) {
      throw new AgentSdkError('ERR_VALIDATION', 'Reactive gateway client is required');
    }
    reactiveClient = resolvedReactive;

    proactiveClient = resolveGatewayClient(
      options.gateway.proactiveClient,
      options.gateway.endpointUrl,
      options.gateway.proactiveToken,
      options.gateway.proactiveTokenFile,
      options.gateway,
      false,
      'proactive',
    );
  } catch (err: unknown) {
    if (ownsStore) {
      store.close();
    }
    throw err;
  }

  const scheduler = createAgentScheduler({
    agentId,
    store,
    ...(options.schedules !== undefined ? { schedules: options.schedules } : {}),
    ...(options.conditionMonitors !== undefined
      ? { conditionMonitors: options.conditionMonitors }
      : {}),
    ...(options.schedulerTickIntervalMs !== undefined
      ? { tickIntervalMs: options.schedulerTickIntervalMs }
      : {}),
    nowMs,
    logger,
  });

  const outboxSender = createOutboxSender({
    store,
    reactiveClient,
    ...(proactiveClient !== undefined ? { proactiveClient } : {}),
    ...(options.outbox?.shadowMode !== undefined ? { shadowMode: options.outbox.shadowMode } : {}),
    ...(options.outbox?.pollIntervalMs !== undefined
      ? { pollIntervalMs: options.outbox.pollIntervalMs }
      : {}),
    ...(options.outbox?.batchSize !== undefined ? { batchSize: options.outbox.batchSize } : {}),
    ...(options.outbox?.maxAttempts !== undefined
      ? { maxAttempts: options.outbox.maxAttempts }
      : {}),
    ...(options.outbox?.onMandateBlocked !== undefined
      ? { onMandateBlocked: options.outbox.onMandateBlocked }
      : {}),
    nowMs,
    logger,
  });

  const pullLoop =
    options.pull !== undefined
      ? createPullLoop({
          agentId,
          accountId: options.pull.accountId,
          ...(options.pull.aliasIds !== undefined ? { aliasIds: options.pull.aliasIds } : {}),
          gatewayClient: reactiveClient,
          store,
          onMessage: options.pull.onMessage,
          ...(options.pull.stalenessTtlMs !== undefined
            ? { stalenessTtlMs: options.pull.stalenessTtlMs }
            : {}),
          ...(options.pull.isStaleGuardActive !== undefined
            ? { isStaleGuardActive: options.pull.isStaleGuardActive }
            : {}),
          ...(options.pull.staleReplyText !== undefined
            ? { staleReplyText: options.pull.staleReplyText }
            : {}),
          ...(options.pull.quoteStaleReply !== undefined
            ? { quoteStaleReply: options.pull.quoteStaleReply }
            : {}),
          ...(options.pull.onCursorExpired !== undefined
            ? { onCursorExpired: options.pull.onCursorExpired }
            : {}),
          ...(options.pull.waitTimeoutSeconds !== undefined
            ? { waitTimeoutSeconds: options.pull.waitTimeoutSeconds }
            : {}),
          ...(options.pull.waitLimit !== undefined ? { waitLimit: options.pull.waitLimit } : {}),
          ...(options.pull.errorBackoffMs !== undefined
            ? { errorBackoffMs: options.pull.errorBackoffMs }
            : {}),
          ...(options.pull.maxErrorBackoffMs !== undefined
            ? { maxErrorBackoffMs: options.pull.maxErrorBackoffMs }
            : {}),
          nowMs,
          logger,
        })
      : undefined;

  let ready = false;
  let started = false;
  let capabilityGateResult: CapabilityGateResult | null = null;

  let mcpServer: DomainMcpServer | undefined;
  if (options.mcp !== undefined) {
    try {
      mcpServer = createDomainMcpServer({
        agentId,
        ...(options.mcp.version !== undefined ? { version: options.mcp.version } : {}),
        ...(options.mcp.listenHost !== undefined ? { listenHost: options.mcp.listenHost } : {}),
        listenPort: options.mcp.listenPort,
        ...(options.mcp.allowContainerBind !== undefined
          ? { allowContainerBind: options.mcp.allowContainerBind }
          : {}),
        ...(options.mcp.mcpPath !== undefined ? { mcpPath: options.mcp.mcpPath } : {}),
        ...(options.mcp.allowedHosts !== undefined
          ? { allowedHosts: options.mcp.allowedHosts }
          : {}),
        ...(options.mcp.extraAllowedHosts !== undefined
          ? { extraAllowedHosts: options.mcp.extraAllowedHosts }
          : {}),
        ...(options.mcp.maxBodyBytes !== undefined
          ? { maxBodyBytes: options.mcp.maxBodyBytes }
          : {}),
        ...(options.mcp.enableJsonResponse !== undefined
          ? { enableJsonResponse: options.mcp.enableJsonResponse }
          : {}),
        tokens: options.mcp.tokens,
        tools: options.mcp.tools,
        store,
        scheduler,
        ...(options.mcp.registerScheduleStatusTool !== undefined
          ? { registerScheduleStatusTool: options.mcp.registerScheduleStatusTool }
          : {}),
        getHealthStatus: () => ({
          ready,
          degraded: capabilityGateResult?.degraded ?? false,
          cursorExpired: store.hasAnyCursorExpired(),
          blockedMandateCount: store.countOutboxByStatus('blocked_mandate'),
          pendingOutboxCount: store.countOutboxByStatus('pending'),
          ...(options.mcp?.getHealthStatus?.() ?? {}),
        }),
        logger,
      });
    } catch (err: unknown) {
      if (ownsStore) {
        store.close();
      }
      throw err;
    }
  }

  return {
    agentId,
    store,
    reactiveClient,
    proactiveClient,
    pullLoop,
    outboxSender,
    scheduler,
    mcpServer,
    logger,

    isReady(): boolean {
      return ready;
    },

    getCapabilityGateResult(): CapabilityGateResult | null {
      return capabilityGateResult;
    },

    async start(): Promise<AgentRuntimeStartResult> {
      if (started) {
        throw new AgentSdkError('ERR_VALIDATION', `AgentRuntime '${agentId}' is already started`);
      }

      // 1. Fail-closed startup capability gate BEFORE starting loops or MCP server.
      if (options.capabilityGate !== undefined) {
        capabilityGateResult = await verifyGatewayCapabilities(reactiveClient, {
          ...options.capabilityGate,
          logger,
        });
      }

      let mcpInfo: { readonly host: string; readonly port: number; readonly url: string } | undefined;
      try {
        // 2. Start Domain MCP server (if configured).
        if (mcpServer !== undefined) {
          mcpInfo = await mcpServer.start();
        }

        // 3. Start scheduler (immediate startup evaluation + periodic tick).
        scheduler.start();

        // 4. Start outbox sender loop.
        outboxSender.start();

        // 5. Start reactive pull loop (if configured).
        pullLoop?.start();

        started = true;
        ready = true;
        return {
          capabilityGate: capabilityGateResult,
          ...(mcpInfo !== undefined ? { mcp: mcpInfo } : {}),
        };
      } catch (err: unknown) {
        ready = false;
        scheduler.stop();
        await Promise.allSettled([
          pullLoop?.stop() ?? Promise.resolve(),
          outboxSender.stop(),
          mcpInfo !== undefined && mcpServer !== undefined ? mcpServer.stop() : Promise.resolve(),
        ]);
        throw err;
      }
    },

    async stop(): Promise<void> {
      ready = false;
      started = false;
      scheduler.stop();
      await Promise.allSettled([
        pullLoop?.stop() ?? Promise.resolve(),
        outboxSender.stop(),
        mcpServer !== undefined ? mcpServer.stop() : Promise.resolve(),
      ]);
      if (ownsStore) {
        store.close();
      }
    },
  };
}
