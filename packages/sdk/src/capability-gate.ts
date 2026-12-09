import type { Logger } from 'pino';
import type { GatewayMcpClient } from './gateway-client.js';
import {
  AgentSdkError,
  DEFAULT_STRICT_REQUIRED_CAPABILITIES,
  type AgentAccountSummary,
} from './types.js';

export type CapabilityGateMode = 'strict' | 'degraded';

export interface CapabilityGateOptions {
  readonly mode: CapabilityGateMode;
  readonly requiredCapabilities?: readonly string[];
  readonly expectedReadAliasIds?: readonly string[];
  readonly requireExplicitReadAliasIds?: boolean;
  readonly signal?: AbortSignal;
  readonly logger?: Logger;
}

export interface CapabilityGateResult {
  readonly mode: CapabilityGateMode;
  readonly degraded: boolean;
  readonly missingCapabilities: readonly string[];
  readonly advertisedCapabilities: readonly string[];
  readonly readAliasIds: readonly string[] | null;
  readonly identityAliasIds: readonly string[] | null;
  readonly accounts: readonly AgentAccountSummary[];
}

/**
 * Fail-closed startup capability gate against `wa-mcp-gateway` V1.1/V1.2.
 *
 * In `strict` mode:
 *  1. Gateway must advertise ALL required capabilities (V1.1 and any declared V1.2 flags
 *     such as `owner_group_create`, `structured_menu_options`, `account_role_metadata`).
 *  2. Unless `requireExplicitReadAliasIds === false`, `wa_accounts_list` MUST return
 *     non-empty `readAliasIds` (rejecting null/undefined/empty unscoped tokens).
 *  3. If `expectedReadAliasIds` is specified, `readAliasIds` must match the exact set
 *     (no missing expected aliases, no unexpected extra aliases).
 *
 * In `degraded` mode:
 *  - Still enforces `requireExplicitReadAliasIds` and `expectedReadAliasIds` when configured.
 *  - Logs and returns `degraded: true` with `missingCapabilities` if optional capabilities are absent.
 */
export async function verifyGatewayCapabilities(
  client: GatewayMcpClient,
  options: CapabilityGateOptions,
): Promise<CapabilityGateResult> {
  const accountsList = await client.listAccounts(options.signal);

  const advertisedCapabilities = Object.freeze([...(accountsList.gatewayCapabilities ?? [])]);
  const requiredCapabilities =
    options.requiredCapabilities ?? DEFAULT_STRICT_REQUIRED_CAPABILITIES;
  const missingCapabilities = Object.freeze(
    requiredCapabilities.filter((cap) => !advertisedCapabilities.includes(cap)),
  );

  const readAliasIds =
    accountsList.readAliasIds !== undefined && accountsList.readAliasIds !== null
      ? Object.freeze([...accountsList.readAliasIds])
      : null;
  const identityAliasIds =
    accountsList.identityAliasIds !== undefined && accountsList.identityAliasIds !== null
      ? Object.freeze([...accountsList.identityAliasIds])
      : null;

  const requireExplicitReadAliasIds = options.requireExplicitReadAliasIds ?? true;

  if (requireExplicitReadAliasIds && (readAliasIds === null || readAliasIds.length === 0)) {
    throw new AgentSdkError(
      'ERR_CAPABILITY_GATE_FAILED',
      'Gateway read token lacks explicit non-empty readAliasIds; refusing to start fail-closed',
      {
        details: {
          mode: options.mode,
          readAliasIds,
          advertisedCapabilities,
        },
      },
    );
  }

  if (options.expectedReadAliasIds !== undefined) {
    const expectedSet = new Set(options.expectedReadAliasIds);
    const actualSet = new Set(readAliasIds ?? []);
    const missingExpected = [...expectedSet].filter((id) => !actualSet.has(id));
    const unexpectedExtra = [...actualSet].filter((id) => !expectedSet.has(id));

    if (missingExpected.length > 0 || unexpectedExtra.length > 0) {
      throw new AgentSdkError(
        'ERR_CAPABILITY_GATE_FAILED',
        `Gateway readAliasIds do not match expected least-privilege alias set (missing: [${missingExpected.join(', ')}], unexpected: [${unexpectedExtra.join(', ')}])`,
        {
          details: {
            mode: options.mode,
            expectedReadAliasIds: [...expectedSet],
            actualReadAliasIds: [...actualSet],
            missingExpected,
            unexpectedExtra,
          },
        },
      );
    }
  }

  if (missingCapabilities.length > 0) {
    if (options.mode === 'strict') {
      throw new AgentSdkError(
        'ERR_CAPABILITY_GATE_FAILED',
        `Gateway missing required capabilities: ${missingCapabilities.join(', ')}`,
        {
          details: {
            mode: options.mode,
            missingCapabilities,
            advertisedCapabilities,
          },
        },
      );
    }

    options.logger?.warn(
      {
        event: 'capability_gate_degraded',
        missingCapabilities,
        advertisedCapabilities,
      },
      'Gateway missing optional capabilities; running in degraded mode',
    );
  }

  return {
    mode: options.mode,
    degraded: missingCapabilities.length > 0,
    missingCapabilities,
    advertisedCapabilities,
    readAliasIds,
    identityAliasIds,
    accounts: Object.freeze([...accountsList.accounts]),
  };
}
