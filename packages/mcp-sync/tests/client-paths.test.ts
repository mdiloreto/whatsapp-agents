import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CLIENT_NAMES,
  SKILLS_CLIENT_NAMES,
  detectClientTargets,
  resolveClientConfigPath,
  resolveClientSkillsDir,
  type PlatformEnv,
} from '../src/client-paths.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-sync-paths-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('cross-platform AI client config & skills path discovery', () => {
  const darwinEnv: PlatformEnv = {
    platform: 'darwin',
    homeDir: '/Users/user',
  };

  const win32Env: PlatformEnv = {
    platform: 'win32',
    homeDir: 'C:\\Users\\user',
    appData: 'C:\\Users\\user\\AppData\\Roaming',
  };

  const linuxEnv: PlatformEnv = {
    platform: 'linux',
    homeDir: '/home/user',
  };

  it('resolves all 7 client config paths on macOS (darwin)', () => {
    expect(CLIENT_NAMES).toHaveLength(7);
    expect(resolveClientConfigPath('claude-desktop', darwinEnv)).toBe(
      '/Users/user/Library/Application Support/Claude/claude_desktop_config.json',
    );
    expect(resolveClientConfigPath('claude-code', darwinEnv)).toBe('/Users/user/.claude.json');
    expect(resolveClientConfigPath('opencode', darwinEnv)).toBe(
      '/Users/user/.config/opencode/opencode.json',
    );
    expect(resolveClientConfigPath('codex', darwinEnv)).toBe('/Users/user/.codex/config.toml');
    expect(resolveClientConfigPath('cursor', darwinEnv)).toBe('/Users/user/.cursor/mcp.json');
    expect(resolveClientConfigPath('gemini', darwinEnv)).toBe('/Users/user/.gemini/settings.json');
    expect(resolveClientConfigPath('hermes', darwinEnv)).toBe(
      '/Users/user/.local/state/hermes-central-agent/hermes/config.yaml',
    );
  });

  it('resolves all 7 client config paths on Windows (win32)', () => {
    expect(resolveClientConfigPath('claude-desktop', win32Env)).toBe(
      'C:\\Users\\user\\AppData\\Roaming\\Claude\\claude_desktop_config.json',
    );
    expect(resolveClientConfigPath('claude-code', win32Env)).toBe('C:\\Users\\user\\.claude.json');
    expect(resolveClientConfigPath('opencode', win32Env)).toBe(
      'C:\\Users\\user\\AppData\\Roaming\\opencode\\opencode.json',
    );
    expect(resolveClientConfigPath('codex', win32Env)).toBe(
      'C:\\Users\\user\\.codex\\config.toml',
    );
    expect(resolveClientConfigPath('cursor', win32Env)).toBe('C:\\Users\\user\\.cursor\\mcp.json');
    expect(resolveClientConfigPath('gemini', win32Env)).toBe(
      'C:\\Users\\user\\.gemini\\settings.json',
    );
    expect(resolveClientConfigPath('hermes', win32Env)).toBe(
      'C:\\Users\\user\\.local\\state\\hermes-central-agent\\hermes\\config.yaml',
    );

    // Fallback when APPDATA is omitted on Windows
    const winNoAppData: PlatformEnv = { platform: 'win32', homeDir: 'C:\\Users\\user' };
    expect(resolveClientConfigPath('claude-desktop', winNoAppData)).toBe(
      'C:\\Users\\user\\AppData\\Roaming\\Claude\\claude_desktop_config.json',
    );
  });

  it('resolves all 7 client config paths on Linux including XDG overrides', () => {
    expect(resolveClientConfigPath('claude-desktop', linuxEnv)).toBe(
      '/home/user/.config/Claude/claude_desktop_config.json',
    );
    expect(resolveClientConfigPath('claude-code', linuxEnv)).toBe('/home/user/.claude.json');
    expect(resolveClientConfigPath('opencode', linuxEnv)).toBe(
      '/home/user/.config/opencode/opencode.json',
    );
    expect(resolveClientConfigPath('codex', linuxEnv)).toBe('/home/user/.codex/config.toml');
    expect(resolveClientConfigPath('cursor', linuxEnv)).toBe('/home/user/.cursor/mcp.json');
    expect(resolveClientConfigPath('gemini', linuxEnv)).toBe('/home/user/.gemini/settings.json');
    expect(resolveClientConfigPath('hermes', linuxEnv)).toBe(
      '/home/user/.local/state/hermes-central-agent/hermes/config.yaml',
    );

    const customXdg: PlatformEnv = {
      platform: 'linux',
      homeDir: '/home/user',
      xdgConfigHome: '/home/user/xdg-cfg',
      xdgStateHome: '/home/user/xdg-state',
    };
    expect(resolveClientConfigPath('claude-desktop', customXdg)).toBe(
      '/home/user/xdg-cfg/Claude/claude_desktop_config.json',
    );
    expect(resolveClientConfigPath('opencode', customXdg)).toBe(
      '/home/user/xdg-cfg/opencode/opencode.json',
    );
    expect(resolveClientConfigPath('hermes', customXdg)).toBe(
      '/home/user/xdg-state/hermes-central-agent/hermes/config.yaml',
    );
  });

  it('resolves default skills directories across macOS, Windows, and Linux for all 6 skills clients', () => {
    expect(SKILLS_CLIENT_NAMES).toHaveLength(6);

    expect(resolveClientSkillsDir('claude-desktop', darwinEnv)).toBe(
      '/Users/user/Library/Application Support/Claude/skills',
    );
    expect(resolveClientSkillsDir('claude-code', darwinEnv)).toBe('/Users/user/.claude/skills');
    expect(resolveClientSkillsDir('opencode', darwinEnv)).toBe('/Users/user/.config/opencode/skills');
    expect(resolveClientSkillsDir('codex', darwinEnv)).toBe('/Users/user/.codex/skills');
    expect(resolveClientSkillsDir('cursor', darwinEnv)).toBe('/Users/user/.cursor/skills');
    expect(resolveClientSkillsDir('gemini', darwinEnv)).toBe('/Users/user/.gemini/skills');

    expect(resolveClientSkillsDir('claude-desktop', win32Env)).toBe(
      'C:\\Users\\user\\AppData\\Roaming\\Claude\\skills',
    );
    expect(resolveClientSkillsDir('claude-code', win32Env)).toBe('C:\\Users\\user\\.claude\\skills');
    expect(resolveClientSkillsDir('opencode', win32Env)).toBe(
      'C:\\Users\\user\\AppData\\Roaming\\opencode\\skills',
    );
    expect(resolveClientSkillsDir('codex', win32Env)).toBe('C:\\Users\\user\\.codex\\skills');
    expect(resolveClientSkillsDir('cursor', win32Env)).toBe('C:\\Users\\user\\.cursor\\skills');
    expect(resolveClientSkillsDir('gemini', win32Env)).toBe('C:\\Users\\user\\.gemini\\skills');

    expect(resolveClientSkillsDir('claude-desktop', linuxEnv)).toBe(
      '/home/user/.config/Claude/skills',
    );
    expect(resolveClientSkillsDir('opencode', linuxEnv)).toBe('/home/user/.config/opencode/skills');
  });

  it('detects installed client config files and directories', () => {
    const fakeHome = makeTempDir();
    const env: PlatformEnv = { platform: 'linux', homeDir: fakeHome };

    const opencodePath = resolveClientConfigPath('opencode', env);
    fs.mkdirSync(path.dirname(opencodePath), { recursive: true });
    fs.writeFileSync(opencodePath, '{"mcp":{}}', 'utf8');

    const cursorDir = path.dirname(resolveClientConfigPath('cursor', env));
    fs.mkdirSync(cursorDir, { recursive: true });

    const detected = detectClientTargets(env);
    expect(detected).toHaveLength(7);

    const opencodeTarget = detected.find((d) => d.client === 'opencode');
    expect(opencodeTarget?.configDirExists).toBe(true);
    expect(opencodeTarget?.configExists).toBe(true);
    expect(opencodeTarget?.skillsDir).toBe(resolveClientSkillsDir('opencode', env));

    const cursorTarget = detected.find((d) => d.client === 'cursor');
    expect(cursorTarget?.configDirExists).toBe(true);
    expect(cursorTarget?.configExists).toBe(false);

    const hermesTarget = detected.find((d) => d.client === 'hermes');
    expect(hermesTarget?.skillsDir).toBeUndefined();
  });
});
