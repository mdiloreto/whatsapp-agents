import { z } from 'zod';
import { ControlCenterError } from './security.js';

export const MANDATE_PRESET_IDS = ['bot-control-group', 'personal-negotiation'] as const;
export type MandatePresetId = (typeof MANDATE_PRESET_IDS)[number];

export interface DesktopTradeoffWarning {
  readonly code: 'shared_desktop_os_user' | 'ptrace_scope_unverified_on_desktop';
  readonly severity: 'warn';
  readonly title: string;
  readonly detail: string;
  readonly hardenedAlternative: string;
}

export const DESKTOP_TRADEOFF_WARNINGS: readonly DesktopTradeoffWarning[] = Object.freeze([
  Object.freeze({
    code: 'shared_desktop_os_user',
    severity: 'warn',
    title: 'Shared Desktop OS User',
    detail:
      'Desktop mode runs under your interactive macOS/Windows/Linux user account rather than isolated per-plane OS UIDs. Gateway read-only defaults, mandates, secret tripwire, and egress proxy remain enforced.',
    hardenedAlternative:
      'For Tier 3 hardening, deploy on Linux with dedicated wa-owner/wa-agent OS UIDs and sbx microVM isolation.',
  }),
  Object.freeze({
    code: 'ptrace_scope_unverified_on_desktop',
    severity: 'warn',
    title: 'Kernel ptrace_scope Unverified on Desktop',
    detail:
      'Desktop hosts (Docker Desktop / macOS / Windows) cannot enforce Linux Yama ptrace_scope=2 between local processes. Keep Control Center loopback-only and revoke bridge sessions when idle.',
    hardenedAlternative:
      'Enable kernel.yama.ptrace_scope=2 on a dedicated Tier 3 Linux host.',
  }),
]);

export interface MandateRateLimit {
  readonly maxMessages: number;
  readonly windowSeconds: number;
}

export interface MandatePresetDefinition {
  readonly id: MandatePresetId;
  readonly title: string;
  readonly recommendedAccountRole: 'bot' | 'personal';
  readonly summary: string;
  readonly defaults: {
    readonly ttlMinutes: number;
    readonly minTtlMinutes: number;
    readonly maxTtlMinutes: number;
    readonly maxMessages: number;
    readonly minMessages: number;
    readonly maxMessagesAllowed: number;
    readonly rateLimit: MandateRateLimit;
    readonly approvalMode: 'required' | 'auto';
    readonly allowMultiAliasPersonal: boolean;
    readonly singleTargetAliasRequired: boolean;
  };
  readonly riskNotice: string | null;
}

export const PERSONAL_NEGOTIATION_RISK_NOTICE =
  'Personal Account Risk Notice: Using your primary personal WhatsApp number for automated or assisted negotiation carries WhatsApp Terms of Service / account-restriction risk because Baileys uses an unofficial protocol. Keep mandates strictly single-target, short-lived (2–4 hours), bounded (20–30 messages), human-paced (e.g., max 5 messages per 10 minutes), and in approvalMode="required". Stop immediately if a human advisor joins or asks for binding confirmation.';

export function getMandatePresets(): readonly MandatePresetDefinition[] {
  return Object.freeze([
    {
      id: 'bot-control-group',
      title: 'Bot Control & Savings Group',
      recommendedAccountRole: 'bot',
      summary:
        'Group-allowlist and recurring digest mandate on a dedicated bot account. Recommended for automated notifications, savings digests, and control-group summaries.',
      defaults: {
        ttlMinutes: 43_200, // 30 days
        minTtlMinutes: 60,
        maxTtlMinutes: 129_600, // 90 days
        maxMessages: 120,
        minMessages: 1,
        maxMessagesAllowed: 1_000,
        rateLimit: {
          maxMessages: 10,
          windowSeconds: 3_600,
        },
        approvalMode: 'auto',
        allowMultiAliasPersonal: false,
        singleTargetAliasRequired: false,
      },
      riskNotice: null,
    },
    {
      id: 'personal-negotiation',
      title: 'Personal Negotiation Mandate (Bounded)',
      recommendedAccountRole: 'personal',
      summary:
        'Single-target provider negotiation on a personal account with bounded TTL (2–4 hours, default 3h), message budget (20–30, default 25), human-pacing rolling rate limit (5 msgs / 10 min), and owner approval required.',
      defaults: {
        ttlMinutes: 180, // 3 hours
        minTtlMinutes: 120, // 2 hours
        maxTtlMinutes: 240, // 4 hours
        maxMessages: 25,
        minMessages: 20,
        maxMessagesAllowed: 30,
        rateLimit: {
          maxMessages: 5,
          windowSeconds: 600,
        },
        approvalMode: 'required',
        allowMultiAliasPersonal: false,
        singleTargetAliasRequired: true,
      },
      riskNotice: PERSONAL_NEGOTIATION_RISK_NOTICE,
    },
  ]);
}

export const CreateMandatePresetInputSchema = z.object({
  preset: z.enum(MANDATE_PRESET_IDS),
  accountId: z.string().min(1),
  aliasIds: z.array(z.string().min(1)).min(1),
  ttlMinutes: z.number().int().positive().optional(),
  maxMessages: z.number().int().positive().optional(),
  rateLimit: z
    .object({
      maxMessages: z.number().int().positive(),
      windowSeconds: z.number().int().positive(),
    })
    .optional(),
  approvalMode: z.enum(['required', 'auto']).optional(),
  allowMultiAliasPersonal: z.boolean().optional(),
  reason: z.string().min(1).max(280).optional(),
  stepUp: z.unknown(),
});

export type CreateMandatePresetInput = z.infer<typeof CreateMandatePresetInputSchema>;

export interface BuiltBridgeMandatePayload {
  readonly bridgePayload: Record<string, unknown>;
  readonly preset: MandatePresetId;
  readonly riskNotice: string | null;
}

export function buildMandatePayloadFromPreset(
  input: CreateMandatePresetInput,
): BuiltBridgeMandatePayload {
  const presets = getMandatePresets();
  const spec = presets.find((p) => p.id === input.preset);
  if (!spec) {
    throw new ControlCenterError('ERR_VALIDATION', `Unknown mandate preset '${input.preset}'`, {
      statusCode: 400,
    });
  }

  const ttlMinutes = input.ttlMinutes ?? spec.defaults.ttlMinutes;
  const maxMessages = input.maxMessages ?? spec.defaults.maxMessages;
  const rateLimit = input.rateLimit ?? spec.defaults.rateLimit;
  const approvalMode = input.approvalMode ?? spec.defaults.approvalMode;
  const allowMultiAliasPersonal = input.allowMultiAliasPersonal ?? false;

  if (ttlMinutes < spec.defaults.minTtlMinutes || ttlMinutes > spec.defaults.maxTtlMinutes) {
    throw new ControlCenterError(
      'ERR_VALIDATION',
      `Preset '${spec.id}' requires ttlMinutes between ${spec.defaults.minTtlMinutes} and ${spec.defaults.maxTtlMinutes} (got ${ttlMinutes})`,
      { statusCode: 400 },
    );
  }

  if (maxMessages < spec.defaults.minMessages || maxMessages > spec.defaults.maxMessagesAllowed) {
    throw new ControlCenterError(
      'ERR_VALIDATION',
      `Preset '${spec.id}' requires maxMessages between ${spec.defaults.minMessages} and ${spec.defaults.maxMessagesAllowed} (got ${maxMessages})`,
      { statusCode: 400 },
    );
  }

  if (spec.id === 'personal-negotiation') {
    if (!allowMultiAliasPersonal && input.aliasIds.length !== 1) {
      throw new ControlCenterError(
        'ERR_POLICY_DENIED',
        'Personal Negotiation Mandate requires exactly 1 target provider alias unless allowMultiAliasPersonal=true is explicitly set.',
        { statusCode: 400 },
      );
    }
    if (rateLimit.maxMessages > 10 || rateLimit.windowSeconds < 300) {
      throw new ControlCenterError(
        'ERR_POLICY_DENIED',
        'Personal Negotiation Mandate enforces human-pacing rolling limits (maxMessages <= 10 and windowSeconds >= 300).',
        { statusCode: 400 },
      );
    }
  }

  const expiresAt = new Date(Date.now() + ttlMinutes * 60_000).toISOString();

  return {
    preset: spec.id,
    riskNotice: spec.riskNotice,
    bridgePayload: {
      accountId: input.accountId,
      aliasIds: input.aliasIds,
      ttlMinutes,
      expiresAt,
      maxMessages,
      rateLimit,
      approvalMode,
      allowMultiAliasPersonal,
      reason:
        input.reason ??
        (spec.id === 'personal-negotiation'
          ? 'Bounded personal provider negotiation'
          : 'Dedicated bot control/savings group notifications'),
      stepUp: input.stepUp,
    },
  };
}
