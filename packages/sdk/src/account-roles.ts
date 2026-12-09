import { z } from 'zod';
import {
  ACCOUNT_ROLES,
  AccountRoleSchema,
  AgentSdkError,
  DEFAULT_ACCOUNT_ROLE,
  normalizeAccountRole,
  type AccountRole,
} from './types.js';

export {
  ACCOUNT_ROLES,
  AccountRoleSchema,
  DEFAULT_ACCOUNT_ROLE,
  normalizeAccountRole,
  type AccountRole,
};

export const ACCOUNT_USAGE_KINDS = [
  'recurring_notification',
  'digest',
  'group_channel',
  'interactive',
  'negotiation',
] as const;

export const AccountUsageKindSchema = z.enum(ACCOUNT_USAGE_KINDS);
export type AccountUsageKind = z.infer<typeof AccountUsageKindSchema>;

export const RECURRING_ACCOUNT_USAGE_KINDS: ReadonlySet<AccountUsageKind> = new Set<AccountUsageKind>([
  'recurring_notification',
  'digest',
  'group_channel',
]);

export const INTERACTIVE_ACCOUNT_USAGE_KINDS: ReadonlySet<AccountUsageKind> =
  new Set<AccountUsageKind>(['interactive', 'negotiation']);

export const MIN_PERSONAL_DELAY_BETWEEN_MESSAGES_MS = 5_000;
export const MAX_PERSONAL_MESSAGES_PER_HOUR = 12;

export const DEFAULT_PERSONAL_HUMAN_PACING: Readonly<HumanPacingPolicy> = Object.freeze({
  minDelayBetweenMessagesMs: 15_000,
  maxMessagesPerHour: 5,
});

export interface HumanPacingPolicy {
  readonly minDelayBetweenMessagesMs: number;
  readonly maxMessagesPerHour: number;
}

export interface AccountPolicyConfig {
  readonly accountId: string;
  readonly role?: AccountRole | null;
  readonly usage: AccountUsageKind;
  readonly aliasIds?: readonly string[];
  /** Explicit opt-in flag when targeting a 'personal' account (setting false fails closed). */
  readonly personalAccountOptIn?: boolean;
  /** Explicit owner override required for recurring notifications, digests, or group channels on a 'personal' account. */
  readonly allowPersonalRecurringOverride?: boolean;
  /** Explicit owner override to allow more than one target alias on a 'personal' account. */
  readonly allowMultiAliasPersonalOverride?: boolean;
  /** Whether a short-lived temporary mandate was verified for this personal account session (false fails closed). */
  readonly temporaryMandateVerified?: boolean;
  /** Human-pacing outbound limits enforced when targeting a 'personal' account. */
  readonly humanPacing?: Partial<HumanPacingPolicy>;
}

export interface AccountRolePolicyWarning {
  readonly code: string;
  readonly severity: 'info' | 'warn';
  readonly message: string;
}

export interface AccountRolePolicyResult {
  readonly accountId: string;
  readonly role: AccountRole;
  readonly usage: AccountUsageKind;
  readonly allowed: true;
  readonly humanPacing: HumanPacingPolicy | null;
  readonly warnings: readonly AccountRolePolicyWarning[];
  readonly guidance: readonly string[];
}

function resolveHumanPacing(
  accountId: string,
  custom?: Partial<HumanPacingPolicy>,
): HumanPacingPolicy {
  const minDelayBetweenMessagesMs =
    custom?.minDelayBetweenMessagesMs ?? DEFAULT_PERSONAL_HUMAN_PACING.minDelayBetweenMessagesMs;
  const maxMessagesPerHour =
    custom?.maxMessagesPerHour ?? DEFAULT_PERSONAL_HUMAN_PACING.maxMessagesPerHour;

  if (
    !Number.isFinite(minDelayBetweenMessagesMs) ||
    !Number.isInteger(minDelayBetweenMessagesMs) ||
    minDelayBetweenMessagesMs < MIN_PERSONAL_DELAY_BETWEEN_MESSAGES_MS
  ) {
    throw new AgentSdkError(
      'ERR_PERSONAL_ACCOUNT_POLICY',
      `Personal account '${accountId}' requires human pacing with minDelayBetweenMessagesMs >= ${MIN_PERSONAL_DELAY_BETWEEN_MESSAGES_MS}ms (got ${minDelayBetweenMessagesMs})`,
      {
        details: {
          accountId,
          role: 'personal',
          minDelayBetweenMessagesMs,
          minimumRequiredMs: MIN_PERSONAL_DELAY_BETWEEN_MESSAGES_MS,
        },
      },
    );
  }

  if (
    !Number.isFinite(maxMessagesPerHour) ||
    !Number.isInteger(maxMessagesPerHour) ||
    maxMessagesPerHour < 1 ||
    maxMessagesPerHour > MAX_PERSONAL_MESSAGES_PER_HOUR
  ) {
    throw new AgentSdkError(
      'ERR_PERSONAL_ACCOUNT_POLICY',
      `Personal account '${accountId}' requires human pacing with maxMessagesPerHour between 1 and ${MAX_PERSONAL_MESSAGES_PER_HOUR} (got ${maxMessagesPerHour})`,
      {
        details: {
          accountId,
          role: 'personal',
          maxMessagesPerHour,
          maxAllowedPerHour: MAX_PERSONAL_MESSAGES_PER_HOUR,
        },
      },
    );
  }

  return Object.freeze({
    minDelayBetweenMessagesMs,
    maxMessagesPerHour,
  });
}

function normalizeUniqueAliasIds(aliasIds: readonly string[] | undefined): readonly string[] {
  if (aliasIds === undefined) {
    return Object.freeze([]);
  }
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const raw of aliasIds) {
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      throw new AgentSdkError('ERR_VALIDATION', 'AccountPolicyConfig.aliasIds entries must be non-empty');
    }
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      unique.push(trimmed);
    }
  }
  return Object.freeze(unique);
}

/**
 * Validates formal `bot` vs `personal` account-role policies:
 *
 * - `'bot'` is the default and recommended role for recurring notifications, digests,
 *   and group channels.
 * - `'personal'` accounts fail closed with `ERR_PERSONAL_ACCOUNT_POLICY` for recurring
 *   notifications, digests, or group channels unless `allowPersonalRecurringOverride: true`
 *   is explicitly configured.
 * - `'personal'` accounts used for interactive/negotiation workflows enforce single-alias
 *   target scoping (`aliasIds.length === 1` unless `allowMultiAliasPersonalOverride: true`),
 *   human-pacing limits (`minDelayBetweenMessagesMs`, `maxMessagesPerHour`), and emit
 *   structured safety warnings and operational guidance.
 */
export function validateAccountRolePolicy(config: AccountPolicyConfig): AccountRolePolicyResult {
  const accountId = config.accountId.trim();
  if (accountId.length === 0) {
    throw new AgentSdkError('ERR_VALIDATION', 'AccountPolicyConfig.accountId must be non-empty');
  }

  const parsedUsage = AccountUsageKindSchema.safeParse(config.usage);
  if (!parsedUsage.success) {
    const rawUsage: unknown = config.usage;
    throw new AgentSdkError(
      'ERR_VALIDATION',
      `Invalid account policy usage '${String(rawUsage)}'; expected one of ${ACCOUNT_USAGE_KINDS.join(', ')}`,
      { details: { usage: String(rawUsage), allowedUsages: ACCOUNT_USAGE_KINDS } },
    );
  }
  const usage = parsedUsage.data;
  const role = normalizeAccountRole(config.role);
  const aliasIds = normalizeUniqueAliasIds(config.aliasIds);

  if (role === 'bot') {
    return Object.freeze({
      accountId,
      role,
      usage,
      allowed: true as const,
      humanPacing: null,
      warnings: Object.freeze([]),
      guidance: Object.freeze([]),
    });
  }

  if (config.personalAccountOptIn === false) {
    throw new AgentSdkError(
      'ERR_PERSONAL_ACCOUNT_POLICY',
      `Personal account '${accountId}' requires explicit owner opt-in before outbound use; configure a dedicated 'bot' account instead`,
      {
        details: {
          accountId,
          role,
          usage,
          recommendedRole: 'bot',
        },
      },
    );
  }

  if (config.temporaryMandateVerified === false) {
    throw new AgentSdkError(
      'ERR_PERSONAL_ACCOUNT_POLICY',
      `Personal account '${accountId}' requires a short-lived temporary mandate before outbound sends`,
      {
        details: {
          accountId,
          role,
          usage,
          recommendedRole: 'bot',
        },
      },
    );
  }

  const warnings: AccountRolePolicyWarning[] = [];
  const guidance: string[] = [];

  if (RECURRING_ACCOUNT_USAGE_KINDS.has(usage)) {
    if (config.allowPersonalRecurringOverride !== true) {
      throw new AgentSdkError(
        'ERR_PERSONAL_ACCOUNT_POLICY',
        `Recurring or group usage '${usage}' is disallowed on personal account '${accountId}' without allowPersonalRecurringOverride=true. Use a dedicated 'bot' account to protect your primary WhatsApp number.`,
        {
          details: {
            accountId,
            role,
            usage,
            recommendedRole: 'bot',
            requiredOverride: 'allowPersonalRecurringOverride',
          },
        },
      );
    }

    warnings.push({
      code: 'PERSONAL_RECURRING_OVERRIDE_ACTIVE',
      severity: 'warn',
      message: `Recurring usage '${usage}' is running on personal account '${accountId}' via explicit owner override; migrating to a dedicated 'bot' account is strongly recommended.`,
    });
    guidance.push(
      "Prefer a dedicated 'bot' account for recurring digests, notifications, and group channels to isolate your primary WhatsApp number from automated traffic.",
    );
  }

  if (INTERACTIVE_ACCOUNT_USAGE_KINDS.has(usage)) {
    if (config.allowMultiAliasPersonalOverride !== true && aliasIds.length !== 1) {
      throw new AgentSdkError(
        'ERR_PERSONAL_ACCOUNT_POLICY',
        `Personal account '${accountId}' for '${usage}' requires single-alias target scoping (expected exactly 1 aliasId, got ${aliasIds.length}) unless allowMultiAliasPersonalOverride=true`,
        {
          details: {
            accountId,
            role,
            usage,
            aliasCount: aliasIds.length,
            requiredOverride: 'allowMultiAliasPersonalOverride',
          },
        },
      );
    }

    if (config.allowMultiAliasPersonalOverride === true && aliasIds.length > 1) {
      warnings.push({
        code: 'PERSONAL_MULTI_ALIAS_OVERRIDE_ACTIVE',
        severity: 'warn',
        message: `Personal account '${accountId}' targets ${aliasIds.length} aliases via explicit override; keep temporary mandates narrow and time-bounded.`,
      });
    }

    if (config.temporaryMandateVerified !== true) {
      warnings.push({
        code: 'PERSONAL_TEMPORARY_MANDATE_RECOMMENDED',
        severity: 'info',
        message: `Ensure personal account '${accountId}' uses a short-lived, single-alias gateway mandate with rolling rate limits.`,
      });
    }
  }

  const humanPacing = resolveHumanPacing(accountId, config.humanPacing);

  warnings.push({
    code: 'PERSONAL_ACCOUNT_HUMAN_PACING_REQUIRED',
    severity: 'warn',
    message: `Personal account '${accountId}' enforces human pacing (>=${humanPacing.minDelayBetweenMessagesMs}ms between sends, <=${humanPacing.maxMessagesPerHour} messages/hour) to protect the primary number.`,
  });

  guidance.push(
    `Enforce at least ${humanPacing.minDelayBetweenMessagesMs}ms between outbound messages and at most ${humanPacing.maxMessagesPerHour} messages per hour on personal account '${accountId}'.`,
    'Stop automated follow-ups immediately when a human advisor joins or any binding confirmation/identity step is requested.',
  );

  return Object.freeze({
    accountId,
    role,
    usage,
    allowed: true as const,
    humanPacing,
    warnings: Object.freeze(warnings),
    guidance: Object.freeze(guidance),
  });
}
