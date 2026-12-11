import fs from 'node:fs';
import { z } from 'zod';
import { assertLoopbackUrl, ControlCenterError } from './security.js';

export const DomainMcpTargetSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  url: z.string().min(1),
  readToken: z.string().min(1).optional(),
  readTokenFile: z.string().min(1).optional(),
});

export type DomainMcpTargetConfig = z.infer<typeof DomainMcpTargetSchema>;

export interface DomainMcpToolSummary {
  readonly name: string;
  readonly description?: string;
  readonly readOnlyHint: boolean;
}

export interface DomainAgentOverviewEntry {
  readonly id: string;
  readonly name: string;
  readonly url: string;
  readonly status: 'ok' | 'offline' | 'error';
  readonly error?: string;
  readonly tools: readonly DomainMcpToolSummary[];
  readonly scheduleStatus?: unknown;
  readonly summaries: Readonly<Record<string, unknown>>;
}

export interface DomainAgentsOverviewResult {
  readonly queriedAt: string;
  readonly readOnlyEnforced: true;
  readonly agents: readonly DomainAgentOverviewEntry[];
}

const FORBIDDEN_WRITE_TOOL_PATTERN =
  /(?:propose|notify|send|confirm|cancel|delete|remove|write|create|update|approve|reject|mutate|apply|exec)/i;

const SAFE_SUMMARY_TOOL_PATTERN =
  /(?:schedule_status|status|overview|summary|savings|cases|claims|inbox|health|metrics|stats)$/i;

interface JsonRpcResponse {
  readonly result?: unknown;
  readonly error?: { readonly code?: number; readonly message?: string };
}

function parseSseOrJsonRpc(contentType: string, rawText: string): JsonRpcResponse {
  if (contentType.includes('text/event-stream')) {
    const lines = rawText.split(/\r?\n/);
    const dataPayloads: string[] = [];
    for (const line of lines) {
      if (line.startsWith('data:')) {
        const piece = line.slice(5).trim();
        if (piece.length > 0 && piece !== '[DONE]') {
          dataPayloads.push(piece);
        }
      }
    }
    const lastPayload = dataPayloads[dataPayloads.length - 1];
    if (lastPayload !== undefined) {
      return JSON.parse(lastPayload) as JsonRpcResponse;
    }
    throw new Error('Empty SSE stream from Domain MCP endpoint');
  }

  return JSON.parse(rawText) as JsonRpcResponse;
}

function resolveReadToken(target: DomainMcpTargetConfig): string | null {
  if (target.readToken !== undefined && target.readToken.trim().length > 0) {
    return target.readToken.trim();
  }
  if (target.readTokenFile !== undefined && target.readTokenFile.trim().length > 0) {
    const text = fs.readFileSync(target.readTokenFile.trim(), 'utf8').trim();
    return text.length > 0 ? text : null;
  }
  return null;
}

async function callDomainMcpRpc(
  url: string,
  bearerToken: string | null,
  method: string,
  params: Record<string, unknown>,
  id: number,
  timeoutMs: number,
  sessionId?: string,
): Promise<{ rpc: JsonRpcResponse; sessionId?: string }> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
  };
  // Never send an Origin header to hardened loopback Domain MCP servers.
  if (bearerToken !== null) {
    headers.authorization = `Bearer ${bearerToken}`;
  }
  if (sessionId !== undefined && sessionId.length > 0) {
    headers['mcp-session-id'] = sessionId;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, timeoutMs);

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id,
        method,
        params,
      }),
      signal: controller.signal,
    });

    const text = await res.text();
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} from Domain MCP`);
    }

    const nextSessionId = res.headers.get('mcp-session-id') ?? sessionId;
    const rpc = parseSseOrJsonRpc(res.headers.get('content-type') ?? '', text);
    return {
      rpc,
      ...(nextSessionId !== undefined ? { sessionId: nextSessionId } : {}),
    };
  } finally {
    clearTimeout(timer);
  }
}

function isSafeReadOnlyTool(tool: {
  readonly name: string;
  readonly annotations?: { readonly readOnlyHint?: boolean; readonly destructiveHint?: boolean };
}): boolean {
  if (FORBIDDEN_WRITE_TOOL_PATTERN.test(tool.name)) {
    return false;
  }
  if (tool.annotations?.destructiveHint === true) {
    return false;
  }
  if (tool.annotations?.readOnlyHint === true) {
    return true;
  }
  return SAFE_SUMMARY_TOOL_PATTERN.test(tool.name);
}

function extractToolPayload(rpcResult: unknown): unknown {
  if (typeof rpcResult !== 'object' || rpcResult === null) {
    return rpcResult;
  }
  const record = rpcResult as {
    structuredContent?: unknown;
    content?: unknown;
  };
  if (record.structuredContent !== undefined) {
    return record.structuredContent;
  }
  if (Array.isArray(record.content)) {
    for (const item of record.content as readonly unknown[]) {
      if (typeof item === 'object' && item !== null) {
        const entry = item as { type?: unknown; text?: unknown };
        if (entry.type === 'text' && typeof entry.text === 'string') {
          try {
            return JSON.parse(entry.text) as unknown;
          } catch {
            return { text: entry.text };
          }
        }
      }
    }
  }
  return rpcResult;
}

/**
 * Queries configured loopback Domain MCP servers strictly using read-only calls
 * (`tools/list`, `schedule_status`, and allowlisted read-only summary tools).
 */
export async function queryDomainMcpOverview(
  targets: readonly DomainMcpTargetConfig[],
  timeoutMs = 4_000,
): Promise<DomainAgentsOverviewResult> {
  const entries: DomainAgentOverviewEntry[] = [];

  for (const target of targets) {
    let validatedUrl: URL;
    try {
      validatedUrl = assertLoopbackUrl(target.url, `Domain MCP '${target.id}' URL`);
    } catch (err: unknown) {
      entries.push({
        id: target.id,
        name: target.name,
        url: target.url,
        status: 'error',
        error: err instanceof Error ? err.message : 'Invalid non-loopback URL',
        tools: [],
        summaries: {},
      });
      continue;
    }

    let token: string | null;
    try {
      token = resolveReadToken(target);
    } catch (err: unknown) {
      entries.push({
        id: target.id,
        name: target.name,
        url: validatedUrl.toString(),
        status: 'error',
        error: err instanceof Error ? err.message : 'Failed to load read-only token',
        tools: [],
        summaries: {},
      });
      continue;
    }

    try {
      const initRes = await callDomainMcpRpc(
        validatedUrl.toString(),
        token,
        'initialize',
        {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'whatsapp-agents-control-center', version: '0.1.0' },
        },
        1,
        timeoutMs,
      );

      const listRes = await callDomainMcpRpc(
        validatedUrl.toString(),
        token,
        'tools/list',
        {},
        2,
        timeoutMs,
        initRes.sessionId,
      );

      if (listRes.rpc.error) {
        throw new Error(listRes.rpc.error.message ?? 'tools/list error');
      }

      const rawTools =
        typeof listRes.rpc.result === 'object' &&
        listRes.rpc.result !== null &&
        Array.isArray((listRes.rpc.result as { tools?: unknown }).tools)
          ? ((listRes.rpc.result as { tools: unknown[] }).tools as {
              name?: unknown;
              description?: unknown;
              annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
            }[])
          : [];

      const safeTools: DomainMcpToolSummary[] = [];
      const summaries: Record<string, unknown> = {};
      let scheduleStatus: unknown = undefined;
      let nextId = 3;

      for (const rawTool of rawTools) {
        if (typeof rawTool.name !== 'string' || rawTool.name.length === 0) {
          continue;
        }
        const readOnly = isSafeReadOnlyTool({
          name: rawTool.name,
          ...(rawTool.annotations !== undefined ? { annotations: rawTool.annotations } : {}),
        });
        safeTools.push({
          name: rawTool.name,
          ...(typeof rawTool.description === 'string' ? { description: rawTool.description } : {}),
          readOnlyHint: readOnly,
        });

        if (!readOnly) {
          continue;
        }

        const isBillcutterReport = rawTool.name === 'billcutter_savings_report' && rawTool.annotations?.readOnlyHint === true;
        if (rawTool.name === 'schedule_status' || SAFE_SUMMARY_TOOL_PATTERN.test(rawTool.name) || isBillcutterReport) {
          try {
            const callRes = await callDomainMcpRpc(
              validatedUrl.toString(),
              token,
              'tools/call',
              { name: rawTool.name, arguments: {} },
              nextId,
              timeoutMs,
              listRes.sessionId ?? initRes.sessionId,
            );
            nextId += 1;
            if (!callRes.rpc.error) {
              const payload = extractToolPayload(callRes.rpc.result);
              if (rawTool.name === 'schedule_status') {
                scheduleStatus = payload;
              } else {
                summaries[rawTool.name] = payload;
              }
            }
          } catch {
            // Non-fatal: some summary tools may require arguments
          }
        }
      }

      entries.push({
        id: target.id,
        name: target.name,
        url: validatedUrl.toString(),
        status: 'ok',
        tools: safeTools,
        ...(scheduleStatus !== undefined ? { scheduleStatus } : {}),
        summaries,
      });
    } catch (err: unknown) {
      entries.push({
        id: target.id,
        name: target.name,
        url: validatedUrl.toString(),
        status: 'offline',
        error: err instanceof Error ? err.message : 'Domain MCP unreachable',
        tools: [],
        summaries: {},
      });
    }
  }

  return {
    queriedAt: new Date().toISOString(),
    readOnlyEnforced: true,
    agents: entries,
  };
}

export function parseDomainMcpTargetsEnv(rawJson: string | undefined): readonly DomainMcpTargetConfig[] {
  if (rawJson === undefined || rawJson.trim().length === 0) {
    return [];
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson) as unknown;
  } catch (cause: unknown) {
    throw new ControlCenterError(
      'ERR_VALIDATION',
      'CONTROL_CENTER_DOMAIN_MCPS must be a valid JSON array',
      { statusCode: 400, cause },
    );
  }
  const validated = z.array(DomainMcpTargetSchema).safeParse(parsed);
  if (!validated.success) {
    throw new ControlCenterError(
      'ERR_VALIDATION',
      `Invalid CONTROL_CENTER_DOMAIN_MCPS entry: ${validated.error.message}`,
      { statusCode: 400 },
    );
  }
  for (const target of validated.data) {
    assertLoopbackUrl(target.url, `Domain MCP '${target.id}' URL`);
  }
  return validated.data;
}
