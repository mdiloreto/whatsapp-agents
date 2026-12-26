import { z } from 'zod';

export const GATEWAY_V1_1_CAPABILITIES = [
  'read_alias_scoping',
  'participant_alias_id',
  'message_origin',
  'quoted_message_id',
  'wait_alias_filter',
  'cursor_gap_signal',
  'rolling_rate_mandates',
  'account_alias_idempotency',
] as const;

export const GatewayV11CapabilitySchema = z.enum(GATEWAY_V1_1_CAPABILITIES);
export type GatewayV11Capability = z.infer<typeof GatewayV11CapabilitySchema>;

export const GATEWAY_V1_2_CAPABILITIES = [
  'owner_group_create',
  'structured_menu_options',
  'account_role_metadata',
] as const;

export const GatewayV12CapabilitySchema = z.enum(GATEWAY_V1_2_CAPABILITIES);
export type GatewayV12Capability = z.infer<typeof GatewayV12CapabilitySchema>;

export const GATEWAY_CAPABILITIES = [
  ...GATEWAY_V1_1_CAPABILITIES,
  ...GATEWAY_V1_2_CAPABILITIES,
] as const;

export const GatewayCapabilitySchema = z.enum(GATEWAY_CAPABILITIES);
export type GatewayCapability = z.infer<typeof GatewayCapabilitySchema>;

export const DEFAULT_STRICT_REQUIRED_CAPABILITIES = Object.freeze([
  'read_alias_scoping',
  'participant_alias_id',
  'message_origin',
  'quoted_message_id',
  'wait_alias_filter',
  'cursor_gap_signal',
  'account_alias_idempotency',
] as const);

export const DEFAULT_V1_2_REQUIRED_CAPABILITIES = Object.freeze([
  ...DEFAULT_STRICT_REQUIRED_CAPABILITIES,
  ...GATEWAY_V1_2_CAPABILITIES,
] as const);

export const ACCOUNT_ROLES = ['bot', 'personal'] as const;
export const AccountRoleSchema = z.enum(ACCOUNT_ROLES);
export type AccountRole = z.infer<typeof AccountRoleSchema>;
export const DEFAULT_ACCOUNT_ROLE: AccountRole = 'bot';

export const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/;
export const MAX_WAIT_TIMEOUT_SECONDS = 45;
export const MAX_WAIT_MESSAGES = 100;
export const MAX_MESSAGE_FILTER_ALIAS_IDS = 64;

export const ALLOWED_MEDIA_MIME_TYPES = [
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/webp',
  'audio/ogg',
] as const;

export const AllowedMediaMimeTypeSchema = z.enum(ALLOWED_MEDIA_MIME_TYPES);
export type AllowedMediaMimeType = z.infer<typeof AllowedMediaMimeTypeSchema>;

export const POLICY_PROFILES = ['read-only', 'mandate-scoped', 'group-allowlist'] as const;
export const PolicyProfileSchema = z.enum(POLICY_PROFILES);
export type PolicyProfile = z.infer<typeof PolicyProfileSchema>;

export const ACCOUNT_STATUSES = [
  'unbound',
  'disconnected',
  'connecting',
  'connected',
  'unlinked',
  'halted',
] as const;
export const AccountStatusSchema = z.enum(ACCOUNT_STATUSES);
export type AccountStatus = z.infer<typeof AccountStatusSchema>;

export const AgentAccountSummarySchema = z.strictObject({
  id: z.string().min(1),
  displayName: z.string().min(1).max(128),
  role: AccountRoleSchema.optional(),
  status: AccountStatusSchema,
  policyProfiles: z.array(PolicyProfileSchema).min(1),
  linkedAt: z.string().min(1).nullable(),
});
export type AgentAccountSummary = z.infer<typeof AgentAccountSummarySchema>;

export const ALIAS_TYPES = ['dm', 'group'] as const;
export const AliasTypeSchema = z.enum(ALIAS_TYPES);
export type AliasType = z.infer<typeof AliasTypeSchema>;

export const AgentAliasSchema = z.strictObject({
  id: z.string().min(1),
  accountId: z.string().min(1),
  alias: z.string().min(1).max(128),
  type: AliasTypeSchema,
  displayName: z.string().min(1).max(128),
  allowlisted: z.boolean(),
  source: z.enum(['owner', 'auto']).optional(),
});
export type AgentAlias = z.infer<typeof AgentAliasSchema>;

export const MESSAGE_ORIGINS = ['device', 'gateway'] as const;
export const MessageOriginSchema = z.enum(MESSAGE_ORIGINS);
export type MessageOrigin = z.infer<typeof MessageOriginSchema>;

export const GatewayUntrustedTextFieldSchema = z.strictObject({
  untrusted: z.literal(true),
  value: z.string(),
  truncated: z.boolean(),
});
export type GatewayUntrustedTextField = z.infer<typeof GatewayUntrustedTextFieldSchema>;

export const MAX_POLL_OPTIONS_COUNT = 20;

export const MENU_KINDS = ['buttons', 'list', 'native_flow'] as const;
export const MenuKindSchema = z.enum(MENU_KINDS);
export type MenuKind = z.infer<typeof MenuKindSchema>;

export const MAX_MENU_OPTIONS_COUNT = 50;
export const MAX_MENU_OPTION_ID_LENGTH = 256;
export const MAX_MENU_OPTION_LABEL_LENGTH = 256;
export const MAX_MENU_OPTION_DESCRIPTION_LENGTH = 512;
export const MAX_MENU_EXPIRES_AT_HINT_LENGTH = 64;

export const UntrustedMenuOptionSchema = z.strictObject({
  id: z.string().min(1).max(MAX_MENU_OPTION_ID_LENGTH),
  label: GatewayUntrustedTextFieldSchema,
  description: GatewayUntrustedTextFieldSchema.optional(),
});
export type UntrustedMenuOption = z.infer<typeof UntrustedMenuOptionSchema>;

export const UntrustedMenuOptionsSchema = z.strictObject({
  untrusted: z.literal(true),
  menuKind: MenuKindSchema,
  options: z.array(UntrustedMenuOptionSchema).min(1).max(MAX_MENU_OPTIONS_COUNT),
  expiresAtHint: z.string().min(1).max(MAX_MENU_EXPIRES_AT_HINT_LENGTH).optional(),
  truncated: z.boolean(),
});
export type UntrustedMenuOptions = z.infer<typeof UntrustedMenuOptionsSchema>;

export const UntrustedInboundFieldsSchema = z.strictObject({
  untrusted: z.literal(true),
  text: GatewayUntrustedTextFieldSchema.optional(),
  caption: GatewayUntrustedTextFieldSchema.optional(),
  pushName: GatewayUntrustedTextFieldSchema.optional(),
  groupSubject: GatewayUntrustedTextFieldSchema.optional(),
  groupDescription: GatewayUntrustedTextFieldSchema.optional(),
  fileName: GatewayUntrustedTextFieldSchema.optional(),
  quotedMessage: GatewayUntrustedTextFieldSchema.optional(),
  pollOptions: z.array(GatewayUntrustedTextFieldSchema).max(MAX_POLL_OPTIONS_COUNT).optional(),
  vcard: GatewayUntrustedTextFieldSchema.optional(),
  locationName: GatewayUntrustedTextFieldSchema.optional(),
  reaction: GatewayUntrustedTextFieldSchema.optional(),
  directText: z.literal(true).optional(),
  truncated: z.boolean(),
});
export type UntrustedInboundFields = z.infer<typeof UntrustedInboundFieldsSchema>;

export const AgentMessageMediaMetaSchema = z.strictObject({
  mimeType: z.string().min(1),
  sizeBytes: z.number().int().min(0).optional(),
  hasMedia: z.literal(true),
});
export type AgentMessageMediaMeta = z.infer<typeof AgentMessageMediaMetaSchema>;

export const AgentMessageSchema = z.strictObject({
  messageId: z.string().min(1),
  accountId: z.string().min(1),
  aliasId: z.string().min(1),
  direction: z.enum(['inbound', 'outbound']),
  origin: MessageOriginSchema,
  participantAliasId: z.string().min(1).optional(),
  quotedMessageId: z.string().min(1).optional(),
  timestamp: z.string().min(1),
  cursor: z.string().min(1),
  untrusted: z.literal(true),
  fields: UntrustedInboundFieldsSchema,
  media: AgentMessageMediaMetaSchema.optional(),
  menuOptions: UntrustedMenuOptionsSchema.optional(),
});
export type AgentMessage = z.infer<typeof AgentMessageSchema>;

export const OUTBOX_STATUSES = [
  'pending_approval',
  'queued',
  'claimed',
  'dispatched',
  'server_ack',
  'delivered',
  'read',
  'failed_prewrite',
  'failed',
  'uncertain',
  'cancelled',
] as const;
export const OutboxStatusSchema = z.enum(OUTBOX_STATUSES);
export type GatewayOutboxStatus = z.infer<typeof OutboxStatusSchema>;

export const OUTBOX_CANCEL_REASONS = [
  'owner_rejected',
  'agent_cancelled',
  'policy_reeval',
] as const;
export const OutboxCancelReasonSchema = z.enum(OUTBOX_CANCEL_REASONS);
export type OutboxCancelReason = z.infer<typeof OutboxCancelReasonSchema>;

export const OUTBOX_APPROVAL_REASONS = [
  'default_policy',
  'group_send',
  'lethal_trifecta',
  'media_send',
] as const;
export const OutboxApprovalReasonSchema = z.enum(OUTBOX_APPROVAL_REASONS);
export type OutboxApprovalReason = z.infer<typeof OutboxApprovalReasonSchema>;

export const OUTBOX_ACTIONS = ['send:text', 'send:media', 'send:menu'] as const;
export const OutboxActionSchema = z.enum(OUTBOX_ACTIONS);
export type OutboxAction = z.infer<typeof OutboxActionSchema>;

export const MANDATE_ACTIONS = [
  'send:text',
  'send:media',
  'send:menu',
  'media:download',
] as const;
export const MandateActionSchema = z.enum(MANDATE_ACTIONS);
export type MandateAction = z.infer<typeof MandateActionSchema>;

export const MANDATE_APPROVAL_MODES = ['required', 'auto'] as const;
export const MandateApprovalModeSchema = z.enum(MANDATE_APPROVAL_MODES);
export type MandateApprovalMode = z.infer<typeof MandateApprovalModeSchema>;

export const MandateRateLimitSchema = z.strictObject({
  count: z.number().int().min(1).max(10_000),
  periodSeconds: z.number().int().min(60).max(7_776_000),
});
export type MandateRateLimit = z.infer<typeof MandateRateLimitSchema>;

export const MandateSchema = z.strictObject({
  id: z.string().min(1),
  version: z.number().int().min(1),
  previousMandateId: z.string().min(1).nullable(),
  accountId: z.string().min(1),
  tokenIds: z.array(z.string().min(1)).min(1),
  aliasIds: z.array(z.string().min(1)).min(1),
  actions: z.array(MandateActionSchema).min(1),
  budgetTotal: z.number().int().min(0),
  budgetRemaining: z.number().int().min(0),
  expiresAt: z.string().min(1),
  revokedAt: z.string().min(1).nullable(),
  approvalMode: MandateApprovalModeSchema,
  rateLimit: MandateRateLimitSchema.nullable().optional(),
  rateUsedInWindow: z.number().int().min(0).nullable().optional(),
  expiringSoon: z.boolean().optional(),
  lowBudget: z.boolean().optional(),
  createdAt: z.string().min(1),
});
export type Mandate = z.infer<typeof MandateSchema>;

export const AgentElevationSummarySchema = z.strictObject({
  id: z.string().min(1),
  accountId: z.string().min(1),
  actions: z.array(OutboxActionSchema).min(1),
  targetMode: z.enum(['whitelist', 'all_except_blacklist']),
  aliasIds: z.array(z.string().min(1)),
  budgetTotal: z.number().int().min(1).max(100),
  budgetRemaining: z.number().int().min(0).max(100),
  rateLimit: z.strictObject({
    count: z.number().int().min(1).max(1000),
    periodSeconds: z.number().int().min(60).max(3600),
  }).nullable().optional(),
  rateUsedInWindow: z.number().int().min(0).nullable().optional(),
  approvalMode: MandateApprovalModeSchema,
  expiresAt: z.string().min(1),
  createdAt: z.string().min(1),
});
export type AgentElevationSummary = z.infer<typeof AgentElevationSummarySchema>;

export const GATEWAY_ERROR_CODES = [
  'ERR_VALIDATION',
  'ERR_MEDIA_INVALID',
  'ERR_UNAUTHORIZED',
  'ERR_FORBIDDEN',
  'ERR_POLICY_DENIED',
  'ERR_FORBIDDEN_SELF_CHAT',
  'ERR_MANDATE_EXPIRED',
  'ERR_MANDATE_REVOKED',
  'ERR_MANDATE_BUDGET_EXCEEDED',
  'ERR_APPROVAL_REQUIRED',
  'ERR_STEP_UP_REQUIRED',
  'ERR_STEP_UP_INVALID',
  'ERR_NOT_FOUND',
  'ERR_IDEMPOTENCY_CONFLICT',
  'ERR_OUTBOX_DUPLICATE',
  'ERR_OUTBOX_NOT_CANCELLABLE',
  'ERR_OUTBOX_UNCERTAIN',
  'ERR_SLOT_UNAVAILABLE',
  'ERR_ACCOUNT_NOT_LINKED',
  'ERR_STEP_UP_NOT_ENROLLED',
  'ERR_PAYLOAD_TOO_LARGE',
  'ERR_SECRET_TRIPWIRE',
  'ERR_MEDIA_TOO_LARGE',
  'ERR_MEDIA_QUOTA_EXCEEDED',
  'ERR_RATE_LIMITED',
  'ERR_UNSUPPORTED_OPERATION',
  'ERR_SLOT_OFFLINE',
  'ERR_TRANSPORT_DISCONNECTED',
] as const;

export const GatewayErrorCodeSchema = z.enum(GATEWAY_ERROR_CODES);
export type GatewayErrorCode = z.infer<typeof GatewayErrorCodeSchema>;

export const SDK_ONLY_ERROR_CODES = [
  'ERR_CAPABILITY_GATE_FAILED',
  'ERR_INSTANCE_LOCKED',
  'ERR_SECRET_PERMISSIONS',
  'ERR_SECRET_INVALID',
  'ERR_INVALID_URL',
  'ERR_FORBIDDEN_TOOL_NAME',
  'ERR_FORBIDDEN_SCOPE',
  'ERR_PERSONAL_ACCOUNT_POLICY',
  'ERR_DELIVERY_CHANNEL_FAILED',
  'ERR_PROACTIVE_CLIENT_MISSING',
  'ERR_GATEWAY_PROTOCOL',
  'ERR_GATEWAY_TIMEOUT',
  'ERR_INTERNAL',
] as const;

export const AGENT_SDK_ERROR_CODES = [...GATEWAY_ERROR_CODES, ...SDK_ONLY_ERROR_CODES] as const;
export const AgentSdkErrorCodeSchema = z.enum(AGENT_SDK_ERROR_CODES);
export type AgentSdkErrorCode = z.infer<typeof AgentSdkErrorCodeSchema>;

export const OutboxStatusViewSchema = z.strictObject({
  outboxId: z.string().min(1),
  accountId: z.string().min(1),
  aliasId: z.string().min(1),
  action: OutboxActionSchema,
  status: OutboxStatusSchema,
  messageId: z.string().min(1).nullable(),
  approvalReason: OutboxApprovalReasonSchema.optional(),
  cancelReason: OutboxCancelReasonSchema.optional(),
  errorCode: GatewayErrorCodeSchema.optional(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});
export type OutboxStatusView = z.infer<typeof OutboxStatusViewSchema>;

// ============================================================================
// Gateway V1.1 / V1.2 MCP Tool Input & Output Contracts
// ============================================================================

export const WaAccountsListOutputSchema = z.strictObject({
  accounts: z.array(AgentAccountSummarySchema),
  gatewayCapabilities: z.array(z.string().min(1)).optional(),
  readAliasIds: z.array(z.string().min(1)).nullable().optional(),
  identityAliasIds: z.array(z.string().min(1)).nullable().optional(),
});
export type WaAccountsListOutput = z.infer<typeof WaAccountsListOutputSchema>;

export const WaAliasesListOutputSchema = z.strictObject({
  accountId: z.string().min(1),
  aliases: z.array(AgentAliasSchema),
  nextCursor: z.string().nullable().optional(),
});
export type WaAliasesListOutput = z.infer<typeof WaAliasesListOutputSchema>;

export const WaMessagesListInputSchema = z.strictObject({
  accountId: z.string().min(1),
  aliasId: z.string().min(1).optional(),
  aliasIds: z.array(z.string().min(1)).min(1).max(MAX_MESSAGE_FILTER_ALIAS_IDS).optional(),
  cursor: z.string().min(1).optional(),
  limit: z.number().int().min(1).max(MAX_WAIT_MESSAGES).optional(),
});
export type WaMessagesListInput = z.infer<typeof WaMessagesListInputSchema>;

export const WaMessagesListOutputSchema = z.strictObject({
  accountId: z.string().min(1),
  messages: z.array(AgentMessageSchema),
  nextCursor: z.string().nullable(),
  cursorExpired: z.boolean(),
});
export type WaMessagesListOutput = z.infer<typeof WaMessagesListOutputSchema>;

export const WaMessagesWaitInputSchema = z.strictObject({
  accountId: z.string().min(1),
  aliasId: z.string().min(1).optional(),
  aliasIds: z.array(z.string().min(1)).min(1).max(MAX_MESSAGE_FILTER_ALIAS_IDS).optional(),
  cursor: z.string().min(1).optional(),
  timeoutSeconds: z.number().int().min(1).max(MAX_WAIT_TIMEOUT_SECONDS).optional(),
  limit: z.number().int().min(1).max(MAX_WAIT_MESSAGES).optional(),
});
export type WaMessagesWaitInput = z.infer<typeof WaMessagesWaitInputSchema>;

export const WaMessagesWaitOutputSchema = z.strictObject({
  accountId: z.string().min(1),
  messages: z.array(AgentMessageSchema),
  cursor: z.string().nullable(),
  timedOut: z.boolean(),
  cursorExpired: z.boolean(),
});
export type WaMessagesWaitOutput = z.infer<typeof WaMessagesWaitOutputSchema>;

export const WaSendTextInputSchema = z.strictObject({
  accountId: z.string().min(1),
  aliasId: z.string().min(1),
  text: z.string().min(1).max(4096),
  idempotencyKey: z.string().min(1).max(128),
  quotedMessageId: z.string().min(1).optional(),
  mandateId: z.string().min(1).optional(),
});
export type WaSendTextInput = z.infer<typeof WaSendTextInputSchema>;

export const WaSendTextOutputSchema = z.strictObject({
  outboxId: z.string().min(1),
  status: OutboxStatusSchema,
  messageId: z.string().min(1).optional(),
  approvalReason: OutboxApprovalReasonSchema.optional(),
  replayed: z.boolean(),
});
export type WaSendTextOutput = z.infer<typeof WaSendTextOutputSchema>;

export const WaMenuReplyInputSchema = z.strictObject({
  accountId: z.string().min(1),
  aliasId: z.string().min(1),
  targetMessageId: z.string().min(1),
  selectedOptionId: z.string().min(1).max(MAX_MENU_OPTION_ID_LENGTH),
  selectedText: z.string().min(1).max(MAX_MENU_OPTION_LABEL_LENGTH).optional(),
  idempotencyKey: z.string().min(1).max(128),
  mandateId: z.string().min(1).optional(),
});
export type WaMenuReplyInput = z.infer<typeof WaMenuReplyInputSchema>;

export const WaMenuReplyOutputSchema = z.strictObject({
  outboxId: z.string().min(1),
  status: OutboxStatusSchema,
  messageId: z.string().min(1).optional(),
  approvalReason: OutboxApprovalReasonSchema.optional(),
  replayed: z.boolean(),
});
export type WaMenuReplyOutput = z.infer<typeof WaMenuReplyOutputSchema>;

export const WaMediaDownloadInputSchema = z.strictObject({
  accountId: z.string().min(1),
  messageId: z.string().min(1),
});
export type WaMediaDownloadInput = z.infer<typeof WaMediaDownloadInputSchema>;

export const WaMediaDownloadOutputSchema = z.strictObject({
  messageId: z.string().min(1),
  mimeType: AllowedMediaMimeTypeSchema,
  sha256: z.string().regex(SHA256_HEX_REGEX),
  sizeBytes: z.number().int().min(1),
  fileName: z.string().min(1).max(255),
  contentBase64: z.string().min(1),
});
export type WaMediaDownloadOutput = z.infer<typeof WaMediaDownloadOutputSchema>;

export const WaMandatesListOutputSchema = z.strictObject({
  accountId: z.string().min(1),
  mandates: z.array(MandateSchema),
  elevations: z.array(AgentElevationSummarySchema).optional(),
});
export type WaMandatesListOutput = z.infer<typeof WaMandatesListOutputSchema>;

export const WaOutboxStatusInputSchema = z.strictObject({
  accountId: z.string().min(1),
  outboxId: z.string().min(1),
});
export type WaOutboxStatusInput = z.infer<typeof WaOutboxStatusInputSchema>;

export const WaOutboxStatusOutputSchema = z.strictObject({
  item: OutboxStatusViewSchema,
});
export type WaOutboxStatusOutput = z.infer<typeof WaOutboxStatusOutputSchema>;

// ============================================================================
// Domain MCP Scopes (I1 / I4) & Untrusted Text (I5)
// ============================================================================

export const DOMAIN_MCP_SCOPES = ['read', 'propose', 'notify'] as const;
export const DomainMcpScopeSchema = z.enum(DOMAIN_MCP_SCOPES);
export type DomainMcpScope = z.infer<typeof DomainMcpScopeSchema>;

export const FORBIDDEN_DOMAIN_SCOPES = Object.freeze(['channel', 'confirm'] as const);

export const UntrustedTextSchema = z.strictObject({
  untrusted: z.literal(true),
  text: z.string(),
});
export interface UntrustedText {
  readonly untrusted: true;
  readonly text: string;
}

// ============================================================================
// Structured Error Class
// ============================================================================

export interface AgentSdkErrorSpec {
  readonly httpStatus: number;
  readonly retryable: boolean;
  readonly defaultMessage: string;
}

export const AGENT_SDK_ERROR_REGISTRY: Readonly<Record<AgentSdkErrorCode, AgentSdkErrorSpec>> =
  Object.freeze({
    ERR_VALIDATION: { httpStatus: 400, retryable: false, defaultMessage: 'Request validation failed' },
    ERR_MEDIA_INVALID: { httpStatus: 400, retryable: false, defaultMessage: 'Media payload invalid' },
    ERR_UNAUTHORIZED: { httpStatus: 401, retryable: false, defaultMessage: 'Authentication required or token invalid' },
    ERR_FORBIDDEN: { httpStatus: 403, retryable: false, defaultMessage: 'Access to requested resource is forbidden' },
    ERR_POLICY_DENIED: { httpStatus: 403, retryable: false, defaultMessage: 'Operation denied by policy or scope' },
    ERR_FORBIDDEN_SELF_CHAT: { httpStatus: 403, retryable: false, defaultMessage: 'Self-chat is unconditionally forbidden' },
    ERR_MANDATE_EXPIRED: { httpStatus: 403, retryable: false, defaultMessage: 'Mandate has expired' },
    ERR_MANDATE_REVOKED: { httpStatus: 403, retryable: false, defaultMessage: 'Mandate has been revoked' },
    ERR_MANDATE_BUDGET_EXCEEDED: { httpStatus: 403, retryable: false, defaultMessage: 'Mandate budget exceeded' },
    ERR_APPROVAL_REQUIRED: { httpStatus: 403, retryable: false, defaultMessage: 'Operation requires owner approval' },
    ERR_STEP_UP_REQUIRED: { httpStatus: 403, retryable: false, defaultMessage: 'Operation requires step-up confirmation' },
    ERR_STEP_UP_INVALID: { httpStatus: 403, retryable: false, defaultMessage: 'Step-up confirmation invalid' },
    ERR_NOT_FOUND: { httpStatus: 404, retryable: false, defaultMessage: 'Requested resource not found' },
    ERR_IDEMPOTENCY_CONFLICT: { httpStatus: 409, retryable: false, defaultMessage: 'Idempotency key reused with different payload' },
    ERR_OUTBOX_DUPLICATE: { httpStatus: 409, retryable: false, defaultMessage: 'Outbox item already recorded' },
    ERR_OUTBOX_NOT_CANCELLABLE: { httpStatus: 409, retryable: false, defaultMessage: 'Outbox item is not cancellable' },
    ERR_OUTBOX_UNCERTAIN: { httpStatus: 409, retryable: false, defaultMessage: 'Outbox delivery state is uncertain' },
    ERR_SLOT_UNAVAILABLE: { httpStatus: 409, retryable: false, defaultMessage: 'Transport slot unavailable' },
    ERR_ACCOUNT_NOT_LINKED: { httpStatus: 409, retryable: false, defaultMessage: 'Account is not linked' },
    ERR_STEP_UP_NOT_ENROLLED: { httpStatus: 412, retryable: false, defaultMessage: 'Owner step-up factor not enrolled' },
    ERR_PAYLOAD_TOO_LARGE: { httpStatus: 413, retryable: false, defaultMessage: 'Request body exceeds allowed limit' },
    ERR_SECRET_TRIPWIRE: { httpStatus: 422, retryable: false, defaultMessage: 'Outbound content matched secret tripwire' },
    ERR_MEDIA_TOO_LARGE: { httpStatus: 422, retryable: false, defaultMessage: 'Media size exceeds allowed maximum' },
    ERR_MEDIA_QUOTA_EXCEEDED: { httpStatus: 429, retryable: false, defaultMessage: 'Media staging quota exceeded' },
    ERR_RATE_LIMITED: { httpStatus: 429, retryable: true, defaultMessage: 'Rate limit exceeded' },
    ERR_UNSUPPORTED_OPERATION: { httpStatus: 501, retryable: false, defaultMessage: 'Operation not supported' },
    ERR_SLOT_OFFLINE: { httpStatus: 503, retryable: true, defaultMessage: 'Transport slot is offline' },
    ERR_TRANSPORT_DISCONNECTED: { httpStatus: 503, retryable: true, defaultMessage: 'Gateway transport disconnected' },
    ERR_CAPABILITY_GATE_FAILED: { httpStatus: 503, retryable: false, defaultMessage: 'Gateway startup capability gate failed' },
    ERR_INSTANCE_LOCKED: { httpStatus: 409, retryable: false, defaultMessage: 'Agent store is already locked by another active instance' },
    ERR_SECRET_PERMISSIONS: { httpStatus: 500, retryable: false, defaultMessage: 'Secret file has overly permissive filesystem permissions' },
    ERR_SECRET_INVALID: { httpStatus: 500, retryable: false, defaultMessage: 'Secret file is empty or invalid' },
    ERR_INVALID_URL: { httpStatus: 400, retryable: false, defaultMessage: 'URL or bind host is invalid or non-loopback' },
    ERR_FORBIDDEN_TOOL_NAME: { httpStatus: 500, retryable: false, defaultMessage: 'Tool name violates I1/I4 security invariants' },
    ERR_FORBIDDEN_SCOPE: { httpStatus: 500, retryable: false, defaultMessage: 'Token or tool scope violates I1/I4 security invariants' },
    ERR_PERSONAL_ACCOUNT_POLICY: { httpStatus: 403, retryable: false, defaultMessage: 'Operation violates personal account safety policy; use a dedicated bot account or explicit owner override' },
    ERR_DELIVERY_CHANNEL_FAILED: { httpStatus: 500, retryable: false, defaultMessage: 'Output delivery channel dispatch failed' },
    ERR_PROACTIVE_CLIENT_MISSING: { httpStatus: 500, retryable: false, defaultMessage: 'Proactive send-only gateway client is not configured' },
    ERR_GATEWAY_PROTOCOL: { httpStatus: 502, retryable: false, defaultMessage: 'Invalid or unexpected gateway MCP protocol response' },
    ERR_GATEWAY_TIMEOUT: { httpStatus: 504, retryable: true, defaultMessage: 'Gateway MCP request timed out' },
    ERR_INTERNAL: { httpStatus: 500, retryable: false, defaultMessage: 'Internal agent SDK error' },
  });

export const MANDATE_BLOCKING_ERROR_CODES: ReadonlySet<AgentSdkErrorCode> = new Set<AgentSdkErrorCode>([
  'ERR_MANDATE_EXPIRED',
  'ERR_MANDATE_REVOKED',
  'ERR_MANDATE_BUDGET_EXCEEDED',
  'ERR_POLICY_DENIED',
  'ERR_FORBIDDEN',
]);

export const AgentSdkErrorEnvelopeSchema = z.strictObject({
  code: AgentSdkErrorCodeSchema,
  message: z.string().min(1),
  retryable: z.boolean(),
  details: z.record(z.string(), z.unknown()).optional(),
});
export type AgentSdkErrorEnvelope = z.infer<typeof AgentSdkErrorEnvelopeSchema>;

export interface AgentSdkErrorOptions {
  readonly httpStatus?: number;
  readonly retryable?: boolean;
  readonly details?: Record<string, unknown>;
  readonly cause?: unknown;
}

export class AgentSdkError extends Error {
  public readonly code: AgentSdkErrorCode;
  public readonly httpStatus: number;
  public readonly retryable: boolean;
  public readonly details?: Record<string, unknown>;

  public constructor(
    code: AgentSdkErrorCode,
    message?: string,
    options?: AgentSdkErrorOptions,
  ) {
    const spec = AGENT_SDK_ERROR_REGISTRY[code];
    super(message ?? spec.defaultMessage, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'AgentSdkError';
    this.code = code;
    this.httpStatus = options?.httpStatus ?? spec.httpStatus;
    this.retryable = options?.retryable ?? spec.retryable;
    if (options?.details !== undefined) {
      this.details = options.details;
    }
    Object.setPrototypeOf(this, new.target.prototype);
  }

  public toEnvelope(): AgentSdkErrorEnvelope {
    const envelope: AgentSdkErrorEnvelope = {
      code: this.code,
      message: this.message,
      retryable: this.retryable,
    };
    if (this.details !== undefined) {
      envelope.details = this.details;
    }
    return envelope;
  }

  public toJSON(): AgentSdkErrorEnvelope {
    return this.toEnvelope();
  }
}

export function isAgentSdkError(value: unknown): value is AgentSdkError {
  return value instanceof AgentSdkError;
}

export function normalizeAccountRole(role?: AccountRole | null): AccountRole {
  if (role === undefined || role === null) {
    return DEFAULT_ACCOUNT_ROLE;
  }
  const parsed = AccountRoleSchema.safeParse(role);
  if (!parsed.success) {
    const rawRole: unknown = role;
    throw new AgentSdkError(
      'ERR_VALIDATION',
      `Invalid account role: expected 'bot' or 'personal'`,
      { details: { field: 'role', value: String(rawRole) } },
    );
  }
  return parsed.data;
}

export function assertValidDomainMcpScope(scope: unknown): DomainMcpScope {
  const parsed = DomainMcpScopeSchema.safeParse(scope);
  if (!parsed.success) {
    throw new AgentSdkError(
      'ERR_FORBIDDEN_SCOPE',
      `Invalid or forbidden domain MCP scope: ${String(scope)}. Allowed scopes are: ${DOMAIN_MCP_SCOPES.join(', ')}`,
      { details: { scope: String(scope), allowedScopes: DOMAIN_MCP_SCOPES } },
    );
  }
  return parsed.data;
}

export function assertAllowedDomainToolName(toolName: string): void {
  const normalized = toolName.trim().toLowerCase();
  if (normalized.length === 0) {
    throw new AgentSdkError('ERR_VALIDATION', 'Domain MCP tool name must be non-empty');
  }
  if (normalized.includes('channel_handle_inbound') || normalized.includes('confirm')) {
    throw new AgentSdkError(
      'ERR_FORBIDDEN_TOOL_NAME',
      `Forbidden domain MCP tool name '${toolName}': violates I1/I4 (no *confirm* or *channel_handle_inbound* MCP tools)`,
      { details: { toolName } },
    );
  }
}
