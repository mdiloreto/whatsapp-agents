import type { z } from 'zod';
import {
  AgentSdkError,
  AgentSdkErrorCodeSchema,
  AgentSdkErrorEnvelopeSchema,
  WaAccountsListOutputSchema,
  WaAliasesListOutputSchema,
  WaMandatesListOutputSchema,
  WaMediaDownloadInputSchema,
  WaMediaDownloadOutputSchema,
  WaMenuReplyInputSchema,
  WaMenuReplyOutputSchema,
  WaMessagesListInputSchema,
  WaMessagesListOutputSchema,
  WaMessagesWaitInputSchema,
  WaMessagesWaitOutputSchema,
  WaOutboxStatusInputSchema,
  WaOutboxStatusOutputSchema,
  WaSendTextInputSchema,
  WaSendTextOutputSchema,
  type AgentSdkErrorCode,
  type WaAccountsListOutput,
  type WaAliasesListOutput,
  type WaMandatesListOutput,
  type WaMediaDownloadInput,
  type WaMediaDownloadOutput,
  type WaMenuReplyInput,
  type WaMenuReplyOutput,
  type WaMessagesListInput,
  type WaMessagesListOutput,
  type WaMessagesWaitInput,
  type WaMessagesWaitOutput,
  type WaOutboxStatusInput,
  type WaOutboxStatusOutput,
  type WaSendTextInput,
  type WaSendTextOutput,
} from './types.js';

export const DEFAULT_GATEWAY_TIMEOUT_MS = 15_000;
export const DEFAULT_GATEWAY_WAIT_TIMEOUT_MS = 60_000;

export interface GatewayMcpClient {
  listAccounts(signal?: AbortSignal): Promise<WaAccountsListOutput>;
  listAliases(accountId: string, signal?: AbortSignal): Promise<WaAliasesListOutput>;
  listMessages(input: WaMessagesListInput, signal?: AbortSignal): Promise<WaMessagesListOutput>;
  waitMessages(input: WaMessagesWaitInput, signal?: AbortSignal): Promise<WaMessagesWaitOutput>;
  sendText(input: WaSendTextInput, signal?: AbortSignal): Promise<WaSendTextOutput>;
  replyMenu(input: WaMenuReplyInput, signal?: AbortSignal): Promise<WaMenuReplyOutput>;
  downloadMedia(input: WaMediaDownloadInput, signal?: AbortSignal): Promise<WaMediaDownloadOutput>;
  listMandates(accountId: string, signal?: AbortSignal): Promise<WaMandatesListOutput>;
  getOutboxStatus(input: WaOutboxStatusInput, signal?: AbortSignal): Promise<WaOutboxStatusOutput>;
}

export interface GatewayMcpClientOptions {
  readonly endpointUrl: string;
  readonly bearerToken: string;
  readonly timeoutMs?: number;
  readonly waitTimeoutMs?: number;
  readonly fetchFn?: typeof fetch;
}

interface JsonRpcResponseEnvelope {
  readonly jsonrpc?: unknown;
  readonly id?: unknown;
  readonly result?: unknown;
  readonly error?: {
    readonly code?: unknown;
    readonly message?: unknown;
    readonly data?: unknown;
  };
}

interface McpCallToolResultLike {
  readonly isError?: unknown;
  readonly content?: readonly { readonly type?: unknown; readonly text?: unknown }[];
  readonly structuredContent?: unknown;
}

function isSignalAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

function classifyErrorFromEnvelope(
  raw: unknown,
  fallbackHttpStatus?: number,
): AgentSdkError | null {
  const parsed = AgentSdkErrorEnvelopeSchema.safeParse(raw);
  if (parsed.success) {
    return new AgentSdkError(parsed.data.code, parsed.data.message, {
      retryable: parsed.data.retryable,
      ...(parsed.data.details !== undefined ? { details: parsed.data.details } : {}),
      ...(fallbackHttpStatus !== undefined ? { httpStatus: fallbackHttpStatus } : {}),
    });
  }

  if (typeof raw === 'object' && raw !== null) {
    const rec = raw as Record<string, unknown>;
    const maybeCode = AgentSdkErrorCodeSchema.safeParse(rec.code);
    if (maybeCode.success) {
      const msg = typeof rec.message === 'string' && rec.message.length > 0 ? rec.message : undefined;
      const retryable = typeof rec.retryable === 'boolean' ? rec.retryable : undefined;
      const details =
        typeof rec.details === 'object' && rec.details !== null && !Array.isArray(rec.details)
          ? (rec.details as Record<string, unknown>)
          : undefined;
      return new AgentSdkError(maybeCode.data, msg, {
        ...(retryable !== undefined ? { retryable } : {}),
        ...(details !== undefined ? { details } : {}),
        ...(fallbackHttpStatus !== undefined ? { httpStatus: fallbackHttpStatus } : {}),
      });
    }
  }

  return null;
}

function mapHttpStatusToErrorCode(status: number): AgentSdkErrorCode {
  switch (status) {
    case 400:
      return 'ERR_VALIDATION';
    case 401:
      return 'ERR_UNAUTHORIZED';
    case 403:
      return 'ERR_FORBIDDEN';
    case 404:
      return 'ERR_NOT_FOUND';
    case 409:
      return 'ERR_IDEMPOTENCY_CONFLICT';
    case 413:
      return 'ERR_PAYLOAD_TOO_LARGE';
    case 429:
      return 'ERR_RATE_LIMITED';
    case 504:
      return 'ERR_GATEWAY_TIMEOUT';
    default:
      return status >= 500 ? 'ERR_TRANSPORT_DISCONNECTED' : 'ERR_GATEWAY_PROTOCOL';
  }
}

function parseSseJsonRpcMessages(rawBody: string): JsonRpcResponseEnvelope[] {
  const messages: JsonRpcResponseEnvelope[] = [];
  const normalized = rawBody.replace(/\r\n/g, '\n');
  const blocks = normalized.split('\n\n');

  for (const block of blocks) {
    if (block.trim().length === 0) {
      continue;
    }
    const dataLines: string[] = [];
    for (const line of block.split('\n')) {
      if (line.startsWith('data:')) {
        const rest = line.slice(5);
        dataLines.push(rest.startsWith(' ') ? rest.slice(1) : rest);
      }
    }
    if (dataLines.length === 0) {
      continue;
    }
    const payload = dataLines.join('\n').trim();
    if (payload.length === 0 || payload === '[DONE]') {
      continue;
    }
    try {
      const parsed: unknown = JSON.parse(payload);
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        messages.push(parsed);
      }
    } catch {
      // Ignore non-JSON SSE control frames such as keepalive comments or endpoints.
    }
  }

  return messages;
}

function parseJsonOrSseResponse(
  rawBody: string,
  contentType: string,
  expectedId: number,
): JsonRpcResponseEnvelope {
  const lowerContentType = contentType.toLowerCase();

  if (lowerContentType.includes('text/event-stream')) {
    const envelopes = parseSseJsonRpcMessages(rawBody);
    const matched =
      envelopes.find((env) => env.id === expectedId) ??
      envelopes.find((env) => env.result !== undefined || env.error !== undefined);
    if (matched === undefined) {
      throw new AgentSdkError(
        'ERR_GATEWAY_PROTOCOL',
        'SSE response from gateway MCP endpoint contained no JSON-RPC response payload',
      );
    }
    return matched;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch (err: unknown) {
    throw new AgentSdkError(
      'ERR_GATEWAY_PROTOCOL',
      'Gateway MCP endpoint returned invalid JSON response',
      { cause: err },
    );
  }

  if (Array.isArray(parsed)) {
    const matched = parsed.find(
      (item): item is JsonRpcResponseEnvelope =>
        typeof item === 'object' &&
        item !== null &&
        (item as JsonRpcResponseEnvelope).id === expectedId,
    );
    if (matched === undefined) {
      throw new AgentSdkError(
        'ERR_GATEWAY_PROTOCOL',
        'Gateway MCP batch JSON response did not include matching request id',
      );
    }
    return matched;
  }

  if (typeof parsed !== 'object' || parsed === null) {
    throw new AgentSdkError('ERR_GATEWAY_PROTOCOL', 'Gateway MCP response must be a JSON object');
  }

  return parsed;
}

function extractToolPayload(toolName: string, rawResult: unknown): unknown {
  if (typeof rawResult !== 'object' || rawResult === null) {
    throw new AgentSdkError(
      'ERR_GATEWAY_PROTOCOL',
      `Gateway MCP tool '${toolName}' returned non-object result`,
    );
  }

  const result = rawResult as McpCallToolResultLike;
  const contentItems = result.content;
  const firstTextContent =
    contentItems !== undefined
      ? contentItems.find(
          (item): item is { readonly type: 'text'; readonly text: string } =>
            item.type === 'text' && typeof item.text === 'string',
        )
      : undefined;

  if (result.isError === true) {
    if (firstTextContent !== undefined) {
      try {
        const parsedError: unknown = JSON.parse(firstTextContent.text);
        const classified = classifyErrorFromEnvelope(parsedError);
        if (classified !== null) {
          throw classified;
        }
      } catch (err: unknown) {
        if (err instanceof AgentSdkError) {
          throw err;
        }
      }
      throw new AgentSdkError('ERR_GATEWAY_PROTOCOL', firstTextContent.text, {
        details: { tool: toolName },
      });
    }
    throw new AgentSdkError(
      'ERR_GATEWAY_PROTOCOL',
      `Gateway MCP tool '${toolName}' returned an error without details`,
      { details: { tool: toolName } },
    );
  }

  if (result.structuredContent !== undefined) {
    return result.structuredContent;
  }

  if (firstTextContent !== undefined) {
    try {
      return JSON.parse(firstTextContent.text) as unknown;
    } catch (err: unknown) {
      throw new AgentSdkError(
        'ERR_GATEWAY_PROTOCOL',
        `Gateway MCP tool '${toolName}' returned non-JSON text content`,
        { details: { tool: toolName }, cause: err },
      );
    }
  }

  throw new AgentSdkError(
    'ERR_GATEWAY_PROTOCOL',
    `Gateway MCP tool '${toolName}' returned neither structuredContent nor JSON text content`,
    { details: { tool: toolName } },
  );
}

export function createGatewayMcpClient(options: GatewayMcpClientOptions): GatewayMcpClient {
  const endpointUrl = options.endpointUrl.trim();
  if (endpointUrl.length === 0) {
    throw new AgentSdkError('ERR_VALIDATION', 'Gateway endpointUrl must be non-empty');
  }
  const bearerToken = options.bearerToken.trim();
  if (bearerToken.length === 0) {
    throw new AgentSdkError('ERR_VALIDATION', 'Gateway bearerToken must be non-empty');
  }

  const defaultTimeoutMs = options.timeoutMs ?? DEFAULT_GATEWAY_TIMEOUT_MS;
  const waitTimeoutMs = options.waitTimeoutMs ?? DEFAULT_GATEWAY_WAIT_TIMEOUT_MS;
  const fetchImpl = options.fetchFn ?? globalThis.fetch;

  let nextRequestId = 1;

  async function callTool<TOutput>(
    toolName: string,
    args: Record<string, unknown>,
    outputSchema: z.ZodType<TOutput>,
    timeoutMs: number,
    externalSignal?: AbortSignal,
  ): Promise<TOutput> {
    const requestId = nextRequestId++;
    const timeoutController = new AbortController();
    const timeoutState = { timedOut: false };

    const timer = setTimeout(() => {
      timeoutState.timedOut = true;
      timeoutController.abort();
    }, timeoutMs);

    const onExternalAbort = (): void => {
      timeoutController.abort();
    };

    if (externalSignal !== undefined) {
      if (externalSignal.aborted) {
        clearTimeout(timer);
        throw new AgentSdkError(
          'ERR_TRANSPORT_DISCONNECTED',
          `Gateway MCP call '${toolName}' aborted before dispatch`,
          { retryable: false, details: { tool: toolName } },
        );
      }
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }

    try {
      let response: Response;
      try {
        response = await fetchImpl(endpointUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
            Authorization: `Bearer ${bearerToken}`,
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: requestId,
            method: 'tools/call',
            params: {
              name: toolName,
              arguments: args,
            },
          }),
          signal: timeoutController.signal,
        });
      } catch (err: unknown) {
        if (timeoutState.timedOut) {
          throw new AgentSdkError(
            'ERR_GATEWAY_TIMEOUT',
            `Gateway MCP call '${toolName}' timed out after ${timeoutMs}ms`,
            { retryable: true, details: { tool: toolName, timeoutMs }, cause: err },
          );
        }
        if (isSignalAborted(externalSignal)) {
          throw new AgentSdkError(
            'ERR_TRANSPORT_DISCONNECTED',
            `Gateway MCP call '${toolName}' aborted by caller`,
            { retryable: false, details: { tool: toolName }, cause: err },
          );
        }
        throw new AgentSdkError(
          'ERR_TRANSPORT_DISCONNECTED',
          `Gateway MCP call '${toolName}' failed due to network/transport error`,
          { retryable: true, details: { tool: toolName }, cause: err },
        );
      }

      const rawBody = await response.text();
      const contentType = response.headers.get('content-type') ?? '';

      if (!response.ok) {
        try {
          const parsedBody: unknown = JSON.parse(rawBody);
          const classified = classifyErrorFromEnvelope(parsedBody, response.status);
          if (classified !== null) {
            throw classified;
          }
          if (
            typeof parsedBody === 'object' &&
            parsedBody !== null &&
            'error' in parsedBody &&
            typeof (parsedBody as { error?: unknown }).error === 'object'
          ) {
            const rpcErr = (parsedBody as JsonRpcResponseEnvelope).error;
            const msg =
              typeof rpcErr?.message === 'string' && rpcErr.message.length > 0
                ? rpcErr.message
                : `Gateway HTTP ${response.status} error`;
            throw new AgentSdkError(mapHttpStatusToErrorCode(response.status), msg, {
              httpStatus: response.status,
              details: { tool: toolName, httpStatus: response.status },
            });
          }
        } catch (err: unknown) {
          if (err instanceof AgentSdkError) {
            throw err;
          }
        }

        const code = mapHttpStatusToErrorCode(response.status);
        throw new AgentSdkError(
          code,
          `Gateway MCP HTTP ${response.status} error on tool '${toolName}'`,
          {
            httpStatus: response.status,
            details: { tool: toolName, httpStatus: response.status },
          },
        );
      }

      const rpcEnvelope = parseJsonOrSseResponse(rawBody, contentType, requestId);
      if (rpcEnvelope.error !== undefined) {
        const fromData = classifyErrorFromEnvelope(rpcEnvelope.error.data);
        if (fromData !== null) {
          throw fromData;
        }
        const message =
          typeof rpcEnvelope.error.message === 'string' && rpcEnvelope.error.message.length > 0
            ? rpcEnvelope.error.message
            : `Gateway JSON-RPC error on tool '${toolName}'`;
        throw new AgentSdkError('ERR_GATEWAY_PROTOCOL', message, {
          details: {
            tool: toolName,
            rpcCode: rpcEnvelope.error.code,
          },
        });
      }

      const payload = extractToolPayload(toolName, rpcEnvelope.result);
      const validated = outputSchema.safeParse(payload);
      if (!validated.success) {
        throw new AgentSdkError(
          'ERR_GATEWAY_PROTOCOL',
          `Gateway MCP tool '${toolName}' response failed schema validation: ${validated.error.issues
            .slice(0, 5)
            .map((i) => `${i.path.map(String).join('.')}: ${i.message}`)
            .join('; ')}`,
          { details: { tool: toolName } },
        );
      }

      return validated.data;
    } finally {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    }
  }

  return {
    listAccounts(signal?: AbortSignal): Promise<WaAccountsListOutput> {
      return callTool('wa_accounts_list', {}, WaAccountsListOutputSchema, defaultTimeoutMs, signal);
    },

    listAliases(accountId: string, signal?: AbortSignal): Promise<WaAliasesListOutput> {
      return callTool(
        'wa_aliases_list',
        { accountId },
        WaAliasesListOutputSchema,
        defaultTimeoutMs,
        signal,
      );
    },

    listMessages(
      input: WaMessagesListInput,
      signal?: AbortSignal,
    ): Promise<WaMessagesListOutput> {
      const parsed = WaMessagesListInputSchema.parse(input);
      return callTool(
        'wa_messages_list',
        parsed,
        WaMessagesListOutputSchema,
        defaultTimeoutMs,
        signal,
      );
    },

    waitMessages(
      input: WaMessagesWaitInput,
      signal?: AbortSignal,
    ): Promise<WaMessagesWaitOutput> {
      const parsed = WaMessagesWaitInputSchema.parse(input);
      const effectiveWaitTimeoutMs = Math.max(
        waitTimeoutMs,
        (parsed.timeoutSeconds ?? 30) * 1000 + 15_000,
      );
      return callTool(
        'wa_messages_wait',
        parsed,
        WaMessagesWaitOutputSchema,
        effectiveWaitTimeoutMs,
        signal,
      );
    },

    sendText(input: WaSendTextInput, signal?: AbortSignal): Promise<WaSendTextOutput> {
      const parsed = WaSendTextInputSchema.parse(input);
      return callTool(
        'wa_send_text',
        parsed,
        WaSendTextOutputSchema,
        defaultTimeoutMs,
        signal,
      );
    },

    replyMenu(input: WaMenuReplyInput, signal?: AbortSignal): Promise<WaMenuReplyOutput> {
      const parsed = WaMenuReplyInputSchema.parse(input);
      return callTool(
        'wa_menu_reply',
        parsed,
        WaMenuReplyOutputSchema,
        defaultTimeoutMs,
        signal,
      );
    },

    downloadMedia(
      input: WaMediaDownloadInput,
      signal?: AbortSignal,
    ): Promise<WaMediaDownloadOutput> {
      const parsed = WaMediaDownloadInputSchema.parse(input);
      return callTool(
        'wa_media_download',
        parsed,
        WaMediaDownloadOutputSchema,
        defaultTimeoutMs,
        signal,
      );
    },

    listMandates(accountId: string, signal?: AbortSignal): Promise<WaMandatesListOutput> {
      return callTool(
        'wa_mandates_list',
        { accountId },
        WaMandatesListOutputSchema,
        defaultTimeoutMs,
        signal,
      );
    },

    getOutboxStatus(
      input: WaOutboxStatusInput,
      signal?: AbortSignal,
    ): Promise<WaOutboxStatusOutput> {
      const parsed = WaOutboxStatusInputSchema.parse(input);
      return callTool(
        'wa_outbox_status',
        parsed,
        WaOutboxStatusOutputSchema,
        defaultTimeoutMs,
        signal,
      );
    },
  };
}
