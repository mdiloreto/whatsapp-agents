import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import {
  CLIENT_DEFAULT_FILENAMES,
  resolveClientConfigPath,
  type ClientName,
  type PlatformEnv,
} from './client-paths.js';

export const PROFILE_NAMES = ['wa-reader', 'ops', 'negotiator', 'hermes'] as const;
export const ProfileNameSchema = z.enum(PROFILE_NAMES);
export type ProfileName = z.infer<typeof ProfileNameSchema>;

export const SERVER_KINDS = ['wa-gateway', 'domain-agent'] as const;
export const ServerKindSchema = z.enum(SERVER_KINDS);
export type ServerKind = z.infer<typeof ServerKindSchema>;

export const SERVER_SCOPES = [
  'read',
  'propose',
  'notify',
  'mandates:read',
  'send:text',
  'send:media',
  'send:menu',
  'media:stage',
  'media:download',
  'outbox:cancel',
] as const;
export type ServerScope = (typeof SERVER_SCOPES)[number];

export const WRITE_ADJACENT_DOMAIN_SCOPES: ReadonlySet<string> = new Set(['propose', 'notify']);
export const FORBIDDEN_SCOPES: ReadonlySet<string> = new Set(['confirm', 'channel']);

export const TransportModeSchema = z.enum(['loopback', 'container']);
export type TransportMode = z.infer<typeof TransportModeSchema>;

export const ClientTransportSchema = z.enum(['http', 'stdio']);
export type ClientTransport = z.infer<typeof ClientTransportSchema>;

export type McpSyncErrorCode =
  | 'ERR_INVARIANT_I7'
  | 'ERR_INVALID_URL'
  | 'ERR_LITERAL_SECRET'
  | 'ERR_INVALID_PROFILE'
  | 'ERR_INVALID_CONFIG'
  | 'ERR_INVALID_SKILL_BUNDLE'
  | 'ERR_CLI_ARGS';

export class McpSyncError extends Error {
  readonly code: McpSyncErrorCode;

  constructor(code: McpSyncErrorCode, message: string) {
    super(message);
    this.name = 'McpSyncError';
    this.code = code;
  }
}

export const McpServerSpecSchema = z.object({
  id: z.string().min(1),
  tomlKey: z.string().min(1),
  kind: ServerKindSchema,
  url: z.string().min(1),
  scopes: z.array(z.string().min(1)),
  transport: ClientTransportSchema.default('http'),
  tokenEnvVar: z.string().min(1),
  tokenFile: z.string().optional(),
  stdioCommand: z.string().optional(),
  stdioArgs: z.array(z.string()).optional(),
  timeoutSeconds: z.number().int().positive().optional(),
  aliasScope: z.array(z.string()).optional(),
  extraHeaders: z.record(z.string(), z.string()).optional(),
});

export interface McpServerSpec {
  readonly id: string;
  readonly tomlKey: string;
  readonly kind: ServerKind;
  readonly url: string;
  readonly scopes: readonly string[];
  readonly transport: ClientTransport;
  readonly tokenEnvVar: string;
  readonly tokenFile?: string;
  readonly stdioCommand?: string;
  readonly stdioArgs?: readonly string[];
  readonly timeoutSeconds?: number;
  readonly aliasScope?: readonly string[];
  readonly extraHeaders?: Readonly<Record<string, string>>;
}

export const McpProfileSchema = z.object({
  name: ProfileNameSchema,
  description: z.string().min(1),
  transportMode: TransportModeSchema.default('loopback'),
  allowedContainerHosts: z.array(z.string()).optional(),
  servers: z.array(McpServerSpecSchema),
  managedServerIds: z.array(z.string()).optional(),
  managedTomlKeys: z.array(z.string()).optional(),
  sandboxReminder: z.string().optional(),
});

export interface McpProfile {
  readonly name: ProfileName;
  readonly description: string;
  readonly transportMode: TransportMode;
  readonly allowedContainerHosts?: readonly string[];
  readonly servers: readonly McpServerSpec[];
  readonly managedServerIds?: readonly string[];
  readonly managedTomlKeys?: readonly string[];
  readonly sandboxReminder?: string;
}

export interface WaReaderProfileOptions {
  readonly waGatewayUrl?: string;
  readonly waGatewayHost?: string;
  readonly waGatewayPort?: number;
  readonly tokenEnvVar?: string;
  readonly useStdioBridge?: boolean;
  readonly tokenFile?: string;
  readonly stdioBridgeScript?: string;
  readonly transportMode?: TransportMode;
  readonly allowedContainerHosts?: readonly string[];
  readonly timeoutSeconds?: number;
  readonly managedServerIds?: readonly string[];
  readonly managedTomlKeys?: readonly string[];
  readonly extraServers?: readonly McpServerSpec[];
}

export interface OpsProfileOptions {
  readonly transportMode?: TransportMode;
  readonly allowedContainerHosts?: readonly string[];
  readonly description?: string;
  readonly managedServerIds?: readonly string[];
  readonly managedTomlKeys?: readonly string[];
}

export interface HermesProfileOptions {
  readonly aliasScope: readonly string[];
  readonly domainServers?: readonly McpServerSpec[];
  readonly waGatewayUrl?: string;
  readonly waGatewayHost?: string;
  readonly waGatewayPort?: number;
  readonly waTokenEnvVar?: string;
  readonly useStdioBridge?: boolean;
  readonly tokenFile?: string;
  readonly stdioBridgeScript?: string;
  readonly transportMode?: TransportMode;
  readonly allowedContainerHosts?: readonly string[];
  readonly timeoutSeconds?: number;
  readonly description?: string;
  readonly managedServerIds?: readonly string[];
  readonly managedTomlKeys?: readonly string[];
}

export const NEGOTIATOR_MANDATE_SCOPES: ReadonlySet<string> = new Set([
  'mandates:read',
  'send:text',
  'send:media',
  'send:menu',
]);

export interface NegotiatorProfileOptions {
  readonly aliasScope: readonly string[];
  readonly waScopes?: readonly ServerScope[];
  readonly domainServers?: readonly McpServerSpec[];
  readonly waGatewayUrl?: string;
  readonly waGatewayHost?: string;
  readonly waGatewayPort?: number;
  readonly waTokenEnvVar?: string;
  readonly useStdioBridge?: boolean;
  readonly tokenFile?: string;
  readonly stdioBridgeScript?: string;
  readonly transportMode?: TransportMode;
  readonly allowedContainerHosts?: readonly string[];
  readonly timeoutSeconds?: number;
  readonly description?: string;
  readonly managedServerIds?: readonly string[];
  readonly managedTomlKeys?: readonly string[];
}

export interface LoadedServersConfig {
  readonly servers: readonly McpServerSpec[];
  readonly aliasScope?: readonly string[];
  readonly waGatewayUrl?: string;
  readonly waGatewayHost?: string;
  readonly waGatewayPort?: number;
  readonly waTokenEnvVar?: string;
  readonly transportMode?: TransportMode;
  readonly allowedContainerHosts?: readonly string[];
  readonly managedServerIds?: readonly string[];
  readonly managedTomlKeys?: readonly string[];
  readonly description?: string;
}

export const DEFAULT_STDIO_BRIDGE_SCRIPT =
  '/opt/wa-mcp-gateway/apps/mcp-server/dist/stdio-bridge.js';
export const DEFAULT_WA_TOKEN_FILE = '/home/wa-agent/.config/wa-mcp/token';
export const DEFAULT_HERMES_TIMEOUT_SECONDS = 60;
export const DEFAULT_WA_GATEWAY_PORT = 8788;

export const DEFAULT_MANAGED_SERVER_IDS: readonly string[] = ['whatsapp-gateway'];
export const DEFAULT_MANAGED_TOML_KEYS: readonly string[] = ['whatsapp_gateway'];

const ENV_VAR_NAME_REGEX = /^[A-Z][A-Z0-9_]{1,63}$/;
const SERVER_ID_REGEX = /^[a-z0-9][a-z0-9_-]{1,63}$/;
const TOML_KEY_REGEX = /^[a-z][a-z0-9_]{1,63}$/;
const CONTAINER_HOST_REGEX = /^[a-z0-9][a-z0-9.-]{0,62}[a-z0-9]$|^[a-z0-9]$/;
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['127.0.0.1', 'localhost']);
const SAFE_BEARER_HEADER_REGEX = /^Bearer (\$\{[A-Z][A-Z0-9_]{1,63}\}|\{env:[A-Z][A-Z0-9_]{1,63}\})$/;
const ABSOLUTE_PATH_REGEX = /^(?:\/|[A-Za-z]:[\\/])/;

function normalizeServerSpec(raw: z.infer<typeof McpServerSpecSchema>): McpServerSpec {
  return {
    id: raw.id,
    tomlKey: raw.tomlKey,
    kind: raw.kind,
    url: raw.url,
    scopes: raw.scopes,
    transport: raw.transport,
    tokenEnvVar: raw.tokenEnvVar,
    ...(raw.tokenFile !== undefined ? { tokenFile: raw.tokenFile } : {}),
    ...(raw.stdioCommand !== undefined ? { stdioCommand: raw.stdioCommand } : {}),
    ...(raw.stdioArgs !== undefined ? { stdioArgs: raw.stdioArgs } : {}),
    ...(raw.timeoutSeconds !== undefined ? { timeoutSeconds: raw.timeoutSeconds } : {}),
    ...(raw.aliasScope !== undefined ? { aliasScope: raw.aliasScope } : {}),
    ...(raw.extraHeaders !== undefined ? { extraHeaders: raw.extraHeaders } : {}),
  };
}

const ServersConfigObjectSchema = z.object({
  servers: z.array(McpServerSpecSchema).optional(),
  domainServers: z.array(McpServerSpecSchema).optional(),
  aliasScope: z.array(z.string()).optional(),
  waGatewayUrl: z.string().min(1).optional(),
  waGatewayHost: z.string().min(1).optional(),
  waGatewayPort: z.number().int().positive().max(65535).optional(),
  waTokenEnvVar: z.string().min(1).optional(),
  transportMode: TransportModeSchema.optional(),
  allowedContainerHosts: z.array(z.string()).optional(),
  managedServerIds: z.array(z.string()).optional(),
  managedTomlKeys: z.array(z.string()).optional(),
  description: z.string().min(1).optional(),
});

const ServersConfigFileSchema = z.union([
  z.array(McpServerSpecSchema),
  ServersConfigObjectSchema,
]);

export function loadServersConfigFile(configPath: string): LoadedServersConfig {
  if (!fs.existsSync(configPath)) {
    throw new McpSyncError('ERR_INVALID_CONFIG', `Servers config file not found: '${configPath}'.`);
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  } catch {
    throw new McpSyncError(
      'ERR_INVALID_CONFIG',
      `Servers config file '${configPath}' is not valid JSON.`,
    );
  }

  const parsed = ServersConfigFileSchema.safeParse(parsedJson);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const location = issue ? issue.path.join('.') : '';
    const detail = issue ? issue.message : 'Invalid schema';
    throw new McpSyncError(
      'ERR_INVALID_CONFIG',
      `Invalid servers config '${configPath}'${location ? ` at '${location}'` : ''}: ${detail}.`,
    );
  }

  if (Array.isArray(parsed.data)) {
    return {
      servers: parsed.data.map(normalizeServerSpec),
    };
  }

  const data = parsed.data;
  const rawServers = data.servers ?? data.domainServers ?? [];
  return {
    servers: rawServers.map(normalizeServerSpec),
    ...(data.aliasScope !== undefined ? { aliasScope: data.aliasScope } : {}),
    ...(data.waGatewayUrl !== undefined ? { waGatewayUrl: data.waGatewayUrl } : {}),
    ...(data.waGatewayHost !== undefined ? { waGatewayHost: data.waGatewayHost } : {}),
    ...(data.waGatewayPort !== undefined ? { waGatewayPort: data.waGatewayPort } : {}),
    ...(data.waTokenEnvVar !== undefined ? { waTokenEnvVar: data.waTokenEnvVar } : {}),
    ...(data.transportMode !== undefined ? { transportMode: data.transportMode } : {}),
    ...(data.allowedContainerHosts !== undefined
      ? { allowedContainerHosts: data.allowedContainerHosts }
      : {}),
    ...(data.managedServerIds !== undefined ? { managedServerIds: data.managedServerIds } : {}),
    ...(data.managedTomlKeys !== undefined ? { managedTomlKeys: data.managedTomlKeys } : {}),
    ...(data.description !== undefined ? { description: data.description } : {}),
  };
}

function buildWaGatewayUrl(options: {
  readonly waGatewayUrl?: string;
  readonly waGatewayHost?: string;
  readonly waGatewayPort?: number;
}): string {
  if (options.waGatewayUrl !== undefined) {
    return options.waGatewayUrl;
  }
  const host = options.waGatewayHost ?? '127.0.0.1';
  const port = options.waGatewayPort ?? DEFAULT_WA_GATEWAY_PORT;
  return `http://${host}:${port}/mcp`;
}

export function createWaReaderProfile(options: WaReaderProfileOptions = {}): McpProfile {
  const transportMode = options.transportMode ?? 'loopback';
  const transport: ClientTransport = options.useStdioBridge ? 'stdio' : 'http';
  const bridgeScript = options.stdioBridgeScript ?? DEFAULT_STDIO_BRIDGE_SCRIPT;
  const tokenFile = options.tokenFile ?? DEFAULT_WA_TOKEN_FILE;
  const waUrl = buildWaGatewayUrl(options);

  const waServer: McpServerSpec = {
    id: 'whatsapp-gateway',
    tomlKey: 'whatsapp_gateway',
    kind: 'wa-gateway',
    url: waUrl,
    scopes: ['read'],
    transport,
    tokenEnvVar: options.tokenEnvVar ?? 'WA_MCP_TOKEN',
    ...(transport === 'stdio'
      ? {
          tokenFile,
          stdioCommand: 'node',
          stdioArgs: [bridgeScript],
        }
      : {}),
    timeoutSeconds: options.timeoutSeconds ?? DEFAULT_HERMES_TIMEOUT_SECONDS,
  };

  const profile: McpProfile = {
    name: 'wa-reader',
    description:
      'Sandboxed WhatsApp read-only profile (wa-mcp-gateway only; zero domain write-adjacent servers).',
    transportMode,
    ...(options.allowedContainerHosts !== undefined
      ? { allowedContainerHosts: options.allowedContainerHosts }
      : {}),
    ...(options.managedServerIds !== undefined
      ? { managedServerIds: options.managedServerIds }
      : {}),
    ...(options.managedTomlKeys !== undefined ? { managedTomlKeys: options.managedTomlKeys } : {}),
    sandboxReminder:
      'SECURITY (I7/I8): Keep wa-reader strictly read-only and isolated from write-adjacent domain MCP servers; restrict access to loopback.',
    servers: [waServer, ...(options.extraServers ?? [])],
  };

  validateProfileInvariants(profile);
  return profile;
}

export function createOpsProfile(
  domainServers: readonly McpServerSpec[],
  options: OpsProfileOptions = {},
): McpProfile {
  const profile: McpProfile = {
    name: 'ops',
    description:
      options.description ??
      'Day-to-day operations profile (domain MCP servers only; zero wa-mcp-gateway read server).',
    transportMode: options.transportMode ?? 'loopback',
    ...(options.allowedContainerHosts !== undefined
      ? { allowedContainerHosts: options.allowedContainerHosts }
      : {}),
    ...(options.managedServerIds !== undefined
      ? { managedServerIds: options.managedServerIds }
      : {}),
    ...(options.managedTomlKeys !== undefined ? { managedTomlKeys: options.managedTomlKeys } : {}),
    servers: [...domainServers],
  };

  validateProfileInvariants(profile);
  return profile;
}

export function createHermesProfile(options: HermesProfileOptions): McpProfile {
  const transportMode = options.transportMode ?? 'loopback';
  const transport: ClientTransport = options.useStdioBridge ? 'stdio' : 'http';
  const bridgeScript = options.stdioBridgeScript ?? DEFAULT_STDIO_BRIDGE_SCRIPT;
  const tokenFile = options.tokenFile ?? DEFAULT_WA_TOKEN_FILE;
  const waUrl = buildWaGatewayUrl(options);

  const waServer: McpServerSpec = {
    id: 'whatsapp-gateway',
    tomlKey: 'whatsapp_gateway',
    kind: 'wa-gateway',
    url: waUrl,
    scopes: ['read'],
    transport,
    tokenEnvVar: options.waTokenEnvVar ?? 'WA_MCP_HERMES_TOKEN',
    aliasScope: [...options.aliasScope],
    ...(transport === 'stdio'
      ? {
          tokenFile,
          stdioCommand: 'node',
          stdioArgs: [bridgeScript],
        }
      : {}),
    timeoutSeconds: options.timeoutSeconds ?? DEFAULT_HERMES_TIMEOUT_SECONDS,
  };

  const profile: McpProfile = {
    name: 'hermes',
    description:
      options.description ??
      'Isolated Hermes profile (alias-scoped WA gateway + strictly read-only domain servers).',
    transportMode,
    ...(options.allowedContainerHosts !== undefined
      ? { allowedContainerHosts: options.allowedContainerHosts }
      : {}),
    ...(options.managedServerIds !== undefined
      ? { managedServerIds: options.managedServerIds }
      : {}),
    ...(options.managedTomlKeys !== undefined ? { managedTomlKeys: options.managedTomlKeys } : {}),
    servers: [waServer, ...(options.domainServers ?? [])],
  };

  validateProfileInvariants(profile);
  return profile;
}

export function createNegotiatorProfile(options: NegotiatorProfileOptions): McpProfile {
  const transportMode = options.transportMode ?? 'loopback';
  const transport: ClientTransport = options.useStdioBridge ? 'stdio' : 'http';
  const bridgeScript = options.stdioBridgeScript ?? DEFAULT_STDIO_BRIDGE_SCRIPT;
  const tokenFile = options.tokenFile ?? DEFAULT_WA_TOKEN_FILE;
  const waUrl = buildWaGatewayUrl(options);
  const waScopes: readonly ServerScope[] = options.waScopes ?? [
    'read',
    'mandates:read',
    'send:text',
    'send:menu',
  ];

  const waServer: McpServerSpec = {
    id: 'whatsapp-gateway',
    tomlKey: 'whatsapp_gateway',
    kind: 'wa-gateway',
    url: waUrl,
    scopes: [...waScopes],
    transport,
    tokenEnvVar: options.waTokenEnvVar ?? 'WA_MCP_NEGOTIATOR_TOKEN',
    aliasScope: [...options.aliasScope],
    ...(transport === 'stdio'
      ? {
          tokenFile,
          stdioCommand: 'node',
          stdioArgs: [bridgeScript],
        }
      : {}),
    timeoutSeconds: options.timeoutSeconds ?? DEFAULT_HERMES_TIMEOUT_SECONDS,
  };

  const profile: McpProfile = {
    name: 'negotiator',
    description:
      options.description ??
      'Explicitly opt-in bounded mandate negotiator profile (alias-scoped WA gateway + strictly read-only domain servers).',
    transportMode,
    ...(options.allowedContainerHosts !== undefined
      ? { allowedContainerHosts: options.allowedContainerHosts }
      : {}),
    ...(options.managedServerIds !== undefined
      ? { managedServerIds: options.managedServerIds }
      : {}),
    ...(options.managedTomlKeys !== undefined ? { managedTomlKeys: options.managedTomlKeys } : {}),
    sandboxReminder:
      'SECURITY (I7): Negotiator profile is explicitly opt-in and MUST stay bound to a narrow aliasScope and short-lived mandate; never mix with write-adjacent domain servers.',
    servers: [waServer, ...(options.domainServers ?? [])],
  };

  validateProfileInvariants(profile);
  return profile;
}

/**
 * Hard Security Invariant I7 enforcement (plus URL loopback & no-literal-secret checks).
 * Throws McpSyncError fail-closed on any violation.
 */
export function validateProfileInvariants(profile: McpProfile): void {
  if (!PROFILE_NAMES.includes(profile.name)) {
    throw new McpSyncError('ERR_INVALID_PROFILE', `Unknown profile name: '${profile.name}'.`);
  }

  if (profile.servers.length === 0) {
    throw new McpSyncError(
      'ERR_INVALID_PROFILE',
      `Profile '${profile.name}' must define at least one MCP server.`,
    );
  }

  const allowedContainerHosts = validateAllowedContainerHosts(profile);
  const seenIds = new Set<string>();
  const seenTomlKeys = new Set<string>();

  let hasWaGateway = false;
  let hasWaGatewayRead = false;
  let hasDomainAgent = false;
  const writeAdjacentDomainServers: string[] = [];
  const nonReadDomainServers: string[] = [];

  for (const server of profile.servers) {
    if (!SERVER_ID_REGEX.test(server.id)) {
      throw new McpSyncError('ERR_INVALID_PROFILE', `Invalid server id '${server.id}'.`);
    }
    if (!TOML_KEY_REGEX.test(server.tomlKey)) {
      throw new McpSyncError('ERR_INVALID_PROFILE', `Invalid server tomlKey '${server.tomlKey}'.`);
    }
    if (seenIds.has(server.id)) {
      throw new McpSyncError('ERR_INVALID_PROFILE', `Duplicate server id '${server.id}'.`);
    }
    if (seenTomlKeys.has(server.tomlKey)) {
      throw new McpSyncError('ERR_INVALID_PROFILE', `Duplicate server tomlKey '${server.tomlKey}'.`);
    }
    seenIds.add(server.id);
    seenTomlKeys.add(server.tomlKey);

    if (server.scopes.length === 0) {
      throw new McpSyncError(
        'ERR_INVALID_PROFILE',
        `Server '${server.id}' must declare at least one explicit scope.`,
      );
    }

    for (const scope of server.scopes) {
      if (FORBIDDEN_SCOPES.has(scope)) {
        throw new McpSyncError(
          'ERR_INVARIANT_I7',
          `Server '${server.id}' declares forbidden scope '${scope}' (violates I1/I4/I7).`,
        );
      }
      if (!(SERVER_SCOPES as readonly string[]).includes(scope)) {
        throw new McpSyncError(
          'ERR_INVALID_PROFILE',
          `Server '${server.id}' declares unrecognized scope '${scope}'.`,
        );
      }
    }

    validateServerUrl(server, profile.transportMode, allowedContainerHosts);
    validateServerSecretReferences(server);

    if (server.kind === 'wa-gateway') {
      hasWaGateway = true;
      if (server.scopes.includes('read')) {
        hasWaGatewayRead = true;
      }
    }

    if (server.kind === 'domain-agent') {
      hasDomainAgent = true;
      const writeScopes = server.scopes.filter((scope) => WRITE_ADJACENT_DOMAIN_SCOPES.has(scope));
      if (writeScopes.length > 0) {
        writeAdjacentDomainServers.push(`${server.id}(${writeScopes.join(',')})`);
      }
      const nonReadScopes = server.scopes.filter((scope) => scope !== 'read');
      if (nonReadScopes.length > 0) {
        nonReadDomainServers.push(`${server.id}(${nonReadScopes.join(',')})`);
      }
    }
  }

  // I7 Core Invariant: NEVER mix wa-mcp-gateway read with any domain server carrying propose or notify.
  if (hasWaGatewayRead && writeAdjacentDomainServers.length > 0) {
    throw new McpSyncError(
      'ERR_INVARIANT_I7',
      `I7 violation in profile '${profile.name}': cannot mix wa-mcp-gateway read with write-adjacent domain servers (${writeAdjacentDomainServers.join(', ')}).`,
    );
  }

  // Named profile structural invariants:
  if (profile.name === 'wa-reader') {
    if (hasDomainAgent || !hasWaGateway) {
      throw new McpSyncError(
        'ERR_INVARIANT_I7',
        "I7 violation: 'wa-reader' profile must contain ONLY wa-mcp-gateway (zero domain MCP servers).",
      );
    }
    const nonReadScopes = profile.servers.flatMap((s) => s.scopes.filter((sc) => sc !== 'read'));
    if (nonReadScopes.length > 0) {
      throw new McpSyncError(
        'ERR_INVARIANT_I7',
        `I7 violation: 'wa-reader' profile must be strictly read-only; found disallowed scopes: ${nonReadScopes.join(', ')}.`,
      );
    }
  }

  if (profile.name === 'ops' && hasWaGateway) {
    throw new McpSyncError(
      'ERR_INVARIANT_I7',
      "I7 violation: 'ops' profile must contain domain MCP servers ONLY (zero wa-mcp-gateway servers).",
    );
  }

  if (profile.name === 'negotiator') {
    if (nonReadDomainServers.length > 0) {
      throw new McpSyncError(
        'ERR_INVARIANT_I7',
        `I7 violation: 'negotiator' profile domain servers must be strictly read-only; found ${nonReadDomainServers.join(', ')}.`,
      );
    }
    const waServers = profile.servers.filter((s) => s.kind === 'wa-gateway');
    if (waServers.length === 0) {
      throw new McpSyncError(
        'ERR_INVARIANT_I7',
        "I7 violation: 'negotiator' profile must include an alias-scoped wa-gateway server with bounded mandate scopes.",
      );
    }
    for (const waServer of waServers) {
      const validAliases = (waServer.aliasScope ?? []).filter((alias) => alias.trim().length > 0);
      if (validAliases.length === 0) {
        throw new McpSyncError(
          'ERR_INVARIANT_I7',
          `I7 violation: 'negotiator' wa-gateway server '${waServer.id}' must declare an explicit non-empty aliasScope.`,
        );
      }
      const hasMandateScope = waServer.scopes.some((scope) => NEGOTIATOR_MANDATE_SCOPES.has(scope));
      if (!hasMandateScope) {
        throw new McpSyncError(
          'ERR_INVARIANT_I7',
          `I7 violation: 'negotiator' wa-gateway server '${waServer.id}' must declare at least one bounded mandate scope (${[...NEGOTIATOR_MANDATE_SCOPES].join(', ')}).`,
        );
      }
    }
  }

  if (profile.name === 'hermes') {
    if (nonReadDomainServers.length > 0) {
      throw new McpSyncError(
        'ERR_INVARIANT_I7',
        `I7 violation: 'hermes' profile domain servers must be strictly read-only; found ${nonReadDomainServers.join(', ')}.`,
      );
    }
    const waServers = profile.servers.filter((s) => s.kind === 'wa-gateway');
    if (waServers.length === 0) {
      throw new McpSyncError(
        'ERR_INVARIANT_I7',
        "I7 violation: 'hermes' profile must include an alias-scoped wa-gateway server.",
      );
    }
    for (const waServer of waServers) {
      const validAliases = (waServer.aliasScope ?? []).filter((alias) => alias.trim().length > 0);
      if (validAliases.length === 0) {
        throw new McpSyncError(
          'ERR_INVARIANT_I7',
          `I7 violation: 'hermes' wa-gateway server '${waServer.id}' must declare an explicit non-empty aliasScope.`,
        );
      }
    }
  }
}

function validateAllowedContainerHosts(profile: McpProfile): ReadonlySet<string> {
  const hosts = profile.allowedContainerHosts ?? [];
  const normalized = new Set<string>();
  for (const rawHost of hosts) {
    const host = rawHost.trim().toLowerCase();
    if (
      host.length === 0 ||
      host === '0.0.0.0' ||
      host === '::' ||
      host.includes('*') ||
      !CONTAINER_HOST_REGEX.test(host)
    ) {
      throw new McpSyncError(
        'ERR_INVALID_URL',
        `Invalid allowedContainerHosts entry '${rawHost}': must be an explicit non-wildcard container hostname.`,
      );
    }
    normalized.add(host);
  }
  return normalized;
}

function validateServerUrl(
  server: McpServerSpec,
  transportMode: TransportMode,
  allowedContainerHosts: ReadonlySet<string>,
): void {
  let parsed: URL;
  try {
    parsed = new URL(server.url);
  } catch {
    throw new McpSyncError(
      'ERR_INVALID_URL',
      `Server '${server.id}' has malformed URL '${server.url}'.`,
    );
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new McpSyncError(
      'ERR_INVALID_URL',
      `Server '${server.id}' URL must use http: or https:, got '${parsed.protocol}'.`,
    );
  }

  if (parsed.username.length > 0 || parsed.password.length > 0) {
    throw new McpSyncError(
      'ERR_LITERAL_SECRET',
      `Server '${server.id}' URL must not embed credentials.`,
    );
  }

  const host = parsed.hostname.toLowerCase();
  if (host === '0.0.0.0' || host === '::' || host === '[::]') {
    throw new McpSyncError(
      'ERR_INVALID_URL',
      `Server '${server.id}' URL host '${host}' is forbidden (never bind/target wildcard addresses).`,
    );
  }

  if (LOOPBACK_HOSTS.has(host)) {
    return;
  }

  if (transportMode === 'container' && allowedContainerHosts.has(host)) {
    return;
  }

  throw new McpSyncError(
    'ERR_INVALID_URL',
    transportMode === 'container'
      ? `Server '${server.id}' URL host '${host}' is not loopback and not in allowedContainerHosts.`
      : `Server '${server.id}' URL host '${host}' is non-loopback; only 127.0.0.1 and localhost are allowed in loopback mode.`,
  );
}

function validateServerSecretReferences(server: McpServerSpec): void {
  if (!ENV_VAR_NAME_REGEX.test(server.tokenEnvVar)) {
    throw new McpSyncError(
      'ERR_LITERAL_SECRET',
      `Server '${server.id}' tokenEnvVar '${server.tokenEnvVar}' must be a valid uppercase env var name (e.g. WA_MCP_TOKEN), never a literal secret or Bearer value.`,
    );
  }

  if (server.transport === 'stdio') {
    if (!server.stdioCommand || server.stdioCommand.trim().length === 0) {
      throw new McpSyncError(
        'ERR_INVALID_PROFILE',
        `Server '${server.id}' uses stdio transport and must specify stdioCommand.`,
      );
    }
    if (!server.stdioArgs || server.stdioArgs.length === 0) {
      throw new McpSyncError(
        'ERR_INVALID_PROFILE',
        `Server '${server.id}' uses stdio transport and must specify stdioArgs.`,
      );
    }
    if (
      !server.tokenFile ||
      !ABSOLUTE_PATH_REGEX.test(server.tokenFile) ||
      /[\r\n\0]/.test(server.tokenFile) ||
      server.tokenFile.startsWith('Bearer ')
    ) {
      throw new McpSyncError(
        'ERR_LITERAL_SECRET',
        `Server '${server.id}' stdio tokenFile must be an absolute filesystem path, never a raw token.`,
      );
    }
  }

  if (server.extraHeaders) {
    for (const [headerName, headerValue] of Object.entries(server.extraHeaders)) {
      if (headerName.toLowerCase() === 'authorization') {
        if (!SAFE_BEARER_HEADER_REGEX.test(headerValue)) {
          throw new McpSyncError(
            'ERR_LITERAL_SECRET',
            `Server '${server.id}' Authorization header must reference an env var (\${ENV} or {env:ENV}), never embed a raw bearer token.`,
          );
        }
      } else if (
        /bearer\s+\S+/i.test(headerValue) &&
        !SAFE_BEARER_HEADER_REGEX.test(headerValue)
      ) {
        throw new McpSyncError(
          'ERR_LITERAL_SECRET',
          `Server '${server.id}' header '${headerName}' appears to contain a literal bearer token.`,
        );
      }
    }
  }
}

export function assertNoLiteralSecretsInRenderedText(content: string): void {
  const bearerMatches = content.matchAll(/Bearer\s+([^\s"',]+)/gi);
  for (const match of bearerMatches) {
    const tokenExpr = match[1] ?? '';
    const isEnvRef =
      /^\$\{[A-Z][A-Z0-9_]{1,63}\}$/.test(tokenExpr) ||
      /^\{env:[A-Z][A-Z0-9_]{1,63}\}$/.test(tokenExpr);
    if (!isEnvRef) {
      throw new McpSyncError(
        'ERR_LITERAL_SECRET',
        'Rendered configuration attempted to embed a literal Bearer token instead of an environment variable reference.',
      );
    }
  }
}

// --- Client Renderers ---

function stdioEnvVarsForServer(server: McpServerSpec): Record<string, string> {
  if (server.kind === 'wa-gateway') {
    return {
      WA_MCP_URL: server.url,
      WA_MCP_TOKEN_FILE: server.tokenFile ?? DEFAULT_WA_TOKEN_FILE,
    };
  }
  const prefix = server.tomlKey.toUpperCase();
  return {
    [`${prefix}_URL`]: server.url,
    [`${prefix}_TOKEN_FILE`]: server.tokenFile ?? DEFAULT_WA_TOKEN_FILE,
  };
}

function buildClaudeOrCursorServerEntry(server: McpServerSpec): Record<string, unknown> {
  if (server.transport === 'stdio') {
    return {
      type: 'stdio',
      command: server.stdioCommand ?? 'node',
      args: [...(server.stdioArgs ?? [DEFAULT_STDIO_BRIDGE_SCRIPT])],
      env: stdioEnvVarsForServer(server),
    };
  }
  return {
    type: 'http',
    url: server.url,
    headers: {
      ...(server.extraHeaders ?? {}),
      Authorization: `Bearer \${${server.tokenEnvVar}}`,
    },
  };
}

function buildGeminiServerEntry(server: McpServerSpec): Record<string, unknown> {
  if (server.transport === 'stdio') {
    return {
      command: server.stdioCommand ?? 'node',
      args: [...(server.stdioArgs ?? [DEFAULT_STDIO_BRIDGE_SCRIPT])],
      env: stdioEnvVarsForServer(server),
    };
  }
  return {
    type: 'http',
    url: server.url,
    headers: {
      ...(server.extraHeaders ?? {}),
      Authorization: `Bearer \${${server.tokenEnvVar}}`,
    },
  };
}

function buildOpenCodeServerEntry(server: McpServerSpec): Record<string, unknown> {
  if (server.transport === 'stdio') {
    return {
      type: 'local',
      command: [
        server.stdioCommand ?? 'node',
        ...(server.stdioArgs ?? [DEFAULT_STDIO_BRIDGE_SCRIPT]),
      ],
      environment: stdioEnvVarsForServer(server),
      enabled: true,
    };
  }
  return {
    type: 'remote',
    url: server.url,
    headers: {
      ...(server.extraHeaders ?? {}),
      Authorization: `Bearer {env:${server.tokenEnvVar}}`,
    },
    enabled: true,
  };
}

function formatTomlString(value: string): string {
  return JSON.stringify(value);
}

function renderCodexServerBlock(server: McpServerSpec): string {
  if (server.transport === 'stdio') {
    const cmd = server.stdioCommand ?? 'node';
    const args = server.stdioArgs ?? [DEFAULT_STDIO_BRIDGE_SCRIPT];
    const envEntries = Object.entries(stdioEnvVarsForServer(server)).map(
      ([k, v]) => `${k} = ${formatTomlString(v)}`,
    );
    return [
      `[mcp_servers.${server.tomlKey}]`,
      `command = ${formatTomlString(cmd)}`,
      `args = [${args.map((a) => formatTomlString(a)).join(', ')}]`,
      '',
      `[mcp_servers.${server.tomlKey}.env]`,
      ...envEntries,
    ].join('\n');
  }

  return [
    `[mcp_servers.${server.tomlKey}]`,
    `url = ${formatTomlString(server.url)}`,
    `bearer_token_env_var = ${formatTomlString(server.tokenEnvVar)}`,
  ].join('\n');
}

function renderHermesServerBlock(server: McpServerSpec): string {
  const timeout = server.timeoutSeconds ?? DEFAULT_HERMES_TIMEOUT_SECONDS;
  if (server.transport === 'stdio') {
    const cmd = server.stdioCommand ?? 'node';
    const args = server.stdioArgs ?? [DEFAULT_STDIO_BRIDGE_SCRIPT];
    const envLines = Object.entries(stdioEnvVarsForServer(server)).map(
      ([k, v]) => `      ${k}: ${JSON.stringify(v)}`,
    );
    return [
      `  ${server.tomlKey}:`,
      `    command: ${JSON.stringify(cmd)}`,
      '    args:',
      ...args.map((arg) => `      - ${JSON.stringify(arg)}`),
      '    env:',
      ...envLines,
      `    timeout: ${timeout}`,
    ].join('\n');
  }

  const headerLines: string[] = [];
  if (server.extraHeaders) {
    for (const [k, v] of Object.entries(server.extraHeaders)) {
      if (k.toLowerCase() !== 'authorization') {
        headerLines.push(`      ${k}: ${JSON.stringify(v)}`);
      }
    }
  }
  headerLines.push(`      Authorization: ${JSON.stringify(`Bearer \${${server.tokenEnvVar}}`)}`);

  return [
    `  ${server.tomlKey}:`,
    `    url: ${JSON.stringify(server.url)}`,
    '    headers:',
    ...headerLines,
    `    timeout: ${timeout}`,
  ].join('\n');
}

interface MergeResult {
  readonly content: string;
  readonly addedServers: readonly string[];
  readonly updatedServers: readonly string[];
  readonly removedManagedServers: readonly string[];
  readonly preservedUserServers: readonly string[];
}

function collectManagedServerIds(
  profile: McpProfile,
  extraManagedIds?: readonly string[],
): ReadonlySet<string> {
  return new Set([
    ...DEFAULT_MANAGED_SERVER_IDS,
    ...(profile.managedServerIds ?? []),
    ...(extraManagedIds ?? []),
    ...profile.servers.map((s) => s.id),
  ]);
}

function collectManagedTomlKeys(
  profile: McpProfile,
  extraManagedIds?: readonly string[],
  extraManagedTomlKeys?: readonly string[],
): ReadonlySet<string> {
  const derivedFromIds = [...(profile.managedServerIds ?? []), ...(extraManagedIds ?? [])].map(
    (id) => id.replace(/-/g, '_'),
  );
  return new Set([
    ...DEFAULT_MANAGED_TOML_KEYS,
    ...derivedFromIds,
    ...(profile.managedTomlKeys ?? []),
    ...(extraManagedTomlKeys ?? []),
    ...profile.servers.map((s) => s.tomlKey),
  ]);
}

function mergeJsonClientConfig(
  profile: McpProfile,
  existingContent: string | null,
  rootKey: 'mcpServers' | 'mcp',
  entryBuilder: (server: McpServerSpec) => Record<string, unknown>,
  defaultSchema?: string,
  extraManagedIds?: readonly string[],
): MergeResult {
  validateProfileInvariants(profile);

  let rootObj: Record<string, unknown> = {};
  if (existingContent !== null && existingContent.trim().length > 0) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(existingContent);
    } catch {
      throw new McpSyncError('ERR_INVALID_CONFIG', 'Existing JSON config is not valid JSON.');
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new McpSyncError('ERR_INVALID_CONFIG', 'Existing JSON config root must be an object.');
    }
    rootObj = { ...(parsed as Record<string, unknown>) };
  } else if (defaultSchema) {
    rootObj.$schema = defaultSchema;
  }

  const existingSectionRaw = rootObj[rootKey];
  if (
    existingSectionRaw !== undefined &&
    (typeof existingSectionRaw !== 'object' ||
      existingSectionRaw === null ||
      Array.isArray(existingSectionRaw))
  ) {
    throw new McpSyncError(
      'ERR_INVALID_CONFIG',
      `Existing JSON config '${rootKey}' property must be an object.`,
    );
  }

  const existingSection: Record<string, unknown> = existingSectionRaw
    ? { ...(existingSectionRaw as Record<string, unknown>) }
    : {};

  const targetIds = new Set(profile.servers.map((s) => s.id));
  const managedSet = collectManagedServerIds(profile, extraManagedIds);

  const addedServers: string[] = [];
  const updatedServers: string[] = [];
  const removedManagedServers: string[] = [];
  const preservedUserServers: string[] = [];

  const nextSection: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(existingSection)) {
    if (!managedSet.has(key)) {
      nextSection[key] = value;
      preservedUserServers.push(key);
    } else if (!targetIds.has(key)) {
      removedManagedServers.push(key);
    }
  }

  for (const server of profile.servers) {
    const nextEntry = entryBuilder(server);
    if (Object.prototype.hasOwnProperty.call(existingSection, server.id)) {
      if (JSON.stringify(existingSection[server.id]) !== JSON.stringify(nextEntry)) {
        updatedServers.push(server.id);
      }
    } else {
      addedServers.push(server.id);
    }
    nextSection[server.id] = nextEntry;
  }

  const mergedRoot: Record<string, unknown> = {
    ...rootObj,
    [rootKey]: nextSection,
  };

  const content = `${JSON.stringify(mergedRoot, null, 2)}\n`;
  assertNoLiteralSecretsInRenderedText(content);

  return {
    content,
    addedServers,
    updatedServers,
    removedManagedServers,
    preservedUserServers,
  };
}

function mergeCodexTomlConfig(
  profile: McpProfile,
  existingContent: string | null,
  extraManagedIds?: readonly string[],
  extraManagedTomlKeys?: readonly string[],
): MergeResult {
  validateProfileInvariants(profile);

  const targetKeys = new Set(profile.servers.map((s) => s.tomlKey));
  const managedKeys = collectManagedTomlKeys(profile, extraManagedIds, extraManagedTomlKeys);

  const existingManagedBlocks = new Map<string, string>();
  const preservedUserServers = new Set<string>();
  const keptLines: string[] = [];

  if (existingContent !== null && existingContent.trim().length > 0) {
    const lines = existingContent.replace(/\r\n/g, '\n').split('\n');
    let currentManagedKey: string | null = null;
    let currentManagedBuffer: string[] = [];

    const flushManaged = (): void => {
      if (currentManagedKey !== null) {
        const prev = existingManagedBlocks.get(currentManagedKey);
        const chunk = currentManagedBuffer.join('\n').trim();
        existingManagedBlocks.set(currentManagedKey, prev ? `${prev}\n\n${chunk}` : chunk);
        currentManagedKey = null;
        currentManagedBuffer = [];
      }
    };

    for (const line of lines) {
      const headerMatch = /^\s*\[([^\]]+)\]\s*(?:#.*)?$/.exec(line);
      if (headerMatch) {
        flushManaged();
        const sectionName = (headerMatch[1] ?? '').trim();
        const mcpMatch = /^mcp_servers\.([A-Za-z0-9_-]+)(?:\.(.+))?$/.exec(sectionName);
        if (mcpMatch) {
          const serverKey = mcpMatch[1] ?? '';
          if (managedKeys.has(serverKey)) {
            currentManagedKey = serverKey;
            currentManagedBuffer = [line];
            continue;
          }
          preservedUserServers.add(serverKey);
        }
        keptLines.push(line);
        continue;
      }

      if (currentManagedKey !== null) {
        currentManagedBuffer.push(line);
      } else {
        keptLines.push(line);
      }
    }
    flushManaged();
  }

  const addedServers: string[] = [];
  const updatedServers: string[] = [];
  const removedManagedServers: string[] = [];

  for (const key of existingManagedBlocks.keys()) {
    if (!targetKeys.has(key)) {
      removedManagedServers.push(key);
    }
  }

  const renderedBlocks = profile.servers.map((server) => {
    const block = renderCodexServerBlock(server);
    const prevBlock = existingManagedBlocks.get(server.tomlKey);
    if (prevBlock === undefined) {
      addedServers.push(server.tomlKey);
    } else if (prevBlock !== block) {
      updatedServers.push(server.tomlKey);
    }
    return block;
  });

  const prefix = keptLines.join('\n').trimEnd();
  const blocksText = renderedBlocks.join('\n\n');
  const content = prefix.length > 0 ? `${prefix}\n\n${blocksText}\n` : `${blocksText}\n`;
  assertNoLiteralSecretsInRenderedText(content);

  return {
    content,
    addedServers,
    updatedServers,
    removedManagedServers,
    preservedUserServers: [...preservedUserServers],
  };
}

function mergeHermesYamlConfig(
  profile: McpProfile,
  existingContent: string | null,
  extraManagedIds?: readonly string[],
  extraManagedTomlKeys?: readonly string[],
): MergeResult {
  validateProfileInvariants(profile);

  const targetKeys = new Set(profile.servers.map((s) => s.tomlKey));
  const managedKeys = collectManagedTomlKeys(profile, extraManagedIds, extraManagedTomlKeys);

  const preLines: string[] = [];
  const postLines: string[] = [];
  const preservedUserEntries: string[] = [];
  const preservedUserServers: string[] = [];
  const existingManagedBlocks = new Map<string, string>();

  if (existingContent !== null && existingContent.trim().length > 0) {
    const lines = existingContent.replace(/\r\n/g, '\n').split('\n');
    let state: 'before' | 'in_mcp_servers' | 'after' = 'before';
    let currentKey: string | null = null;
    let currentEntryLines: string[] = [];

    const flushEntry = (): void => {
      if (currentKey === null) return;
      const joined = currentEntryLines.join('\n').trimEnd();
      if (managedKeys.has(currentKey)) {
        existingManagedBlocks.set(currentKey, joined);
      } else {
        preservedUserServers.push(currentKey);
        preservedUserEntries.push(joined);
      }
      currentKey = null;
      currentEntryLines = [];
    };

    for (const line of lines) {
      if (state === 'before') {
        if (/^mcp_servers:\s*(?:#.*)?$/.test(line)) {
          state = 'in_mcp_servers';
          continue;
        }
        preLines.push(line);
        continue;
      }

      if (state === 'in_mcp_servers') {
        if (
          line.length > 0 &&
          !line.startsWith(' ') &&
          !line.startsWith('\t') &&
          !line.startsWith('#')
        ) {
          flushEntry();
          state = 'after';
          postLines.push(line);
          continue;
        }

        const entryHeader = /^ {2}([A-Za-z0-9_-]+):\s*(?:#.*)?$/.exec(line);
        if (entryHeader) {
          flushEntry();
          currentKey = entryHeader[1] ?? '';
          currentEntryLines = [line];
          continue;
        }

        if (currentKey !== null) {
          currentEntryLines.push(line);
        }
        continue;
      }

      postLines.push(line);
    }

    if (state === 'in_mcp_servers') {
      flushEntry();
    }
  }

  const addedServers: string[] = [];
  const updatedServers: string[] = [];
  const removedManagedServers: string[] = [];

  for (const key of existingManagedBlocks.keys()) {
    if (!targetKeys.has(key)) {
      removedManagedServers.push(key);
    }
  }

  const renderedBlocks = profile.servers.map((server) => {
    const block = renderHermesServerBlock(server);
    const prevBlock = existingManagedBlocks.get(server.tomlKey);
    if (prevBlock === undefined) {
      addedServers.push(server.tomlKey);
    } else if (prevBlock !== block) {
      updatedServers.push(server.tomlKey);
    }
    return block;
  });

  const mcpEntries = [...preservedUserEntries, ...renderedBlocks];
  const mcpSection = `mcp_servers:\n${mcpEntries.join('\n')}`;

  const sections: string[] = [];
  const trimmedPre = preLines.join('\n').trimEnd();
  if (trimmedPre.length > 0) sections.push(trimmedPre);
  sections.push(mcpSection);
  const trimmedPost = postLines.join('\n').trim();
  if (trimmedPost.length > 0) sections.push(trimmedPost);

  const content = `${sections.join('\n\n')}\n`;
  assertNoLiteralSecretsInRenderedText(content);

  return {
    content,
    addedServers,
    updatedServers,
    removedManagedServers,
    preservedUserServers,
  };
}

function mergeForClient(
  client: ClientName,
  profile: McpProfile,
  existingContent: string | null,
  managedServerIds?: readonly string[],
  managedTomlKeys?: readonly string[],
): MergeResult {
  switch (client) {
    case 'claude-desktop':
    case 'claude-code':
    case 'cursor':
      return mergeJsonClientConfig(
        profile,
        existingContent,
        'mcpServers',
        buildClaudeOrCursorServerEntry,
        undefined,
        managedServerIds,
      );
    case 'gemini':
      return mergeJsonClientConfig(
        profile,
        existingContent,
        'mcpServers',
        buildGeminiServerEntry,
        undefined,
        managedServerIds,
      );
    case 'opencode':
      return mergeJsonClientConfig(
        profile,
        existingContent,
        'mcp',
        buildOpenCodeServerEntry,
        'https://opencode.ai/config.json',
        managedServerIds,
      );
    case 'codex':
      return mergeCodexTomlConfig(profile, existingContent, managedServerIds, managedTomlKeys);
    case 'hermes':
      return mergeHermesYamlConfig(profile, existingContent, managedServerIds, managedTomlKeys);
  }
}

export function renderClaudeDesktopConfig(
  profile: McpProfile,
  existingContent: string | null = null,
  managedServerIds?: readonly string[],
): string {
  return mergeForClient('claude-desktop', profile, existingContent, managedServerIds).content;
}

export function renderClaudeCodeConfig(
  profile: McpProfile,
  existingContent: string | null = null,
  managedServerIds?: readonly string[],
): string {
  return mergeForClient('claude-code', profile, existingContent, managedServerIds).content;
}

export function renderCursorConfig(
  profile: McpProfile,
  existingContent: string | null = null,
  managedServerIds?: readonly string[],
): string {
  return mergeForClient('cursor', profile, existingContent, managedServerIds).content;
}

export function renderGeminiConfig(
  profile: McpProfile,
  existingContent: string | null = null,
  managedServerIds?: readonly string[],
): string {
  return mergeForClient('gemini', profile, existingContent, managedServerIds).content;
}

export function renderOpenCodeConfig(
  profile: McpProfile,
  existingContent: string | null = null,
  managedServerIds?: readonly string[],
): string {
  return mergeForClient('opencode', profile, existingContent, managedServerIds).content;
}

export function renderCodexConfig(
  profile: McpProfile,
  existingContent: string | null = null,
  managedTomlKeys?: readonly string[],
): string {
  return mergeForClient('codex', profile, existingContent, undefined, managedTomlKeys).content;
}

export function renderHermesConfig(
  profile: McpProfile,
  existingContent: string | null = null,
  managedTomlKeys?: readonly string[],
): string {
  return mergeForClient('hermes', profile, existingContent, undefined, managedTomlKeys).content;
}

export function renderClientConfig(
  client: ClientName,
  profile: McpProfile,
  existingContent: string | null = null,
  managedServerIds?: readonly string[],
  managedTomlKeys?: readonly string[],
): string {
  return mergeForClient(client, profile, existingContent, managedServerIds, managedTomlKeys)
    .content;
}

// --- Non-destructive Sync Planner, Diff, Backups & Atomic Apply ---

export interface PlannedFileSync {
  readonly client: ClientName;
  readonly defaultFilename: string;
  readonly targetPath: string;
  readonly changed: boolean;
  readonly existingContent: string | null;
  readonly nextContent: string;
  readonly diff: string;
  readonly addedServers: readonly string[];
  readonly updatedServers: readonly string[];
  readonly removedManagedServers: readonly string[];
  readonly preservedUserServers: readonly string[];
}

export interface ConfigSyncPlan {
  readonly profile: ProfileName;
  readonly invariantI7Passed: true;
  readonly sandboxReminder?: string;
  readonly files: readonly PlannedFileSync[];
}

export interface PlanConfigSyncOptions {
  readonly profile: McpProfile;
  readonly clients: readonly ClientName[];
  readonly outDir?: string;
  readonly targetFile?: string;
  readonly detectClientPaths?: boolean;
  readonly platformEnv?: PlatformEnv;
  readonly managedServerIds?: readonly string[];
  readonly managedTomlKeys?: readonly string[];
  readonly existingContents?: Readonly<Partial<Record<ClientName, string | null>>>;
}

export interface ApplyConfigSyncOptions {
  readonly backupDir?: string;
  readonly createBackup?: boolean;
  readonly now?: Date;
}

export interface ApplyConfigSyncResult {
  readonly writtenPaths: readonly string[];
  readonly backupPaths: readonly string[];
}

export function formatBackupTimestamp(date: Date = new Date()): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  const year = date.getUTCFullYear();
  const month = pad(date.getUTCMonth() + 1);
  const day = pad(date.getUTCDate());
  const hours = pad(date.getUTCHours());
  const minutes = pad(date.getUTCMinutes());
  const seconds = pad(date.getUTCSeconds());
  return `${year}${month}${day}T${hours}${minutes}${seconds}Z`;
}

function computeLineDiff(targetPath: string, before: string | null, after: string): string {
  if (before === after) {
    return '';
  }
  const beforeLines = before === null ? [] : before.replace(/\r\n/g, '\n').split('\n');
  const afterLines = after.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [`--- ${before === null ? '/dev/null' : targetPath}`, `+++ ${targetPath}`];

  const maxLen = Math.max(beforeLines.length, afterLines.length);
  for (let i = 0; i < maxLen; i += 1) {
    const a = beforeLines[i];
    const b = afterLines[i];
    if (a === b) {
      if (a !== undefined) out.push(` ${a}`);
    } else {
      if (a !== undefined) out.push(`-${a}`);
      if (b !== undefined) out.push(`+${b}`);
    }
  }
  return out.join('\n');
}

export function planConfigSync(options: PlanConfigSyncOptions): ConfigSyncPlan {
  validateProfileInvariants(options.profile);

  if (options.clients.length === 0) {
    throw new McpSyncError('ERR_CLI_ARGS', 'At least one target client must be specified.');
  }

  if (options.targetFile !== undefined && options.clients.length > 1) {
    throw new McpSyncError(
      'ERR_CLI_ARGS',
      '--target-file can only be used when targeting a single client.',
    );
  }

  const targetModesCount =
    (options.targetFile !== undefined ? 1 : 0) +
    (options.outDir !== undefined ? 1 : 0) +
    (options.detectClientPaths ? 1 : 0);
  if (targetModesCount > 1) {
    throw new McpSyncError(
      'ERR_CLI_ARGS',
      'Specify at most one of --out-dir, --target-file, or --detect-client-paths.',
    );
  }

  const files: PlannedFileSync[] = options.clients.map((client) => {
    const defaultFilename = CLIENT_DEFAULT_FILENAMES[client];
    let targetPath: string;
    if (options.targetFile !== undefined) {
      targetPath = options.targetFile;
    } else if (options.outDir !== undefined) {
      targetPath = path.join(options.outDir, defaultFilename);
    } else if (options.detectClientPaths) {
      targetPath = resolveClientConfigPath(client, options.platformEnv);
    } else {
      targetPath = defaultFilename;
    }

    let existingContent: string | null = null;
    if (
      options.existingContents &&
      Object.prototype.hasOwnProperty.call(options.existingContents, client)
    ) {
      existingContent = options.existingContents[client] ?? null;
    } else if (
      options.targetFile !== undefined ||
      options.outDir !== undefined ||
      options.detectClientPaths
    ) {
      if (fs.existsSync(targetPath)) {
        existingContent = fs.readFileSync(targetPath, 'utf8');
      }
    }

    const merged = mergeForClient(
      client,
      options.profile,
      existingContent,
      options.managedServerIds,
      options.managedTomlKeys,
    );
    const changed = existingContent !== merged.content;

    return {
      client,
      defaultFilename,
      targetPath,
      changed,
      existingContent,
      nextContent: merged.content,
      diff: computeLineDiff(targetPath, existingContent, merged.content),
      addedServers: merged.addedServers,
      updatedServers: merged.updatedServers,
      removedManagedServers: merged.removedManagedServers,
      preservedUserServers: merged.preservedUserServers,
    };
  });

  return {
    profile: options.profile.name,
    invariantI7Passed: true,
    ...(options.profile.sandboxReminder ? { sandboxReminder: options.profile.sandboxReminder } : {}),
    files,
  };
}

export function writeFileAtomically(targetPath: string, content: string | Buffer): void {
  const dir = path.dirname(targetPath);
  if (dir && dir !== '.') {
    fs.mkdirSync(dir, { recursive: true });
  }
  const suffix = crypto.randomBytes(6).toString('hex');
  const tmpPath = `${targetPath}.tmp-${process.pid}-${suffix}`;
  try {
    fs.writeFileSync(tmpPath, content, { mode: 0o600 });
    fs.renameSync(tmpPath, targetPath);
  } catch (error: unknown) {
    if (fs.existsSync(tmpPath)) {
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // Ignore cleanup errors
      }
    }
    throw error;
  }
}

export function createTimestampedBackup(
  targetPath: string,
  timestamp: string,
  backupDir?: string,
  relativeBackupPath?: string,
): string {
  const existingBytes = fs.readFileSync(targetPath);
  let baseBackupPath: string;

  if (backupDir !== undefined) {
    const rel = relativeBackupPath ?? path.basename(targetPath);
    baseBackupPath = path.join(backupDir, `${rel}.bak-${timestamp}`);
  } else {
    baseBackupPath = `${targetPath}.bak-${timestamp}`;
  }

  let backupPath = baseBackupPath;
  let counter = 1;
  while (fs.existsSync(backupPath)) {
    backupPath = `${baseBackupPath}-${counter}`;
    counter += 1;
  }

  const backupParent = path.dirname(backupPath);
  if (backupParent && backupParent !== '.') {
    fs.mkdirSync(backupParent, { recursive: true });
  }
  fs.writeFileSync(backupPath, existingBytes, { mode: 0o600 });
  return backupPath;
}

export function applyConfigSyncPlan(
  plan: ConfigSyncPlan,
  options: ApplyConfigSyncOptions = {},
): ApplyConfigSyncResult {
  const createBackup = options.createBackup ?? true;
  const timestamp = formatBackupTimestamp(options.now);
  const writtenPaths: string[] = [];
  const backupPaths: string[] = [];

  for (const file of plan.files) {
    assertNoLiteralSecretsInRenderedText(file.nextContent);

    const targetExists = fs.existsSync(file.targetPath);
    if (!file.changed && targetExists) {
      continue;
    }

    if (createBackup && targetExists) {
      const backupPath = createTimestampedBackup(file.targetPath, timestamp, options.backupDir);
      backupPaths.push(backupPath);
    }

    writeFileAtomically(file.targetPath, file.nextContent);
    writtenPaths.push(file.targetPath);
  }

  return {
    writtenPaths,
    backupPaths,
  };
}
