import {
  ClientNameSchema,
  McpServerSpecSchema,
  McpSyncError,
  ProfileNameSchema,
  applyConfigSyncPlan,
  applySkillSyncPlan,
  createHermesProfile,
  createNegotiatorProfile,
  createOpsProfile,
  createWaReaderProfile,
  detectClientTargets,
  isSkillsClientName,
  planConfigSync,
  planSkillSync,
  resolveClientSkillsDir,
  type ApplyConfigSyncResult,
  type ApplySkillSyncResult,
  type ClientName,
  type ConfigSyncPlan,
  type DetectedClientTarget,
  type McpProfile,
  type McpServerSpec,
  type PlatformEnv,
  type SkillSyncPlan,
} from '@whatsapp-agents/mcp-sync';
import { z } from 'zod';
import { ControlCenterError } from './security.js';

export const McpSyncRequestSchema = z.object({
  profile: ProfileNameSchema.default('ops'),
  clients: z.array(ClientNameSchema).min(1),
  waGatewayUrl: z.string().min(1).optional(),
  waTokenEnvVar: z.string().min(1).optional(),
  aliasScope: z.array(z.string().min(1)).optional(),
  domainServers: z.array(McpServerSpecSchema).optional(),
  extraServers: z.array(McpServerSpecSchema).optional(),
  outDir: z.string().min(1).optional(),
  detectClientPaths: z.boolean().optional(),
  skillsBundleDir: z.string().min(1).optional(),
  onlySkills: z.array(z.string().min(1)).optional(),
  createBackup: z.boolean().optional(),
});

export type McpSyncRequest = z.infer<typeof McpSyncRequestSchema>;

export interface McpSyncPreviewResponse {
  readonly dryRun: true;
  readonly profile: ConfigSyncPlan['profile'];
  readonly invariantI7Passed: boolean;
  readonly sandboxReminder?: string;
  readonly files: ConfigSyncPlan['files'];
  readonly skillsPlans?: readonly {
    readonly client: ClientName;
    readonly plan: SkillSyncPlan;
  }[];
}

export interface McpSyncApplyResponse {
  readonly dryRun: false;
  readonly profile: ConfigSyncPlan['profile'];
  readonly invariantI7Passed: boolean;
  readonly configResult: ApplyConfigSyncResult;
  readonly skillsResults?: readonly {
    readonly client: ClientName;
    readonly result: ApplySkillSyncResult;
  }[];
}

function toMcpServerSpec(raw: z.infer<typeof McpServerSpecSchema>): McpServerSpec {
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

function buildProfile(req: McpSyncRequest): McpProfile {
  const domainServers = (req.domainServers ?? []).map(toMcpServerSpec);
  const extraServers = (req.extraServers ?? []).map(toMcpServerSpec);

  switch (req.profile) {
    case 'wa-reader':
      return createWaReaderProfile({
        ...(req.waGatewayUrl !== undefined ? { waGatewayUrl: req.waGatewayUrl } : {}),
        ...(req.waTokenEnvVar !== undefined ? { tokenEnvVar: req.waTokenEnvVar } : {}),
        ...(extraServers.length > 0 ? { extraServers } : {}),
      });
    case 'ops': {
      const servers: McpServerSpec[] =
        domainServers.length > 0
          ? [...domainServers, ...extraServers]
          : extraServers.length > 0
            ? extraServers
            : [
                {
                  id: 'billcutter-agent',
                  tomlKey: 'billcutter_agent',
                  kind: 'domain-agent',
                  url: 'http://127.0.0.1:8791/mcp',
                  scopes: ['read', 'propose'],
                  transport: 'http',
                  tokenEnvVar: 'BILLCUTTER_MCP_TOKEN',
                },
              ];
      return createOpsProfile(servers);
    }
    case 'negotiator':
      return createNegotiatorProfile({
        aliasScope: req.aliasScope ?? [],
        ...(req.waGatewayUrl !== undefined ? { waGatewayUrl: req.waGatewayUrl } : {}),
        ...(req.waTokenEnvVar !== undefined ? { waTokenEnvVar: req.waTokenEnvVar } : {}),
        ...(domainServers.length > 0 ? { domainServers } : {}),
      });
    case 'hermes':
      return createHermesProfile({
        aliasScope: req.aliasScope ?? [],
        ...(req.waGatewayUrl !== undefined ? { waGatewayUrl: req.waGatewayUrl } : {}),
        ...(req.waTokenEnvVar !== undefined ? { waTokenEnvVar: req.waTokenEnvVar } : {}),
        ...(domainServers.length > 0 ? { domainServers } : {}),
      });
  }
}

function wrapMcpSyncError(error: unknown): never {
  if (error instanceof McpSyncError) {
    throw new ControlCenterError(
      error.code === 'ERR_INVARIANT_I7' ? 'ERR_INVARIANT_I7' : 'ERR_VALIDATION',
      error.message,
      { statusCode: 400, details: { mcpSyncCode: error.code }, cause: error },
    );
  }
  throw error;
}

export function listDetectedAiClients(platformEnv?: PlatformEnv): readonly DetectedClientTarget[] {
  return detectClientTargets(platformEnv);
}

export function previewMcpSync(
  rawRequest: unknown,
  platformEnv?: PlatformEnv,
): McpSyncPreviewResponse {
  const parsed = McpSyncRequestSchema.safeParse(rawRequest);
  if (!parsed.success) {
    throw new ControlCenterError('ERR_VALIDATION', `Invalid mcp-sync request: ${parsed.error.message}`, {
      statusCode: 400,
    });
  }
  const req = parsed.data;

  try {
    const profile = buildProfile(req);
    const useDetect = req.outDir === undefined ? (req.detectClientPaths ?? true) : false;
    const plan = planConfigSync({
      profile,
      clients: req.clients,
      ...(req.outDir !== undefined ? { outDir: req.outDir } : {}),
      ...(useDetect ? { detectClientPaths: true } : {}),
      ...(platformEnv !== undefined ? { platformEnv } : {}),
    });

    const skillsPlans: { client: ClientName; plan: SkillSyncPlan }[] = [];
    if (req.skillsBundleDir !== undefined) {
      for (const client of req.clients) {
        if (!isSkillsClientName(client)) continue;
        const targetSkillsDir = resolveClientSkillsDir(client, platformEnv);
        const skillPlan = planSkillSync({
          bundleDir: req.skillsBundleDir,
          targetSkillsDir,
          ...(req.onlySkills !== undefined ? { onlySkills: req.onlySkills } : {}),
        });
        skillsPlans.push({ client, plan: skillPlan });
      }
    }

    return {
      dryRun: true,
      profile: plan.profile,
      invariantI7Passed: plan.invariantI7Passed,
      ...(plan.sandboxReminder !== undefined ? { sandboxReminder: plan.sandboxReminder } : {}),
      files: plan.files,
      ...(skillsPlans.length > 0 ? { skillsPlans } : {}),
    };
  } catch (error: unknown) {
    wrapMcpSyncError(error);
  }
}

export function applyMcpSync(
  rawRequest: unknown,
  platformEnv?: PlatformEnv,
): McpSyncApplyResponse {
  const parsed = McpSyncRequestSchema.safeParse(rawRequest);
  if (!parsed.success) {
    throw new ControlCenterError('ERR_VALIDATION', `Invalid mcp-sync request: ${parsed.error.message}`, {
      statusCode: 400,
    });
  }
  const req = parsed.data;

  try {
    const profile = buildProfile(req);
    const useDetect = req.outDir === undefined ? (req.detectClientPaths ?? true) : false;
    const plan = planConfigSync({
      profile,
      clients: req.clients,
      ...(req.outDir !== undefined ? { outDir: req.outDir } : {}),
      ...(useDetect ? { detectClientPaths: true } : {}),
      ...(platformEnv !== undefined ? { platformEnv } : {}),
    });

    const configResult = applyConfigSyncPlan(plan, {
      createBackup: req.createBackup ?? true,
    });

    const skillsResults: { client: ClientName; result: ApplySkillSyncResult }[] = [];
    if (req.skillsBundleDir !== undefined) {
      for (const client of req.clients) {
        if (!isSkillsClientName(client)) continue;
        const targetSkillsDir = resolveClientSkillsDir(client, platformEnv);
        const skillPlan = planSkillSync({
          bundleDir: req.skillsBundleDir,
          targetSkillsDir,
          ...(req.onlySkills !== undefined ? { onlySkills: req.onlySkills } : {}),
        });
        const result = applySkillSyncPlan(skillPlan, {
          createBackup: req.createBackup ?? true,
        });
        skillsResults.push({ client, result });
      }
    }

    return {
      dryRun: false,
      profile: plan.profile,
      invariantI7Passed: plan.invariantI7Passed,
      configResult,
      ...(skillsResults.length > 0 ? { skillsResults } : {}),
    };
  } catch (error: unknown) {
    wrapMcpSyncError(error);
  }
}
