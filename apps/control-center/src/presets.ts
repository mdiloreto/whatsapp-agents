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

export const MANDATE_ACTIONS = [
  'send:text',
  'send:media',
  'send:menu',
  'media:download',
] as const;
export type MandateAction = (typeof MANDATE_ACTIONS)[number];

export interface MandateRateLimit {
  readonly count: number;
  readonly periodSeconds: number;
}

export interface MandatePresetDefinition {
  readonly id: MandatePresetId;
  readonly title: string;
  readonly recommendedAccountRole: 'bot' | 'personal';
  readonly summary: string;
  readonly defaults: {
    readonly actions: readonly MandateAction[];
    readonly ttlMinutes: number;
    readonly minTtlMinutes: number;
    readonly maxTtlMinutes: number;
    readonly budgetTotal: number;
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
        actions: ['send:text'],
        ttlMinutes: 43_200, // 30 days
        minTtlMinutes: 60,
        maxTtlMinutes: 129_600, // 90 days
        budgetTotal: 120,
        maxMessages: 120,
        minMessages: 1,
        maxMessagesAllowed: 1_000,
        rateLimit: {
          count: 10,
          periodSeconds: 3_600,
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
        actions: ['send:text', 'send:menu'],
        ttlMinutes: 180, // 3 hours
        minTtlMinutes: 120, // 2 hours
        maxTtlMinutes: 240, // 4 hours
        budgetTotal: 25,
        maxMessages: 25,
        minMessages: 20,
        maxMessagesAllowed: 30,
        rateLimit: {
          count: 5,
          periodSeconds: 600,
        },
        approvalMode: 'required',
        allowMultiAliasPersonal: false,
        singleTargetAliasRequired: true,
      },
      riskNotice: PERSONAL_NEGOTIATION_RISK_NOTICE,
    },
  ]);
}

const MandateRateLimitInputSchema = z.union([
  z.strictObject({
    count: z.number().int().min(1),
    periodSeconds: z.number().int().min(10),
  }),
  z.strictObject({
    maxMessages: z.number().int().min(1),
    windowSeconds: z.number().int().min(10),
  }),
]);

export const CreateMandatePresetInputSchema = z.object({
  preset: z.enum(MANDATE_PRESET_IDS),
  accountId: z.string().min(1),
  tokenIds: z.array(z.string().min(1)).min(1),
  aliasIds: z.array(z.string().min(1)).min(1),
  actions: z.array(z.enum(MANDATE_ACTIONS)).min(1).optional(),
  ttlMinutes: z.number().int().positive().optional(),
  expiresAt: z.string().min(1).optional(),
  budgetTotal: z.number().int().min(0).optional(),
  maxMessages: z.number().int().positive().optional(),
  rateLimit: MandateRateLimitInputSchema.optional(),
  approvalMode: z.enum(['required', 'auto']).optional(),
  allowMultiAliasPersonal: z.boolean().optional(),
  allowUnthrottledPersonal: z.boolean().optional(),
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
  const budgetTotal = input.budgetTotal ?? input.maxMessages ?? spec.defaults.budgetTotal;
  const actions = input.actions ?? [...spec.defaults.actions];
  const rateLimit: MandateRateLimit =
    input.rateLimit === undefined
      ? { count: spec.defaults.rateLimit.count, periodSeconds: spec.defaults.rateLimit.periodSeconds }
      : 'count' in input.rateLimit
        ? { count: input.rateLimit.count, periodSeconds: input.rateLimit.periodSeconds }
        : { count: input.rateLimit.maxMessages, periodSeconds: input.rateLimit.windowSeconds };
  const approvalMode = input.approvalMode ?? spec.defaults.approvalMode;
  const allowMultiAliasPersonal = input.allowMultiAliasPersonal ?? false;

  if (ttlMinutes < spec.defaults.minTtlMinutes || ttlMinutes > spec.defaults.maxTtlMinutes) {
    throw new ControlCenterError(
      'ERR_VALIDATION',
      `Preset '${spec.id}' requires ttlMinutes between ${spec.defaults.minTtlMinutes} and ${spec.defaults.maxTtlMinutes} (got ${ttlMinutes})`,
      { statusCode: 400 },
    );
  }

  if (budgetTotal < spec.defaults.minMessages || budgetTotal > spec.defaults.maxMessagesAllowed) {
    throw new ControlCenterError(
      'ERR_VALIDATION',
      `Preset '${spec.id}' requires budgetTotal between ${spec.defaults.minMessages} and ${spec.defaults.maxMessagesAllowed} (got ${budgetTotal})`,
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
    if (rateLimit.count > 10 || rateLimit.periodSeconds < 300) {
      throw new ControlCenterError(
        'ERR_POLICY_DENIED',
        'Personal Negotiation Mandate enforces human-pacing rolling limits (count <= 10 and periodSeconds >= 300).',
        { statusCode: 400 },
      );
    }
  }

  let expiresAt: string;
  if (input.expiresAt !== undefined) {
    const parsedExpiresAtMs = Date.parse(input.expiresAt);
    if (!Number.isFinite(parsedExpiresAtMs)) {
      throw new ControlCenterError(
        'ERR_VALIDATION',
        `Invalid expiresAt timestamp '${input.expiresAt}'`,
        { statusCode: 400 },
      );
    }
    const nowMs = Date.now();
    const minWindowMinutes = spec.defaults.minTtlMinutes - 1;
    const maxWindowMinutes = spec.defaults.maxTtlMinutes + 1;
    const minAllowedMs = nowMs + minWindowMinutes * 60_000;
    const maxAllowedMs = nowMs + maxWindowMinutes * 60_000;
    if (parsedExpiresAtMs < minAllowedMs || parsedExpiresAtMs > maxAllowedMs) {
      throw new ControlCenterError(
        'ERR_VALIDATION',
        `Preset '${spec.id}' requires expiresAt within [${minWindowMinutes}, ${maxWindowMinutes}] minutes from now`,
        { statusCode: 400 },
      );
    }
    expiresAt = input.expiresAt;
  } else {
    expiresAt = new Date(Date.now() + ttlMinutes * 60_000).toISOString();
  }

  return {
    preset: spec.id,
    riskNotice: spec.riskNotice,
    bridgePayload: {
      accountId: input.accountId,
      tokenIds: input.tokenIds,
      aliasIds: input.aliasIds,
      actions,
      budgetTotal,
      expiresAt,
      approvalMode,
      rateLimit: {
        count: rateLimit.count,
        periodSeconds: rateLimit.periodSeconds,
      },
      allowMultiAliasPersonal,
      ...(input.allowUnthrottledPersonal !== undefined
        ? { allowUnthrottledPersonal: input.allowUnthrottledPersonal }
        : {}),
      stepUp: input.stepUp,
    },
  };
}
