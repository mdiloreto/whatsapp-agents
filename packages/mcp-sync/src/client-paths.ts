import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';

export const CLIENT_NAMES = [
  'claude-desktop',
  'claude-code',
  'opencode',
  'codex',
  'cursor',
  'gemini',
  'hermes',
] as const;
export const ClientNameSchema = z.enum(CLIENT_NAMES);
export type ClientName = z.infer<typeof ClientNameSchema>;

export const SKILLS_CLIENT_NAMES = [
  'claude-desktop',
  'claude-code',
  'opencode',
  'codex',
  'cursor',
  'gemini',
] as const;
export const SkillsClientNameSchema = z.enum(SKILLS_CLIENT_NAMES);
export type SkillsClientName = z.infer<typeof SkillsClientNameSchema>;

export const CLIENT_DEFAULT_FILENAMES: Readonly<Record<ClientName, string>> = {
  'claude-desktop': 'claude_desktop_config.json',
  'claude-code': '.mcp.json',
  opencode: 'opencode.json',
  codex: 'config.toml',
  cursor: 'mcp.json',
  gemini: 'settings.json',
  hermes: 'config.yaml',
};

export interface PlatformEnv {
  readonly platform: NodeJS.Platform;
  readonly homeDir: string;
  readonly appData?: string;
  readonly xdgConfigHome?: string;
  readonly xdgStateHome?: string;
}

export interface DetectedClientTarget {
  readonly client: ClientName;
  readonly configPath: string;
  readonly configDirExists: boolean;
  readonly configExists: boolean;
  readonly skillsDir?: string;
}

export function getCurrentPlatformEnv(): PlatformEnv {
  const appData = process.env.APPDATA?.trim();
  const xdgConfigHome = process.env.XDG_CONFIG_HOME?.trim();
  const xdgStateHome = process.env.XDG_STATE_HOME?.trim();
  return {
    platform: process.platform,
    homeDir: os.homedir(),
    ...(appData && appData.length > 0 ? { appData } : {}),
    ...(xdgConfigHome && xdgConfigHome.length > 0 ? { xdgConfigHome } : {}),
    ...(xdgStateHome && xdgStateHome.length > 0 ? { xdgStateHome } : {}),
  };
}

function resolveWindowsAppData(env: PlatformEnv): string {
  const configured = env.appData?.trim();
  if (configured && configured.length > 0) {
    return configured;
  }
  return path.win32.join(env.homeDir, 'AppData', 'Roaming');
}

function resolvePosixConfigHome(env: PlatformEnv): string {
  const configured = env.xdgConfigHome?.trim();
  if (configured && configured.length > 0) {
    return configured;
  }
  return path.posix.join(env.homeDir, '.config');
}

function resolvePosixStateHome(env: PlatformEnv): string {
  const configured = env.xdgStateHome?.trim();
  if (configured && configured.length > 0) {
    return configured;
  }
  return path.posix.join(env.homeDir, '.local', 'state');
}

export function resolveClientConfigPath(
  client: ClientName,
  env: PlatformEnv = getCurrentPlatformEnv(),
): string {
  const isWin = env.platform === 'win32';
  const p = isWin ? path.win32 : path.posix;

  switch (client) {
    case 'claude-desktop': {
      if (isWin) {
        return path.win32.join(resolveWindowsAppData(env), 'Claude', 'claude_desktop_config.json');
      }
      if (env.platform === 'darwin') {
        return path.posix.join(
          env.homeDir,
          'Library',
          'Application Support',
          'Claude',
          'claude_desktop_config.json',
        );
      }
      return path.posix.join(resolvePosixConfigHome(env), 'Claude', 'claude_desktop_config.json');
    }

    case 'claude-code':
      return p.join(env.homeDir, '.claude.json');

    case 'opencode': {
      if (isWin) {
        return path.win32.join(resolveWindowsAppData(env), 'opencode', 'opencode.json');
      }
      return path.posix.join(resolvePosixConfigHome(env), 'opencode', 'opencode.json');
    }

    case 'codex':
      return p.join(env.homeDir, '.codex', 'config.toml');

    case 'cursor':
      return p.join(env.homeDir, '.cursor', 'mcp.json');

    case 'gemini':
      return p.join(env.homeDir, '.gemini', 'settings.json');

    case 'hermes': {
      if (isWin) {
        return path.win32.join(
          env.homeDir,
          '.local',
          'state',
          'hermes-central-agent',
          'hermes',
          'config.yaml',
        );
      }
      return path.posix.join(
        resolvePosixStateHome(env),
        'hermes-central-agent',
        'hermes',
        'config.yaml',
      );
    }
  }
}

export function resolveClientSkillsDir(
  client: SkillsClientName,
  env: PlatformEnv = getCurrentPlatformEnv(),
): string {
  const isWin = env.platform === 'win32';
  const p = isWin ? path.win32 : path.posix;

  switch (client) {
    case 'claude-desktop': {
      if (isWin) {
        return path.win32.join(resolveWindowsAppData(env), 'Claude', 'skills');
      }
      if (env.platform === 'darwin') {
        return path.posix.join(env.homeDir, 'Library', 'Application Support', 'Claude', 'skills');
      }
      return path.posix.join(resolvePosixConfigHome(env), 'Claude', 'skills');
    }

    case 'claude-code':
      return p.join(env.homeDir, '.claude', 'skills');

    case 'opencode': {
      if (isWin) {
        return path.win32.join(resolveWindowsAppData(env), 'opencode', 'skills');
      }
      return path.posix.join(resolvePosixConfigHome(env), 'opencode', 'skills');
    }

    case 'codex':
      return p.join(env.homeDir, '.codex', 'skills');

    case 'cursor':
      return p.join(env.homeDir, '.cursor', 'skills');

    case 'gemini':
      return p.join(env.homeDir, '.gemini', 'skills');
  }
}

export function isSkillsClientName(client: ClientName): client is SkillsClientName {
  return (SKILLS_CLIENT_NAMES as readonly string[]).includes(client);
}

export function detectClientTargets(
  env: PlatformEnv = getCurrentPlatformEnv(),
): readonly DetectedClientTarget[] {
  const pathLib = env.platform === 'win32' ? path.win32 : path.posix;
  return CLIENT_NAMES.map((client) => {
    const configPath = resolveClientConfigPath(client, env);
    const configDir = pathLib.dirname(configPath);
    const skillsDir = isSkillsClientName(client) ? resolveClientSkillsDir(client, env) : undefined;
    return {
      client,
      configPath,
      configDirExists: fs.existsSync(configDir),
      configExists: fs.existsSync(configPath),
      ...(skillsDir !== undefined ? { skillsDir } : {}),
    };
  });
}
