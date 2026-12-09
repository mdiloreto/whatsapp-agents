import type { z } from 'zod';
import type { ScheduleStatusOutput } from './scheduler.js';
import { readSecretFile } from './security.js';
import { AgentSdkError, AgentSdkErrorEnvelopeSchema, isAgentSdkError } from './types.js';

export const CLI_EXIT_OK = 0;
export const CLI_EXIT_USAGE = 2;
export const CLI_EXIT_UNREACHABLE = 3;
export const DEFAULT_DOMAIN_MCP_CLI_TIMEOUT_MS = 10_000;

interface JsonRpcResponse {
  readonly id?: unknown;
  readonly result?: unknown;
  readonly error?: {
    readonly code?: unknown;
    readonly message?: unknown;
    readonly data?: unknown;
  };
}

interface McpContentItemLike {
  readonly type?: unknown;
  readonly text?: unknown;
}

interface McpCallResultLike {
  readonly isError?: unknown;
  readonly content?: unknown;
  readonly structuredContent?: unknown;
}

export interface ResolveMcpCliTokenOptions {
  readonly tokenFileEnvVar: string;
  readonly tokenEnvVar: string;
  readonly allowInsecureEnvVar?: string;
}

export interface CallDomainMcpToolOptions<TOutput> {
  readonly url: string;
  readonly token: string;
  readonly toolName: string;
  readonly args: Record<string, unknown>;
  readonly outputSchema: z.ZodType<TOutput>;
  readonly serverLabel?: string;
  readonly fetchFn?: typeof fetch;
  readonly timeoutMs?: number;
}

export function validateLoopbackMcpUrl(rawUrl: string, envVarName = 'MCP_URL'): string {
  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new AgentSdkError('ERR_INVALID_URL', `Invalid ${envVarName}: '${rawUrl}'`);
  }

  if (parsed.protocol !== 'http:') {
    throw new AgentSdkError('ERR_INVALID_URL', `${envVarName} must use http:// on loopback`);
  }

  const host = parsed.hostname.toLowerCase();
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '[::1]') {
    throw new AgentSdkError(
      'ERR_INVALID_URL',
      `${envVarName} must target 127.0.0.1 or localhost (got '${parsed.hostname}')`,
    );
  }

  if (parsed.username.length > 0 || parsed.password.length > 0) {
    throw new AgentSdkError(
      'ERR_INVALID_URL',
      `${envVarName} must not contain embedded credentials`,
    );
  }

  return parsed.toString();
}

export function resolveMcpCliToken(
  env: Readonly<Record<string, string | undefined>>,
  options: ResolveMcpCliTokenOptions,
): string {
  const tokenFile = env[options.tokenFileEnvVar]?.trim();
  if (tokenFile !== undefined && tokenFile.length > 0) {
    const allowInsecure =
      options.allowInsecureEnvVar !== undefined &&
      env[options.allowInsecureEnvVar]?.trim().toLowerCase() === 'true';
    return readSecretFile(tokenFile, { allowInsecurePermissions: allowInsecure });
  }

  const inlineToken = env[options.tokenEnvVar]?.trim();
  if (inlineToken !== undefined && inlineToken.length > 0) {
    return inlineToken;
  }

  throw new AgentSdkError(
    'ERR_UNAUTHORIZED',
    `Missing ${options.tokenFileEnvVar} or ${options.tokenEnvVar} environment variable`,
  );
}

function parseSseOrJson(
  rawBody: string,
  contentType: string,
  serverLabel: string,
): JsonRpcResponse {
  if (contentType.toLowerCase().includes('text/event-stream')) {
    const blocks = rawBody.replace(/\r\n/g, '\n').split('\n\n');
    for (const block of blocks) {
      const dataLines: string[] = [];
      for (const line of block.split('\n')) {
        if (line.startsWith('data:')) {
          const rest = line.slice(5);
          dataLines.push(rest.startsWith(' ') ? rest.slice(1) : rest);
        }
      }
      const payload = dataLines.join('\n').trim();
      if (payload.length === 0 || payload === '[DONE]') {
        continue;
      }
      try {
        const parsed: unknown = JSON.parse(payload);
        if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
          const envelope = parsed as JsonRpcResponse;
          if (envelope.result !== undefined || envelope.error !== undefined) {
            return envelope;
          }
        }
      } catch {
        // Ignore non-JSON SSE keepalive/control frames.
      }
    }
    throw new AgentSdkError('ERR_GATEWAY_PROTOCOL', `Empty SSE response from ${serverLabel}`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    throw new AgentSdkError('ERR_GATEWAY_PROTOCOL', `Invalid JSON response from ${serverLabel}`);
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new AgentSdkError(
      'ERR_GATEWAY_PROTOCOL',
      `Expected JSON-RPC object from ${serverLabel}`,
    );
  }
  return parsed;
}

export async function callDomainMcpTool<TOutput>(
  options: CallDomainMcpToolOptions<TOutput>,
): Promise<TOutput> {
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_DOMAIN_MCP_CLI_TIMEOUT_MS;
  const serverLabel = options.serverLabel ?? 'Domain MCP server';

  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, timeoutMs);

  try {
    let response: Response;
    let rawBody: string;
    try {
      response = await fetchFn(options.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          Authorization: `Bearer ${options.token}`,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: options.toolName,
            arguments: options.args,
          },
        }),
        redirect: 'error',
        signal: controller.signal,
      });
      rawBody = await response.text();
    } catch (err: unknown) {
      throw new AgentSdkError('ERR_TRANSPORT_DISCONNECTED', `${serverLabel} is unreachable`, {
        cause: err,
      });
    }

    const contentType = response.headers.get('content-type') ?? '';

    if (!response.ok) {
      try {
        const parsed: unknown = JSON.parse(rawBody);
        const envParsed = AgentSdkErrorEnvelopeSchema.safeParse(parsed);
        if (envParsed.success) {
          throw new AgentSdkError(envParsed.data.code, envParsed.data.message, {
            httpStatus: response.status,
            retryable: envParsed.data.retryable,
            ...(envParsed.data.details !== undefined ? { details: envParsed.data.details } : {}),
          });
        }
      } catch (err: unknown) {
        if (isAgentSdkError(err)) {
          throw err;
        }
      }

      const code =
        response.status === 401
          ? 'ERR_UNAUTHORIZED'
          : response.status === 403
            ? 'ERR_POLICY_DENIED'
            : 'ERR_TRANSPORT_DISCONNECTED';
      throw new AgentSdkError(code, `${serverLabel} returned HTTP ${response.status}`, {
        httpStatus: response.status,
      });
    }

    const rpc = parseSseOrJson(rawBody, contentType, serverLabel);
    if (rpc.error !== undefined) {
      const msg =
        typeof rpc.error.message === 'string' && rpc.error.message.length > 0
          ? rpc.error.message
          : `${serverLabel} JSON-RPC error`;
      throw new AgentSdkError('ERR_GATEWAY_PROTOCOL', msg);
    }

    if (typeof rpc.result !== 'object' || rpc.result === null || Array.isArray(rpc.result)) {
      throw new AgentSdkError(
        'ERR_GATEWAY_PROTOCOL',
        `${serverLabel} tool returned non-object result`,
      );
    }

    const result = rpc.result as McpCallResultLike;
    const contentItems = Array.isArray(result.content)
      ? (result.content as readonly McpContentItemLike[])
      : undefined;
    const firstText = contentItems?.find(
      (item): item is { readonly type: 'text'; readonly text: string } =>
        item.type === 'text' && typeof item.text === 'string',
    );

    if (result.isError === true) {
      if (firstText !== undefined) {
        try {
          const parsedErr: unknown = JSON.parse(firstText.text);
          const envParsed = AgentSdkErrorEnvelopeSchema.safeParse(parsedErr);
          if (envParsed.success) {
            throw new AgentSdkError(envParsed.data.code, envParsed.data.message, {
              retryable: envParsed.data.retryable,
              ...(envParsed.data.details !== undefined ? { details: envParsed.data.details } : {}),
            });
          }
        } catch (err: unknown) {
          if (isAgentSdkError(err)) {
            throw err;
          }
        }
        throw new AgentSdkError('ERR_GATEWAY_PROTOCOL', firstText.text);
      }
      throw new AgentSdkError('ERR_GATEWAY_PROTOCOL', `${serverLabel} tool returned an unknown error`);
    }

    let payload: unknown;
    if (result.structuredContent !== undefined) {
      payload = result.structuredContent;
    } else if (firstText !== undefined) {
      try {
        payload = JSON.parse(firstText.text);
      } catch {
        throw new AgentSdkError('ERR_GATEWAY_PROTOCOL', `${serverLabel} tool returned invalid JSON`);
      }
    } else {
      throw new AgentSdkError('ERR_GATEWAY_PROTOCOL', `${serverLabel} tool returned empty content`);
    }

    const validated = options.outputSchema.safeParse(payload);
    if (!validated.success) {
      throw new AgentSdkError(
        'ERR_GATEWAY_PROTOCOL',
        `${serverLabel} response failed schema validation`,
      );
    }
    return validated.data;
  } finally {
    clearTimeout(timer);
  }
}

export function collapseSingleLine(text: string): string {
  return text.replace(/\p{Cf}/gu, '').replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, ' ').trim();
}

export function formatScheduleStatusText(status: ScheduleStatusOutput): string {
  const lines: string[] = [
    `Agent: ${status.agentId}`,
    `Checked: ${status.checkedAt}`,
    `Alerts: blockedMandates=${status.alerts.blockedMandateCount} cursorExpired=${status.alerts.cursorExpired} pendingOutbox=${status.alerts.pendingOutboxCount}`,
  ];

  if (status.schedules.length === 0) {
    lines.push('Schedules: (none)');
  } else {
    lines.push('Schedules:');
    for (const s of status.schedules) {
      const last =
        s.lastRun !== null
          ? `${s.lastRun.status} @ ${s.lastRun.slotIso}`
          : 'never';
      lines.push(
        `  - ${s.id} (${s.tz}): next=${s.nextSlotIso} | last=${last} | queued=${s.queuedRunCount} skipped=${s.skippedRunCount} expired=${s.expiredRunCount} err=${s.errorRunCount}`,
      );
    }
  }

  if (status.recentConditionMonitors.length > 0) {
    lines.push('Condition monitors:');
    for (const m of status.recentConditionMonitors) {
      lines.push(`  - ${m.monitorId}: ${m.status} (${m.incidentKey}) @ ${m.recordedAt}`);
    }
  }

  return lines.join('\n');
}
