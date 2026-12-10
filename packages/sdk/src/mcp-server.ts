import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {
  CallToolRequestSchema,
  type CallToolResult,
  type ToolAnnotations,
} from '@modelcontextprotocol/sdk/types.js';
import pino, { type Logger } from 'pino';
import { z } from 'zod';
import {
  buildScheduleStatusFromStore,
  ScheduleStatusOutputSchema,
  type AgentScheduler,
} from './scheduler.js';
import { constantTimeHashEqual, readSecretFile, sha256Digest } from './security.js';
import type { AgentStore } from './store.js';
import {
  AgentSdkError,
  assertAllowedDomainToolName,
  assertValidDomainMcpScope,
  isAgentSdkError,
  type DomainMcpScope,
} from './types.js';

export const DEFAULT_DOMAIN_MCP_HOST = '127.0.0.1';
export const DEFAULT_DOMAIN_MCP_PATH = '/mcp';
export const DEFAULT_DOMAIN_MCP_MAX_BODY_BYTES = 1024 * 1024; // 1 MiB

const BEARER_HEADER_REGEX = /^Bearer\s+(\S+)$/i;

/**
 * Enforces loopback-only binding for the hardened Domain MCP server (I1/I4).
 * Rejects non-loopback bind hosts (e.g. `0.0.0.0`, `::`, LAN IPs, hostnames) with `ERR_INVALID_URL`
 * unless `allowContainerBind` is explicitly enabled for Docker bridge containers whose published
 * host port is pinned to `127.0.0.1` and protected by strict Host/Origin allowlists.
 */
export function assertLoopbackBindHost(
  host: string,
  options?: { readonly allowContainerBind?: boolean },
): string {
  const normalized = host.trim();
  if (normalized === '127.0.0.1' || normalized === '::1') {
    return normalized;
  }
  if (options?.allowContainerBind === true && (normalized === '0.0.0.0' || normalized === '::')) {
    return normalized;
  }
  throw new AgentSdkError(
    'ERR_INVALID_URL',
    `Domain MCP server must bind exclusively to loopback ('127.0.0.1' or '::1'); got '${host}'`,
    { details: { listenHost: host } },
  );
}

export function buildDefaultAllowedHosts(
  port: number,
  extraAllowedHosts: readonly string[] = [],
): readonly string[] {
  const hosts = [`127.0.0.1:${port}`, `[::1]:${port}`, `localhost:${port}`, ...extraAllowedHosts];
  return Object.freeze([...new Set(hosts)]);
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
 * Custom pre-SDK Host and Origin middleware check.
 * - Rejects ANY request carrying an `Origin` header (even empty) with HTTP 403.
 * - Rejects missing, duplicate, or non-allowlisted `Host` headers with HTTP 403.
 */
export function validateHostAndOrigin(
  req: IncomingMessage,
  allowedHosts: readonly string[],
): AgentSdkError | null {
  const originCount = countRawHeader(req.rawHeaders, 'origin');
  if (originCount > 0 || req.headers.origin !== undefined) {
    return new AgentSdkError(
      'ERR_POLICY_DENIED',
      'Requests carrying an Origin header are forbidden on this local MCP endpoint',
    );
  }

  const hostCount = countRawHeader(req.rawHeaders, 'host');
  if (hostCount !== 1) {
    return new AgentSdkError('ERR_POLICY_DENIED', 'Missing or duplicate Host header');
  }

  const hostHeader = req.headers.host;
  if (typeof hostHeader !== 'string' || hostHeader.length === 0 || /\s/.test(hostHeader)) {
    return new AgentSdkError('ERR_POLICY_DENIED', 'Invalid Host header');
  }

  const normalizedHost = hostHeader.toLowerCase();
  const isAllowed = allowedHosts.some((allowed) => allowed.toLowerCase() === normalizedHost);
  if (!isAllowed) {
    return new AgentSdkError('ERR_POLICY_DENIED', 'Host header is not allowlisted');
  }

  return null;
}

export function extractBearerToken(req: IncomingMessage): string | null {
  const authCount = countRawHeader(req.rawHeaders, 'authorization');
  if (authCount !== 1) {
    return null;
  }

  const authHeader = req.headers.authorization;
  if (typeof authHeader !== 'string') {
    return null;
  }

  const match = BEARER_HEADER_REGEX.exec(authHeader.trim());
  const token = match?.[1];
  if (token === undefined || token.length === 0) {
    return null;
  }

  return token;
}

export async function readJsonBodyWithLimit(
  req: IncomingMessage,
  maxBytes: number = DEFAULT_DOMAIN_MCP_MAX_BODY_BYTES,
): Promise<unknown> {
  const contentLengthHeader = req.headers['content-length'];
  if (typeof contentLengthHeader === 'string' && contentLengthHeader.trim() !== '') {
    const trimmed = contentLengthHeader.trim();
    if (!/^\d+$/.test(trimmed)) {
      throw new AgentSdkError('ERR_VALIDATION', 'Invalid Content-Length header');
    }
    const declaredLength = Number(trimmed);
    if (!Number.isSafeInteger(declaredLength) || declaredLength > maxBytes) {
      throw new AgentSdkError(
        'ERR_PAYLOAD_TOO_LARGE',
        `Request body exceeds maximum allowed size of ${maxBytes} bytes`,
        { details: { maxBytes } },
      );
    }
  }

  const chunks: Buffer[] = [];
  let totalBytes = 0;

  await new Promise<void>((resolve, reject) => {
    let settled = false;

    const fail = (err: Error): void => {
      if (settled) {
        return;
      }
      settled = true;
      req.removeListener('data', onData);
      req.removeListener('end', onEnd);
      req.removeListener('error', onError);
      req.removeListener('aborted', onAborted);
      reject(err);
    };

    const onData = (chunk: Buffer | string): void => {
      if (settled) {
        return;
      }
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8');
      totalBytes += buf.byteLength;
      if (totalBytes > maxBytes) {
        req.pause();
        fail(
          new AgentSdkError(
            'ERR_PAYLOAD_TOO_LARGE',
            `Request body exceeds maximum allowed size of ${maxBytes} bytes`,
            { details: { maxBytes } },
          ),
        );
        return;
      }
      chunks.push(buf);
    };

    const onEnd = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      resolve();
    };

    const onError = (): void => {
      fail(new AgentSdkError('ERR_VALIDATION', 'Failed to read HTTP request body'));
    };

    const onAborted = (): void => {
      fail(new AgentSdkError('ERR_VALIDATION', 'HTTP request aborted while reading body'));
    };

    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
    req.on('aborted', onAborted);
  });

  if (totalBytes === 0) {
    throw new AgentSdkError('ERR_VALIDATION', 'Request body must not be empty');
  }

  const rawText = Buffer.concat(chunks, totalBytes).toString('utf8');
  try {
    return JSON.parse(rawText) as unknown;
  } catch {
    throw new AgentSdkError('ERR_VALIDATION', 'Invalid JSON request body');
  }
}

function writeJsonResponse(
  res: ServerResponse,
  statusCode: number,
  body: unknown,
  extraHeaders?: Readonly<Record<string, string>>,
): void {
  if (res.headersSent || res.writableEnded) {
    return;
  }
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(payload);
}

function writeErrorEnvelope(
  res: ServerResponse,
  error: AgentSdkError,
  extraHeaders?: Readonly<Record<string, string>>,
): void {
  writeJsonResponse(res, error.httpStatus, error.toEnvelope(), extraHeaders);
}

function formatToolError(error: AgentSdkError): CallToolResult {
  return {
    isError: true,
    content: [
      {
        type: 'text',
        text: JSON.stringify(error.toEnvelope()),
      },
    ],
  };
}

function formatZodValidationError(toolName: string, error: z.ZodError): AgentSdkError {
  const issues = error.issues.slice(0, 10).map((issue) => ({
    path: issue.path.map(String).join('.'),
    code: issue.code,
    message: issue.message,
  }));
  const summary = issues
    .map((issue) => (issue.path.length > 0 ? `${issue.path}: ${issue.message}` : issue.message))
    .join('; ');

  return new AgentSdkError(
    'ERR_VALIDATION',
    summary.length > 0
      ? `Invalid arguments for tool ${toolName}: ${summary}`
      : `Invalid arguments for tool ${toolName}`,
    { details: { tool: toolName, issues } },
  );
}

function combineAbortSignals(
  first: AbortSignal | undefined,
  second: AbortSignal | undefined,
): AbortSignal | undefined {
  if (first !== undefined && second !== undefined) {
    return AbortSignal.any([first, second]);
  }
  return first ?? second;
}

export function createAgentLogger(
  name: string,
  level: string = process.env.LOG_LEVEL ?? 'info',
): Logger {
  return pino({
    name,
    level,
    redact: {
      paths: [
        'authorization',
        'req.headers.authorization',
        'headers.authorization',
        'token',
        'bearerToken',
        'secret',
        'contentBase64',
      ],
      censor: '[REDACTED]',
    },
  });
}

// ============================================================================
// Tool & Token Configuration Contracts
// ============================================================================

export interface DomainMcpTokenConfig {
  readonly token?: string;
  readonly tokenFile?: string;
  readonly allowInsecureTokenFilePermissions?: boolean;
  readonly principal: string;
  readonly scopes: readonly DomainMcpScope[];
}

interface ResolvedTokenEntry {
  readonly tokenHash: Buffer;
  readonly principal: string;
  readonly scopes: readonly DomainMcpScope[];
}

export interface DomainMcpToolContext {
  readonly principal: string;
  readonly scopes: readonly DomainMcpScope[];
  readonly signal?: AbortSignal;
}

export interface DomainMcpToolDefinition<
  TInput extends z.ZodObject<z.ZodRawShape>,
  TOutput extends z.ZodObject<z.ZodRawShape>,
> {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly requiredScope: DomainMcpScope;
  readonly inputSchema: TInput;
  readonly outputSchema: TOutput;
  readonly annotations?: ToolAnnotations;
  readonly handler: (
    input: z.infer<TInput>,
    context: DomainMcpToolContext,
  ) => Promise<z.infer<TOutput>> | z.infer<TOutput>;
}

export interface RegisteredDomainMcpTool {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly requiredScope: DomainMcpScope;
  readonly inputSchema: z.ZodObject<z.ZodRawShape>;
  readonly outputSchema: z.ZodObject<z.ZodRawShape>;
  readonly annotations?: ToolAnnotations;
  readonly execute: (
    rawArgs: unknown,
    context: DomainMcpToolContext,
  ) => Promise<Record<string, unknown>>;
}

export function defineDomainTool<
  TInput extends z.ZodObject<z.ZodRawShape>,
  TOutput extends z.ZodObject<z.ZodRawShape>,
>(def: DomainMcpToolDefinition<TInput, TOutput>): RegisteredDomainMcpTool {
  assertAllowedDomainToolName(def.name);
  const validatedScope = assertValidDomainMcpScope(def.requiredScope);

  return {
    name: def.name,
    title: def.title,
    description: def.description,
    requiredScope: validatedScope,
    inputSchema: def.inputSchema,
    outputSchema: def.outputSchema,
    ...(def.annotations !== undefined ? { annotations: def.annotations } : {}),
    async execute(rawArgs, context): Promise<Record<string, unknown>> {
      const parsedInput = def.inputSchema.safeParse(rawArgs);
      if (!parsedInput.success) {
        throw formatZodValidationError(def.name, parsedInput.error);
      }

      const rawOutput = await def.handler(parsedInput.data, context);
      const parsedOutput = def.outputSchema.safeParse(rawOutput);
      if (!parsedOutput.success) {
        throw new AgentSdkError(
          'ERR_VALIDATION',
          `Tool ${def.name} response failed strict output schema validation`,
          { details: { tool: def.name } },
        );
      }

      return parsedOutput.data;
    },
  };
}

export interface DomainMcpHealthInfo {
  readonly ok: boolean;
  readonly agentId: string;
  readonly ready: boolean;
  readonly [key: string]: unknown;
}

export interface DomainMcpServerOptions {
  readonly agentId: string;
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
  readonly store?: AgentStore;
  readonly scheduler?: AgentScheduler;
  readonly registerScheduleStatusTool?: boolean;
  readonly getHealthStatus?: () => Record<string, unknown>;
  readonly logger?: Logger;
}

export interface DomainMcpServer {
  readonly server: http.Server;
  start(): Promise<{ readonly host: string; readonly port: number; readonly url: string }>;
  stop(): Promise<void>;
  getAllowedHosts(): readonly string[];
  listRegisteredToolNames(): readonly string[];
}

function resolveTokenEntries(tokens: readonly DomainMcpTokenConfig[]): ResolvedTokenEntry[] {
  if (tokens.length === 0) {
    throw new AgentSdkError('ERR_VALIDATION', 'At least one MCP bearer token entry must be configured');
  }

  return tokens.map((entry, idx) => {
    const principal = entry.principal.trim();
    if (principal.length === 0) {
      throw new AgentSdkError('ERR_VALIDATION', `Token entry #${idx} must have a non-empty principal`);
    }

    if (entry.scopes.length === 0) {
      throw new AgentSdkError(
        'ERR_FORBIDDEN_SCOPE',
        `Token entry for principal '${principal}' must specify at least one valid scope`,
      );
    }

    const validatedScopes: DomainMcpScope[] = [];
    for (const rawScope of entry.scopes) {
      const scope = assertValidDomainMcpScope(rawScope);
      if (!validatedScopes.includes(scope)) {
        validatedScopes.push(scope);
      }
    }

    let rawToken: string;
    if (typeof entry.token === 'string' && entry.token.trim().length > 0) {
      rawToken = entry.token.trim();
    } else if (typeof entry.tokenFile === 'string' && entry.tokenFile.trim().length > 0) {
      rawToken = readSecretFile(entry.tokenFile, {
        ...(entry.allowInsecureTokenFilePermissions !== undefined
          ? { allowInsecurePermissions: entry.allowInsecureTokenFilePermissions }
          : {}),
      });
    } else {
      throw new AgentSdkError(
        'ERR_SECRET_INVALID',
        `Token entry for principal '${principal}' must provide either non-empty 'token' or 'tokenFile'`,
      );
    }

    return {
      tokenHash: sha256Digest(rawToken),
      principal,
      scopes: Object.freeze(validatedScopes),
    };
  });
}

function authenticateBearerToken(
  presentedToken: string,
  entries: readonly ResolvedTokenEntry[],
): ResolvedTokenEntry | null {
  const presentedHash = sha256Digest(presentedToken);
  let matched: ResolvedTokenEntry | null = null;
  for (const entry of entries) {
    if (constantTimeHashEqual(presentedHash, entry.tokenHash)) {
      matched = entry;
    }
  }
  return matched;
}

const EmptyStrictInputSchema = z.strictObject({});

function createAutoScheduleStatusTool(
  agentId: string,
  store: AgentStore | undefined,
  scheduler: AgentScheduler | undefined,
): RegisteredDomainMcpTool {
  return defineDomainTool({
    name: 'schedule_status',
    title: 'Schedule & Outbox Status',
    description:
      'Inspect per-schedule last run, next IANA calendar slot, expired run counts, recent condition monitors, and blocked mandate or cursor gap alerts.',
    requiredScope: 'read',
    inputSchema: EmptyStrictInputSchema,
    outputSchema: ScheduleStatusOutputSchema,
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    handler: () => {
      if (scheduler !== undefined) {
        return scheduler.getScheduleStatus();
      }
      if (store !== undefined) {
        return buildScheduleStatusFromStore(agentId, store, [], Date.now());
      }
      throw new AgentSdkError(
        'ERR_INTERNAL',
        'schedule_status invoked without attached store or scheduler',
      );
    },
  });
}

export function createDomainMcpServer(options: DomainMcpServerOptions): DomainMcpServer {
  const agentId = options.agentId.trim();
  if (agentId.length === 0) {
    throw new AgentSdkError('ERR_VALIDATION', 'DomainMcpServer agentId must be non-empty');
  }

  const version = options.version ?? '0.1.0';
  // Enforce loopback-only binding fail-closed at startup (opt-in container bridge bind via option or env).
  const allowContainerBind =
    options.allowContainerBind ?? process.env.WA_SDK_ALLOW_CONTAINER_BIND === 'true';
  const listenHost = assertLoopbackBindHost(options.listenHost ?? DEFAULT_DOMAIN_MCP_HOST, {
    allowContainerBind,
  });
  const listenPort = options.listenPort;
  const mcpPath = options.mcpPath ?? DEFAULT_DOMAIN_MCP_PATH;
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_DOMAIN_MCP_MAX_BODY_BYTES;
  const enableJsonResponse = options.enableJsonResponse ?? true;
  const logger = options.logger ?? createAgentLogger(`${agentId}-mcp`, 'silent');

  // Hard startup validation of all tokens & scopes (I1/I4).
  const resolvedTokens = resolveTokenEntries(options.tokens);

  // Hard startup validation of all tools (I1/I4).
  const toolMap = new Map<string, RegisteredDomainMcpTool>();
  const registerToolChecked = (tool: RegisteredDomainMcpTool): void => {
    assertAllowedDomainToolName(tool.name);
    assertValidDomainMcpScope(tool.requiredScope);
    if (toolMap.has(tool.name)) {
      throw new AgentSdkError('ERR_VALIDATION', `Duplicate domain MCP tool name: '${tool.name}'`);
    }
    toolMap.set(tool.name, tool);
  };

  for (const tool of options.tools) {
    registerToolChecked(tool);
  }

  const shouldRegisterScheduleStatus =
    options.registerScheduleStatusTool !== false &&
    (options.scheduler !== undefined || options.store !== undefined);
  if (shouldRegisterScheduleStatus && !toolMap.has('schedule_status')) {
    registerToolChecked(createAutoScheduleStatusTool(agentId, options.store, options.scheduler));
  }

  let effectiveAllowedHosts: readonly string[] =
    options.allowedHosts !== undefined
      ? Object.freeze([...options.allowedHosts])
      : buildDefaultAllowedHosts(listenPort, options.extraAllowedHosts);

  const createPerRequestMcpServer = (
    authEntry: ResolvedTokenEntry,
    requestAbortSignal: AbortSignal,
  ): McpServer => {
    const mcpServer = new McpServer(
      {
        name: agentId,
        version,
      },
      {
        capabilities: {
          tools: {},
        },
      },
    );

    const callerScopeSet = new Set<DomainMcpScope>(authEntry.scopes);

    // Register ONLY tools authorized by caller's scopes so `tools/list` is strictly scope-filtered.
    for (const tool of toolMap.values()) {
      if (!callerScopeSet.has(tool.requiredScope)) {
        continue;
      }
      mcpServer.registerTool(
        tool.name,
        {
          title: tool.title,
          description: tool.description,
          inputSchema: tool.inputSchema,
          outputSchema: tool.outputSchema,
          ...(tool.annotations !== undefined ? { annotations: tool.annotations } : {}),
        },
        () =>
          formatToolError(
            new AgentSdkError(
              'ERR_VALIDATION',
              `Tool ${tool.name} must be invoked via CallTool handler`,
            ),
          ),
      );
    }

    // Install fail-closed CallTool handler enforcing scope & strict input/output validation.
    mcpServer.server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
      const toolName = request.params.name;
      const tool = toolMap.get(toolName);
      if (tool === undefined) {
        return formatToolError(
          new AgentSdkError('ERR_VALIDATION', `Unknown tool: ${toolName}`, {
            details: { tool: toolName },
          }),
        );
      }

      if (!callerScopeSet.has(tool.requiredScope)) {
        return formatToolError(
          new AgentSdkError(
            'ERR_POLICY_DENIED',
            `Principal '${authEntry.principal}' lacks required scope '${tool.requiredScope}' for tool '${toolName}'`,
            { details: { tool: toolName, requiredScope: tool.requiredScope } },
          ),
        );
      }

      const rawArgs: unknown = request.params.arguments ?? {};
      const combinedSignal = combineAbortSignals(extra.signal, requestAbortSignal);

      try {
        const validatedOutput = await tool.execute(rawArgs, {
          principal: authEntry.principal,
          scopes: authEntry.scopes,
          ...(combinedSignal !== undefined ? { signal: combinedSignal } : {}),
        });
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(validatedOutput),
            },
          ],
          structuredContent: validatedOutput,
        };
      } catch (err: unknown) {
        if (isAgentSdkError(err)) {
          return formatToolError(err);
        }
        if (combinedSignal?.aborted === true) {
          return formatToolError(
            new AgentSdkError('ERR_TRANSPORT_DISCONNECTED', 'Request aborted by client'),
          );
        }
        logger.error(
          {
            event: 'domain_mcp_tool_error',
            agentId,
            tool: toolName,
            principal: authEntry.principal,
            error: err instanceof Error ? err.message : String(err),
          },
          'Domain MCP tool handler failed unexpectedly',
        );
        return formatToolError(new AgentSdkError('ERR_INTERNAL', 'Tool execution failed'));
      }
    });

    return mcpServer;
  };

  const handleRequest = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    // 1. Pre-SDK Host & Origin security middleware runs on EVERY request.
    const hostOriginError = validateHostAndOrigin(req, effectiveAllowedHosts);
    if (hostOriginError !== null) {
      logger.warn({ event: 'mcp_host_origin_rejected', path: req.url }, hostOriginError.message);
      writeErrorEnvelope(res, hostOriginError);
      return;
    }

    let pathname: string;
    try {
      pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    } catch {
      writeErrorEnvelope(res, new AgentSdkError('ERR_VALIDATION', 'Malformed request URL'));
      return;
    }

    // 2. /healthz endpoint on allowlisted Host without Origin.
    if (pathname === '/healthz') {
      if (req.method !== 'GET') {
        writeJsonResponse(
          res,
          405,
          { code: 'ERR_VALIDATION', message: 'Method not allowed', retryable: false },
          { Allow: 'GET' },
        );
        return;
      }
      const extraHealth = options.getHealthStatus?.() ?? {};
      writeJsonResponse(res, 200, {
        ok: true,
        agentId,
        ready: true,
        ...extraHealth,
      });
      return;
    }

    if (pathname !== mcpPath) {
      writeErrorEnvelope(res, new AgentSdkError('ERR_NOT_FOUND', 'Endpoint not found'));
      return;
    }

    // 3. Per-request Authorization: Bearer <token> using constant-time SHA-256 comparison.
    const presentedToken = extractBearerToken(req);
    if (presentedToken === null) {
      writeErrorEnvelope(
        res,
        new AgentSdkError('ERR_UNAUTHORIZED', 'Missing or malformed Authorization Bearer token'),
        { 'WWW-Authenticate': 'Bearer' },
      );
      return;
    }

    const authEntry = authenticateBearerToken(presentedToken, resolvedTokens);
    if (authEntry === null) {
      writeErrorEnvelope(
        res,
        new AgentSdkError('ERR_UNAUTHORIZED', 'Invalid Authorization Bearer token'),
        { 'WWW-Authenticate': 'Bearer' },
      );
      return;
    }

    // Stateless Streamable HTTP endpoint accepts POST only.
    if (req.method !== 'POST') {
      writeJsonResponse(
        res,
        405,
        {
          jsonrpc: '2.0',
          error: {
            code: -32000,
            message: 'Method not allowed; stateless MCP endpoint accepts POST only',
          },
          id: null,
        },
        { Allow: 'POST' },
      );
      return;
    }

    const requestAbortController = new AbortController();
    const onClientAbort = (): void => {
      if (!res.writableEnded && !requestAbortController.signal.aborted) {
        requestAbortController.abort();
      }
    };
    res.on('close', onClientAbort);
    req.on('aborted', onClientAbort);

    try {
      // 4. Custom JSON body size cap BEFORE delegating parsedBody to SDK transport.
      let parsedBody: unknown;
      try {
        parsedBody = await readJsonBodyWithLimit(req, maxBodyBytes);
      } catch (err: unknown) {
        if (isAgentSdkError(err)) {
          const headers = err.httpStatus === 413 ? { Connection: 'close' } : undefined;
          writeErrorEnvelope(res, err, headers);
          return;
        }
        writeErrorEnvelope(res, new AgentSdkError('ERR_VALIDATION', 'Invalid request body'));
        return;
      }

      // 5. Fresh per-request McpServer + stateless StreamableHTTPServerTransport.
      const mcpServer = createPerRequestMcpServer(authEntry, requestAbortController.signal);
      const transportOptions: {
        sessionIdGenerator: undefined;
        enableJsonResponse: boolean;
        enableDnsRebindingProtection: boolean;
        allowedHosts: string[];
        allowedOrigins: string[];
      } = {
        sessionIdGenerator: undefined,
        enableJsonResponse,
        enableDnsRebindingProtection: true,
        allowedHosts: [...effectiveAllowedHosts],
        allowedOrigins: [],
      };
      const transport = new StreamableHTTPServerTransport(transportOptions);

      await mcpServer.connect(transport);
      try {
        await transport.handleRequest(req, res, parsedBody);
      } finally {
        await Promise.allSettled([transport.close(), mcpServer.close()]);
      }
    } finally {
      res.removeListener('close', onClientAbort);
      req.removeListener('aborted', onClientAbort);
    }
  };

  const server = http.createServer((req, res) => {
    void handleRequest(req, res).catch((err: unknown) => {
      logger.error(
        {
          event: 'mcp_unhandled_request_error',
          agentId,
          message: err instanceof Error ? err.message : 'unknown',
        },
        'Unhandled Domain MCP HTTP error',
      );
      writeErrorEnvelope(res, new AgentSdkError('ERR_INTERNAL', 'Internal MCP server error'));
    });
  });

  server.requestTimeout = 30_000;
  server.headersTimeout = 15_000;

  return {
    server,
    getAllowedHosts(): readonly string[] {
      return effectiveAllowedHosts;
    },
    listRegisteredToolNames(): readonly string[] {
      return Object.freeze([...toolMap.keys()]);
    },
    async start(): Promise<{ readonly host: string; readonly port: number; readonly url: string }> {
      await new Promise<void>((resolve, reject) => {
        const onError = (err: Error): void => {
          server.removeListener('listening', onListening);
          reject(err);
        };
        const onListening = (): void => {
          server.removeListener('error', onError);
          resolve();
        };
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(listenPort, listenHost);
      });

      const addr = server.address() as AddressInfo | null;
      const actualPort = addr?.port ?? listenPort;
      if (options.allowedHosts === undefined) {
        effectiveAllowedHosts = buildDefaultAllowedHosts(actualPort, options.extraAllowedHosts);
      }

      const displayHost = listenHost === '::1' ? '[::1]' : listenHost;
      const url = `http://${displayHost}:${actualPort}${mcpPath}`;
      logger.info({ event: 'domain_mcp_server_started', agentId, host: listenHost, port: actualPort, mcpPath });
      return { host: listenHost, port: actualPort, url };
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
