#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  CLIENT_NAMES,
  ClientNameSchema,
  SKILLS_CLIENT_NAMES,
  SkillsClientNameSchema,
  getCurrentPlatformEnv,
  isSkillsClientName,
  resolveClientSkillsDir,
  type ClientName,
  type PlatformEnv,
  type SkillsClientName,
} from './client-paths.js';
import {
  McpSyncError,
  PROFILE_NAMES,
  ProfileNameSchema,
  applyConfigSyncPlan,
  createHermesProfile,
  createNegotiatorProfile,
  createOpsProfile,
  createWaReaderProfile,
  loadServersConfigFile,
  planConfigSync,
  validateProfileInvariants,
  type LoadedServersConfig,
  type McpProfile,
  type ProfileName,
} from './profiles.js';
import { applySkillSyncPlan, planSkillSync, type SkillSyncPlan } from './skills.js';

export type SyncMode = 'dry-run' | 'apply' | 'check';
export type SkillsAction = 'install' | 'check';

export interface ParsedHelpArgs {
  readonly command: 'help';
}

export interface ParsedConfigCliArgs {
  readonly command: 'config';
  readonly profile: ProfileName;
  readonly configFile?: string;
  readonly aliasScopes: readonly string[];
  readonly clients: readonly ClientName[];
  readonly mode: SyncMode;
  readonly outDir?: string;
  readonly targetFile?: string;
  readonly detectClientPaths: boolean;
  readonly backupDir?: string;
  readonly withSkillsDir?: string;
  readonly onlySkills?: readonly string[];
  readonly skillsTargetDir?: string;
  readonly json: boolean;
  readonly useStdioBridge: boolean;
  readonly tokenFile?: string;
}

export interface ParsedSkillsCliArgs {
  readonly command: 'skills';
  readonly action: SkillsAction;
  readonly fromDir: string;
  readonly client: SkillsClientName;
  readonly targetDir?: string;
  readonly onlySkills?: readonly string[];
  readonly backupDir?: string;
  readonly json: boolean;
}

export type ParsedCliArgs = ParsedHelpArgs | ParsedConfigCliArgs | ParsedSkillsCliArgs;

export interface CliIo {
  readonly stdout: (line: string) => void;
  readonly stderr: (line: string) => void;
  readonly platformEnv?: PlatformEnv;
}

const DEFAULT_IO: Required<Pick<CliIo, 'stdout' | 'stderr'>> = {
  stdout: (line) => {
    process.stdout.write(`${line}\n`);
  },
  stderr: (line) => {
    process.stderr.write(`${line}\n`);
  },
};

export function usageText(): string {
  return [
    'Usage:',
    `  mcp-sync [apply] --profile <${PROFILE_NAMES.join('|')}> [options]`,
    '  mcp-sync skills <install|check> --from <bundle-dir> --client <client> [options]',
    '',
    'MCP Config Sync Options:',
    `  --profile <name>        Profile to render (${PROFILE_NAMES.join(' | ')}) [required]`,
    '  --config <file>         JSON file defining domain MCP servers / profile options',
    '  --alias-scope <alias>   Allowed alias scope for hermes/negotiator wa-gateway (repeatable or comma-separated)',
    `  --client <name>         Target client(s) (${CLIENT_NAMES.join(' | ')} | all; comma-separated) [default: all]`,
    '  --mode <mode>           Execution mode (dry-run | apply | check) [default: dry-run]',
    '  --dry-run               Shorthand for --mode dry-run',
    '  --check                 Shorthand for --mode check',
    '  --out-dir <dir>         Target directory for rendered config files',
    '  --target-file <path>    Explicit target file path (single client only)',
    '  --detect-client-paths   Explicit opt-in to resolve default OS config paths for selected clients',
    '  --with-skills <dir>     Also preview/apply/check a portable SKILL.md bundle for selected clients',
    '  --skill <name>          Filter skills when using --with-skills (repeatable)',
    '  --skills-target-dir <d> Explicit skills target directory when using --with-skills (single client)',
    '  --backup-dir <dir>      Directory for timestamped backups on apply (default: sibling .bak-<ts>)',
    '  --stdio-bridge          Use thin stdio bridge + WA_MCP_TOKEN_FILE for wa-mcp-gateway',
    '  --token-file <path>     Custom WA_MCP_TOKEN_FILE path for --stdio-bridge',
    '  --json                  Output structured JSON',
    '  -h, --help              Show this help message',
    '',
    'Skills Bundle Sync Options:',
    '  --from <bundle-dir>     Directory containing kebab-case skill subdirectories with SKILL.md [required]',
    `  --client <name>         Target client (${SKILLS_CLIENT_NAMES.join(' | ')}) [required]`,
    '  --target-dir <dir>      Override target skills directory instead of OS client default',
    '  --skill <name>          Install/check only the named skill (repeatable)',
    '  --backup-dir <dir>      Directory for timestamped backups when overwriting modified skill files',
    '  --json                  Output structured JSON',
    '',
    'Safety (I7 / I8):',
    '  - Defaults to --mode dry-run and NEVER modifies live host configs without explicit opt-in.',
    '  - --mode apply requires --out-dir, --target-file, or explicit --detect-client-paths.',
    '  - Enforces I7: never mixes wa-mcp-gateway read with propose/notify domain servers.',
    '  - Never writes literal bearer tokens; only env-var or stdio-bridge token-file references.',
  ].join('\n');
}

function readFlagValue(argv: readonly string[], index: number, flag: string): string {
  const next = argv[index + 1];
  if (next === undefined || next.startsWith('-')) {
    throw new McpSyncError('ERR_CLI_ARGS', `Flag '${flag}' requires a value.`);
  }
  return next;
}

function parseSkillsCliArgs(argv: readonly string[]): ParsedHelpArgs | ParsedSkillsCliArgs {
  if (argv.length === 0 || argv.includes('-h') || argv.includes('--help')) {
    return { command: 'help' };
  }

  const actionRaw = argv[0] ?? '';
  if (actionRaw !== 'install' && actionRaw !== 'check') {
    throw new McpSyncError(
      'ERR_CLI_ARGS',
      `Invalid skills subcommand '${actionRaw}'. Expected 'install' or 'check'.`,
    );
  }
  const action: SkillsAction = actionRaw;

  let fromDir: string | undefined;
  let clientRaw: string | undefined;
  let targetDir: string | undefined;
  let backupDir: string | undefined;
  const onlySkills: string[] = [];
  let json = false;

  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i] ?? '';
    if (arg === '--from') {
      fromDir = readFlagValue(argv, i, arg);
      i += 1;
      continue;
    }
    if (arg === '--client') {
      clientRaw = readFlagValue(argv, i, arg);
      i += 1;
      continue;
    }
    if (arg === '--target-dir') {
      targetDir = readFlagValue(argv, i, arg);
      i += 1;
      continue;
    }
    if (arg === '--skill') {
      onlySkills.push(readFlagValue(argv, i, arg));
      i += 1;
      continue;
    }
    if (arg === '--backup-dir') {
      backupDir = readFlagValue(argv, i, arg);
      i += 1;
      continue;
    }
    if (arg === '--json') {
      json = true;
      continue;
    }
    throw new McpSyncError('ERR_CLI_ARGS', `Unknown skills CLI argument: '${arg}'.`);
  }

  if (fromDir === undefined) {
    throw new McpSyncError('ERR_CLI_ARGS', 'Missing required flag --from <bundle-dir>.');
  }
  if (clientRaw === undefined) {
    throw new McpSyncError(
      'ERR_CLI_ARGS',
      `Missing required flag --client (${SKILLS_CLIENT_NAMES.join('|')}).`,
    );
  }

  const parsedClient = SkillsClientNameSchema.safeParse(clientRaw);
  if (!parsedClient.success) {
    throw new McpSyncError(
      'ERR_CLI_ARGS',
      `Invalid skills --client '${clientRaw}'. Expected one of: ${SKILLS_CLIENT_NAMES.join(', ')}.`,
    );
  }

  return {
    command: 'skills',
    action,
    fromDir,
    client: parsedClient.data,
    ...(targetDir !== undefined ? { targetDir } : {}),
    ...(onlySkills.length > 0 ? { onlySkills } : {}),
    ...(backupDir !== undefined ? { backupDir } : {}),
    json,
  };
}

export function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  if (argv[0] === 'skills') {
    return parseSkillsCliArgs(argv.slice(1));
  }

  let startIndex = 0;
  let explicitMode: SyncMode | undefined;
  if (argv[0] === 'apply') {
    explicitMode = 'apply';
    startIndex = 1;
  }

  const setExplicitMode = (nextMode: SyncMode): void => {
    if (explicitMode !== undefined && explicitMode !== nextMode) {
      throw new McpSyncError(
        'ERR_CLI_ARGS',
        `Conflicting execution modes specified ('${explicitMode}' vs '${nextMode}').`,
      );
    }
    explicitMode = nextMode;
  };

  let profileRaw: string | undefined;
  let configFile: string | undefined;
  const aliasScopes: string[] = [];
  let clientRaw = 'all';
  let outDir: string | undefined;
  let targetFile: string | undefined;
  let detectClientPaths = false;
  let backupDir: string | undefined;
  let withSkillsDir: string | undefined;
  const onlySkills: string[] = [];
  let skillsTargetDir: string | undefined;
  let json = false;
  let useStdioBridge = false;
  let tokenFile: string | undefined;

  for (let i = startIndex; i < argv.length; i += 1) {
    const arg = argv[i] ?? '';
    if (arg === '-h' || arg === '--help') {
      return { command: 'help' };
    }
    if (arg === '--profile') {
      profileRaw = readFlagValue(argv, i, arg);
      i += 1;
      continue;
    }
    if (arg === '--config') {
      configFile = readFlagValue(argv, i, arg);
      i += 1;
      continue;
    }
    if (arg === '--alias-scope') {
      const value = readFlagValue(argv, i, arg);
      for (const part of value.split(',')) {
        const trimmed = part.trim();
        if (trimmed.length > 0) {
          aliasScopes.push(trimmed);
        }
      }
      i += 1;
      continue;
    }
    if (arg === '--client') {
      clientRaw = readFlagValue(argv, i, arg);
      i += 1;
      continue;
    }
    if (arg === '--mode') {
      const modeVal = readFlagValue(argv, i, arg);
      if (modeVal !== 'dry-run' && modeVal !== 'apply' && modeVal !== 'check') {
        throw new McpSyncError(
          'ERR_CLI_ARGS',
          `Invalid --mode '${modeVal}'. Expected one of: dry-run, apply, check.`,
        );
      }
      setExplicitMode(modeVal);
      i += 1;
      continue;
    }
    if (arg === '--dry-run') {
      setExplicitMode('dry-run');
      continue;
    }
    if (arg === '--check') {
      setExplicitMode('check');
      continue;
    }
    if (arg === '--out-dir') {
      outDir = readFlagValue(argv, i, arg);
      i += 1;
      continue;
    }
    if (arg === '--target-file') {
      targetFile = readFlagValue(argv, i, arg);
      i += 1;
      continue;
    }
    if (arg === '--detect-client-paths') {
      detectClientPaths = true;
      continue;
    }
    if (arg === '--with-skills') {
      withSkillsDir = readFlagValue(argv, i, arg);
      i += 1;
      continue;
    }
    if (arg === '--skill') {
      onlySkills.push(readFlagValue(argv, i, arg));
      i += 1;
      continue;
    }
    if (arg === '--skills-target-dir') {
      skillsTargetDir = readFlagValue(argv, i, arg);
      i += 1;
      continue;
    }
    if (arg === '--backup-dir') {
      backupDir = readFlagValue(argv, i, arg);
      i += 1;
      continue;
    }
    if (arg === '--token-file') {
      tokenFile = readFlagValue(argv, i, arg);
      i += 1;
      continue;
    }
    if (arg === '--stdio-bridge') {
      useStdioBridge = true;
      continue;
    }
    if (arg === '--json') {
      json = true;
      continue;
    }
    throw new McpSyncError('ERR_CLI_ARGS', `Unknown CLI argument: '${arg}'.`);
  }

  if (profileRaw === undefined) {
    throw new McpSyncError(
      'ERR_CLI_ARGS',
      `Missing required flag --profile (${PROFILE_NAMES.join('|')}).`,
    );
  }

  const parsedProfile = ProfileNameSchema.safeParse(profileRaw);
  if (!parsedProfile.success) {
    throw new McpSyncError(
      'ERR_CLI_ARGS',
      `Invalid --profile '${profileRaw}'. Expected one of: ${PROFILE_NAMES.join(', ')}.`,
    );
  }

  let clients: readonly ClientName[];
  if (clientRaw === 'all') {
    clients = CLIENT_NAMES;
  } else {
    const parts = clientRaw
      .split(',')
      .map((part) => part.trim())
      .filter((part) => part.length > 0);
    if (parts.length === 0) {
      throw new McpSyncError(
        'ERR_CLI_ARGS',
        `Invalid --client '${clientRaw}'. Expected one of: ${CLIENT_NAMES.join(', ')}, all.`,
      );
    }
    const resolved: ClientName[] = [];
    const seen = new Set<ClientName>();
    for (const part of parts) {
      if (part === 'all') {
        for (const name of CLIENT_NAMES) {
          if (!seen.has(name)) {
            seen.add(name);
            resolved.push(name);
          }
        }
        continue;
      }
      const parsedClient = ClientNameSchema.safeParse(part);
      if (!parsedClient.success) {
        throw new McpSyncError(
          'ERR_CLI_ARGS',
          `Invalid --client '${part}'. Expected one of: ${CLIENT_NAMES.join(', ')}, all.`,
        );
      }
      if (!seen.has(parsedClient.data)) {
        seen.add(parsedClient.data);
        resolved.push(parsedClient.data);
      }
    }
    clients = resolved;
  }

  const mode: SyncMode = explicitMode ?? 'dry-run';

  const targetModesCount =
    (outDir !== undefined ? 1 : 0) +
    (targetFile !== undefined ? 1 : 0) +
    (detectClientPaths ? 1 : 0);
  if (targetModesCount > 1) {
    throw new McpSyncError(
      'ERR_CLI_ARGS',
      'Cannot combine --out-dir, --target-file, and --detect-client-paths; specify at most one.',
    );
  }

  if (targetFile !== undefined && clients.length > 1) {
    throw new McpSyncError(
      'ERR_CLI_ARGS',
      '--target-file requires a single --client (cannot be combined with --client all).',
    );
  }

  if (skillsTargetDir !== undefined && withSkillsDir === undefined) {
    throw new McpSyncError(
      'ERR_CLI_ARGS',
      '--skills-target-dir requires --with-skills <bundle-dir>.',
    );
  }

  if (onlySkills.length > 0 && withSkillsDir === undefined) {
    throw new McpSyncError('ERR_CLI_ARGS', '--skill requires --with-skills <bundle-dir>.');
  }

  if (skillsTargetDir !== undefined) {
    const skillsClientsCount = clients.filter((c) => isSkillsClientName(c)).length;
    if (skillsClientsCount > 1) {
      throw new McpSyncError(
        'ERR_CLI_ARGS',
        '--skills-target-dir requires a single skills-capable --client.',
      );
    }
  }

  if (mode === 'apply' && targetModesCount === 0) {
    throw new McpSyncError(
      'ERR_CLI_ARGS',
      '--mode apply refuses to modify live host configs implicitly; pass --out-dir <dir>, --target-file <path>, or explicit --detect-client-paths.',
    );
  }

  return {
    command: 'config',
    profile: parsedProfile.data,
    ...(configFile !== undefined ? { configFile } : {}),
    aliasScopes,
    clients,
    mode,
    ...(outDir !== undefined ? { outDir } : {}),
    ...(targetFile !== undefined ? { targetFile } : {}),
    detectClientPaths,
    ...(backupDir !== undefined ? { backupDir } : {}),
    ...(withSkillsDir !== undefined ? { withSkillsDir } : {}),
    ...(onlySkills.length > 0 ? { onlySkills } : {}),
    ...(skillsTargetDir !== undefined ? { skillsTargetDir } : {}),
    json,
    useStdioBridge,
    ...(tokenFile !== undefined ? { tokenFile } : {}),
  };
}

function buildProfileFromCliArgs(parsed: ParsedConfigCliArgs): McpProfile {
  const loaded: LoadedServersConfig | undefined =
    parsed.configFile !== undefined ? loadServersConfigFile(parsed.configFile) : undefined;

  switch (parsed.profile) {
    case 'wa-reader': {
      return createWaReaderProfile({
        useStdioBridge: parsed.useStdioBridge,
        ...(parsed.tokenFile !== undefined ? { tokenFile: parsed.tokenFile } : {}),
        ...(loaded?.waGatewayUrl !== undefined ? { waGatewayUrl: loaded.waGatewayUrl } : {}),
        ...(loaded?.waGatewayHost !== undefined ? { waGatewayHost: loaded.waGatewayHost } : {}),
        ...(loaded?.waGatewayPort !== undefined ? { waGatewayPort: loaded.waGatewayPort } : {}),
        ...(loaded?.waTokenEnvVar !== undefined ? { tokenEnvVar: loaded.waTokenEnvVar } : {}),
        ...(loaded?.transportMode !== undefined ? { transportMode: loaded.transportMode } : {}),
        ...(loaded?.allowedContainerHosts !== undefined
          ? { allowedContainerHosts: loaded.allowedContainerHosts }
          : {}),
        ...(loaded?.managedServerIds !== undefined
          ? { managedServerIds: loaded.managedServerIds }
          : {}),
        ...(loaded?.managedTomlKeys !== undefined
          ? { managedTomlKeys: loaded.managedTomlKeys }
          : {}),
        ...(loaded && loaded.servers.length > 0 ? { extraServers: loaded.servers } : {}),
      });
    }

    case 'ops': {
      if (!loaded) {
        throw new McpSyncError(
          'ERR_CLI_ARGS',
          "--profile ops requires --config <servers.json> defining your domain MCP servers.",
        );
      }
      return createOpsProfile(loaded.servers, {
        ...(loaded.transportMode !== undefined ? { transportMode: loaded.transportMode } : {}),
        ...(loaded.allowedContainerHosts !== undefined
          ? { allowedContainerHosts: loaded.allowedContainerHosts }
          : {}),
        ...(loaded.description !== undefined ? { description: loaded.description } : {}),
        ...(loaded.managedServerIds !== undefined
          ? { managedServerIds: loaded.managedServerIds }
          : {}),
        ...(loaded.managedTomlKeys !== undefined
          ? { managedTomlKeys: loaded.managedTomlKeys }
          : {}),
      });
    }

    case 'negotiator': {
      const hasCustomWaGateway = loaded?.servers.some((s) => s.kind === 'wa-gateway') ?? false;
      if (loaded && hasCustomWaGateway) {
        const customProfile: McpProfile = {
          name: 'negotiator',
          description:
            loaded.description ??
            'Explicitly opt-in bounded mandate negotiator profile (alias-scoped WA gateway + strictly read-only domain servers).',
          transportMode: loaded.transportMode ?? 'loopback',
          ...(loaded.allowedContainerHosts !== undefined
            ? { allowedContainerHosts: loaded.allowedContainerHosts }
            : {}),
          ...(loaded.managedServerIds !== undefined
            ? { managedServerIds: loaded.managedServerIds }
            : {}),
          ...(loaded.managedTomlKeys !== undefined
            ? { managedTomlKeys: loaded.managedTomlKeys }
            : {}),
          servers: loaded.servers,
        };
        validateProfileInvariants(customProfile);
        return customProfile;
      }

      const mergedAliases = [
        ...new Set([...(loaded?.aliasScope ?? []), ...parsed.aliasScopes]),
      ];

      return createNegotiatorProfile({
        aliasScope: mergedAliases,
        ...(loaded && loaded.servers.length > 0 ? { domainServers: loaded.servers } : {}),
        useStdioBridge: parsed.useStdioBridge,
        ...(parsed.tokenFile !== undefined ? { tokenFile: parsed.tokenFile } : {}),
        ...(loaded?.waGatewayUrl !== undefined ? { waGatewayUrl: loaded.waGatewayUrl } : {}),
        ...(loaded?.waGatewayHost !== undefined ? { waGatewayHost: loaded.waGatewayHost } : {}),
        ...(loaded?.waGatewayPort !== undefined ? { waGatewayPort: loaded.waGatewayPort } : {}),
        ...(loaded?.waTokenEnvVar !== undefined ? { waTokenEnvVar: loaded.waTokenEnvVar } : {}),
        ...(loaded?.transportMode !== undefined ? { transportMode: loaded.transportMode } : {}),
        ...(loaded?.allowedContainerHosts !== undefined
          ? { allowedContainerHosts: loaded.allowedContainerHosts }
          : {}),
        ...(loaded?.description !== undefined ? { description: loaded.description } : {}),
        ...(loaded?.managedServerIds !== undefined
          ? { managedServerIds: loaded.managedServerIds }
          : {}),
        ...(loaded?.managedTomlKeys !== undefined
          ? { managedTomlKeys: loaded.managedTomlKeys }
          : {}),
      });
    }

    case 'hermes': {
      const hasCustomWaGateway = loaded?.servers.some((s) => s.kind === 'wa-gateway') ?? false;
      if (loaded && hasCustomWaGateway) {
        const customProfile: McpProfile = {
          name: 'hermes',
          description:
            loaded.description ??
            'Isolated Hermes profile (alias-scoped WA gateway + strictly read-only domain servers).',
          transportMode: loaded.transportMode ?? 'loopback',
          ...(loaded.allowedContainerHosts !== undefined
            ? { allowedContainerHosts: loaded.allowedContainerHosts }
            : {}),
          ...(loaded.managedServerIds !== undefined
            ? { managedServerIds: loaded.managedServerIds }
            : {}),
          ...(loaded.managedTomlKeys !== undefined
            ? { managedTomlKeys: loaded.managedTomlKeys }
            : {}),
          servers: loaded.servers,
        };
        validateProfileInvariants(customProfile);
        return customProfile;
      }

      const mergedAliases = [
        ...new Set([...(loaded?.aliasScope ?? []), ...parsed.aliasScopes]),
      ];

      return createHermesProfile({
        aliasScope: mergedAliases,
        ...(loaded && loaded.servers.length > 0 ? { domainServers: loaded.servers } : {}),
        useStdioBridge: parsed.useStdioBridge,
        ...(parsed.tokenFile !== undefined ? { tokenFile: parsed.tokenFile } : {}),
        ...(loaded?.waGatewayUrl !== undefined ? { waGatewayUrl: loaded.waGatewayUrl } : {}),
        ...(loaded?.waGatewayHost !== undefined ? { waGatewayHost: loaded.waGatewayHost } : {}),
        ...(loaded?.waGatewayPort !== undefined ? { waGatewayPort: loaded.waGatewayPort } : {}),
        ...(loaded?.waTokenEnvVar !== undefined ? { waTokenEnvVar: loaded.waTokenEnvVar } : {}),
        ...(loaded?.transportMode !== undefined ? { transportMode: loaded.transportMode } : {}),
        ...(loaded?.allowedContainerHosts !== undefined
          ? { allowedContainerHosts: loaded.allowedContainerHosts }
          : {}),
        ...(loaded?.description !== undefined ? { description: loaded.description } : {}),
        ...(loaded?.managedServerIds !== undefined
          ? { managedServerIds: loaded.managedServerIds }
          : {}),
        ...(loaded?.managedTomlKeys !== undefined
          ? { managedTomlKeys: loaded.managedTomlKeys }
          : {}),
      });
    }
  }
}

function runSkillsCommand(
  parsed: ParsedSkillsCliArgs,
  out: (line: string) => void,
  platformEnv: PlatformEnv,
): number {
  const targetSkillsDir = parsed.targetDir ?? resolveClientSkillsDir(parsed.client, platformEnv);
  const plan = planSkillSync({
    bundleDir: parsed.fromDir,
    targetSkillsDir,
    ...(parsed.onlySkills !== undefined ? { onlySkills: parsed.onlySkills } : {}),
  });

  let installedSkills: readonly string[] = [];
  let writtenPaths: readonly string[] = [];
  let backupPaths: readonly string[] = [];

  if (parsed.action === 'install') {
    const applied = applySkillSyncPlan(plan, {
      ...(parsed.backupDir !== undefined ? { backupDir: parsed.backupDir } : {}),
    });
    installedSkills = applied.installedSkills;
    writtenPaths = applied.writtenPaths;
    backupPaths = applied.backupPaths;
  }

  if (parsed.json) {
    out(
      JSON.stringify(
        {
          command: 'skills',
          action: parsed.action,
          client: parsed.client,
          bundleDir: plan.bundleDir,
          targetSkillsDir: plan.targetSkillsDir,
          changed: plan.changed,
          applied: parsed.action === 'install',
          installedSkills,
          writtenPaths,
          backupPaths,
          preservedUserSkills: plan.preservedUserSkills,
          skills: plan.skills.map((skill) => ({
            dirName: skill.dirName,
            name: skill.name,
            description: skill.description,
            ...(skill.version !== undefined ? { version: skill.version } : {}),
            targetDir: skill.targetDir,
            changed: skill.changed,
            addedFiles: skill.addedFiles,
            updatedFiles: skill.updatedFiles,
            unchangedFiles: skill.unchangedFiles,
          })),
        },
        null,
        2,
      ),
    );
  } else {
    const lines: string[] = [
      `mcp-sync skills · action=${parsed.action} · client=${parsed.client}`,
      `bundle: ${plan.bundleDir}`,
      `target: ${plan.targetSkillsDir}`,
    ];
    if (plan.preservedUserSkills.length > 0) {
      lines.push(`preserved user skills: ${plan.preservedUserSkills.join(', ')}`);
    }
    if (backupPaths.length > 0) {
      lines.push(`backups created: ${backupPaths.join(', ')}`);
    }
    for (const skill of plan.skills) {
      const status =
        parsed.action === 'install'
          ? skill.changed
            ? 'INSTALLED'
            : 'UP_TO_DATE'
          : skill.changed
            ? 'DRIFT'
            : 'UP_TO_DATE';
      lines.push('');
      lines.push(`[${skill.dirName}] ${skill.targetDir} (${status})`);
      if (skill.addedFiles.length > 0) {
        lines.push(`  + added: ${skill.addedFiles.join(', ')}`);
      }
      if (skill.updatedFiles.length > 0) {
        lines.push(`  ~ updated: ${skill.updatedFiles.join(', ')}`);
      }
    }
    out(lines.join('\n'));
  }

  if (parsed.action === 'check' && plan.changed) {
    return 1;
  }
  return 0;
}

export function runCli(argv: readonly string[], io: Partial<CliIo> = {}): number {
  const out = io.stdout ?? DEFAULT_IO.stdout;
  const err = io.stderr ?? DEFAULT_IO.stderr;
  const platformEnv = io.platformEnv ?? getCurrentPlatformEnv();

  try {
    const parsed = parseCliArgs(argv);
    if (parsed.command === 'help') {
      out(usageText());
      return 0;
    }

    if (parsed.command === 'skills') {
      return runSkillsCommand(parsed, out, platformEnv);
    }

    const profile = buildProfileFromCliArgs(parsed);

    const plan = planConfigSync({
      profile,
      clients: parsed.clients,
      ...(parsed.outDir !== undefined ? { outDir: parsed.outDir } : {}),
      ...(parsed.targetFile !== undefined ? { targetFile: parsed.targetFile } : {}),
      ...(parsed.detectClientPaths ? { detectClientPaths: true, platformEnv } : {}),
    });

    interface PlannedClientSkillsSync {
      readonly client: SkillsClientName;
      readonly plan: SkillSyncPlan;
      installedSkills: readonly string[];
      writtenPaths: readonly string[];
      backupPaths: readonly string[];
    }

    const skillSyncEntries: PlannedClientSkillsSync[] = [];
    if (parsed.withSkillsDir !== undefined) {
      const skillsClients = parsed.clients.filter((c): c is SkillsClientName =>
        isSkillsClientName(c),
      );
      if (skillsClients.length === 0) {
        throw new McpSyncError(
          'ERR_CLI_ARGS',
          `--with-skills requires at least one skills-capable client (${SKILLS_CLIENT_NAMES.join(', ')}).`,
        );
      }
      for (const client of skillsClients) {
        const targetSkillsDir =
          parsed.skillsTargetDir ??
          (parsed.outDir !== undefined
            ? path.join(parsed.outDir, 'skills', client)
            : resolveClientSkillsDir(client, platformEnv));
        const skillPlan = planSkillSync({
          bundleDir: parsed.withSkillsDir,
          targetSkillsDir,
          ...(parsed.onlySkills !== undefined ? { onlySkills: parsed.onlySkills } : {}),
        });
        skillSyncEntries.push({
          client,
          plan: skillPlan,
          installedSkills: [],
          writtenPaths: [],
          backupPaths: [],
        });
      }
    }

    let writtenPaths: readonly string[] = [];
    let backupPaths: readonly string[] = [];
    if (parsed.mode === 'apply') {
      const applied = applyConfigSyncPlan(plan, {
        ...(parsed.backupDir !== undefined ? { backupDir: parsed.backupDir } : {}),
      });
      writtenPaths = applied.writtenPaths;
      backupPaths = applied.backupPaths;

      for (const entry of skillSyncEntries) {
        const appliedSkills = applySkillSyncPlan(entry.plan, {
          ...(parsed.backupDir !== undefined ? { backupDir: parsed.backupDir } : {}),
        });
        entry.installedSkills = appliedSkills.installedSkills;
        entry.writtenPaths = appliedSkills.writtenPaths;
        entry.backupPaths = appliedSkills.backupPaths;
      }
    }

    const hasChanges =
      plan.files.some((file) => file.changed) ||
      skillSyncEntries.some((entry) => entry.plan.changed);

    if (parsed.json) {
      out(
        JSON.stringify(
          {
            profile: plan.profile,
            mode: parsed.mode,
            invariantI7: 'PASS',
            applied: parsed.mode === 'apply',
            writtenPaths,
            backupPaths,
            hasChanges,
            ...(plan.sandboxReminder ? { sandboxReminder: plan.sandboxReminder } : {}),
            files: plan.files.map((file) => ({
              client: file.client,
              targetPath: file.targetPath,
              changed: file.changed,
              addedServers: file.addedServers,
              updatedServers: file.updatedServers,
              removedManagedServers: file.removedManagedServers,
              preservedUserServers: file.preservedUserServers,
              diff: file.diff,
              content: file.nextContent,
            })),
            ...(skillSyncEntries.length > 0
              ? {
                  skillSyncs: skillSyncEntries.map((entry) => ({
                    client: entry.client,
                    bundleDir: entry.plan.bundleDir,
                    targetSkillsDir: entry.plan.targetSkillsDir,
                    changed: entry.plan.changed,
                    installedSkills: entry.installedSkills,
                    writtenPaths: entry.writtenPaths,
                    backupPaths: entry.backupPaths,
                    preservedUserSkills: entry.plan.preservedUserSkills,
                    skills: entry.plan.skills.map((skill) => ({
                      dirName: skill.dirName,
                      name: skill.name,
                      description: skill.description,
                      ...(skill.version !== undefined ? { version: skill.version } : {}),
                      targetDir: skill.targetDir,
                      changed: skill.changed,
                      addedFiles: skill.addedFiles,
                      updatedFiles: skill.updatedFiles,
                      unchangedFiles: skill.unchangedFiles,
                    })),
                  })),
                }
              : {}),
          },
          null,
          2,
        ),
      );
    } else {
      const lines: string[] = [
        `mcp-sync · profile=${plan.profile} · mode=${parsed.mode}`,
        'I7 Invariant: PASS (split profile enforced; loopback-only URLs; zero literal secrets)',
      ];
      if (plan.sandboxReminder) {
        lines.push(plan.sandboxReminder);
      }
      if (backupPaths.length > 0) {
        lines.push(`Backups created: ${backupPaths.join(', ')}`);
      }
      for (const file of plan.files) {
        const status =
          parsed.mode === 'apply'
            ? file.changed
              ? 'APPLIED'
              : 'UNCHANGED'
            : file.changed
              ? 'WOULD_UPDATE'
              : 'UP_TO_DATE';
        lines.push('');
        lines.push(`[${file.client}] ${file.targetPath} (${status})`);
        if (file.addedServers.length > 0) {
          lines.push(`  + added: ${file.addedServers.join(', ')}`);
        }
        if (file.updatedServers.length > 0) {
          lines.push(`  ~ updated: ${file.updatedServers.join(', ')}`);
        }
        if (file.removedManagedServers.length > 0) {
          lines.push(`  - removed managed: ${file.removedManagedServers.join(', ')}`);
        }
        if (file.preservedUserServers.length > 0) {
          lines.push(`  = preserved user entries: ${file.preservedUserServers.join(', ')}`);
        }
        if (parsed.mode !== 'apply' && file.diff.length > 0) {
          lines.push(file.diff);
        }
      }
      for (const entry of skillSyncEntries) {
        const status =
          parsed.mode === 'apply'
            ? entry.plan.changed
              ? 'INSTALLED'
              : 'UP_TO_DATE'
            : entry.plan.changed
              ? 'WOULD_UPDATE'
              : 'UP_TO_DATE';
        lines.push('');
        lines.push(`[skills:${entry.client}] ${entry.plan.targetSkillsDir} (${status})`);
        if (entry.backupPaths.length > 0) {
          lines.push(`  backups created: ${entry.backupPaths.join(', ')}`);
        }
        if (entry.plan.preservedUserSkills.length > 0) {
          lines.push(`  = preserved user skills: ${entry.plan.preservedUserSkills.join(', ')}`);
        }
        for (const skill of entry.plan.skills) {
          if (skill.addedFiles.length > 0) {
            lines.push(`  + ${skill.dirName}: ${skill.addedFiles.join(', ')}`);
          }
          if (skill.updatedFiles.length > 0) {
            lines.push(`  ~ ${skill.dirName}: ${skill.updatedFiles.join(', ')}`);
          }
        }
      }
      out(lines.join('\n'));
    }

    if (parsed.mode === 'check' && hasChanges) {
      return 1;
    }
    return 0;
  } catch (error: unknown) {
    if (error instanceof McpSyncError) {
      err(`[${error.code}] ${error.message}`);
      return 1;
    }
    const message = error instanceof Error ? error.message : String(error);
    err(`[ERR_UNEXPECTED] ${message}`);
    return 1;
  }
}

function isExecutedDirectly(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return import.meta.url === pathToFileURL(fs.realpathSync(entry)).href;
  } catch {
    return false;
  }
}

if (isExecutedDirectly()) {
  const exitCode = runCli(process.argv.slice(2));
  if (exitCode !== 0) {
    process.exitCode = exitCode;
  }
}
