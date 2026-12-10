import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runCli, type CliIo } from '../src/cli.js';
import { resolveClientConfigPath, resolveClientSkillsDir, type PlatformEnv } from '../src/client-paths.js';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'mcp-sync-cli-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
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

function execCli(
  argv: readonly string[],
  extraIo: Partial<CliIo> = {},
): {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
} {
  const stdoutLines: string[] = [];
  const stderrLines: string[] = [];
  const exitCode = runCli(argv, {
    ...extraIo,
    stdout: (line) => stdoutLines.push(line),
    stderr: (line) => stderrLines.push(line),
  });
  return {
    exitCode,
    stdout: stdoutLines.join('\n'),
    stderr: stderrLines.join('\n'),
  };
}

function writeOpsServersFile(dir: string): string {
  const configPath = path.join(dir, 'ops-servers.json');
  fs.writeFileSync(
    configPath,
    JSON.stringify(
      {
        servers: [
          {
            id: 'billcutter-agent',
            tomlKey: 'billcutter_agent',
            kind: 'domain-agent',
            url: 'http://127.0.0.1:8795/mcp',
            scopes: ['read', 'propose'],
            transport: 'http',
            tokenEnvVar: 'BILLCUTTER_MCP_TOKEN',
          },
        ],
      },
      null,
      2,
    ),
    'utf8',
  );
  return configPath;
}

describe('mcp-sync CLI end-to-end', () => {
  it('defaults to dry-run and NEVER writes files even when --out-dir is passed', () => {
    const outDir = makeTempDir();
    const res = execCli(['--profile', 'wa-reader', '--client', 'all', '--out-dir', outDir]);

    expect(res.exitCode).toBe(0);
    expect(res.stderr).toBe('');
    expect(res.stdout).toContain('mode=dry-run');
    expect(res.stdout).toContain('I7 Invariant: PASS');
    expect(fs.readdirSync(outDir)).toEqual([]);
  });

  it('refuses --mode apply without explicit --out-dir, --target-file, or --detect-client-paths', () => {
    const workDir = makeTempDir();
    const configPath = writeOpsServersFile(workDir);

    const res = execCli([
      '--profile',
      'ops',
      '--config',
      configPath,
      '--client',
      'claude-desktop',
      '--mode',
      'apply',
    ]);
    expect(res.exitCode).toBe(1);
    expect(res.stderr).toContain('ERR_CLI_ARGS');
    expect(res.stderr).toContain('--detect-client-paths');
  });

  it('applies ops profile to all 7 clients with backups, preserves user servers, and passes --mode check', () => {
    const workDir = makeTempDir();
    const outDir = makeTempDir();
    const configPath = writeOpsServersFile(workDir);

    // Seed an existing Claude Desktop config with a user server + stale whatsapp-gateway
    const claudeDesktopPath = path.join(outDir, 'claude_desktop_config.json');
    fs.writeFileSync(
      claudeDesktopPath,
      JSON.stringify({
        mcpServers: {
          user_custom: { type: 'http', url: 'http://127.0.0.1:9999/mcp' },
          'whatsapp-gateway': { type: 'http', url: 'http://127.0.0.1:8788/mcp' },
        },
      }),
      'utf8',
    );

    // Check before apply detects drift (exit 1) and leaves missing files untouched
    const checkBefore = execCli([
      '--profile',
      'ops',
      '--config',
      configPath,
      '--client',
      'all',
      '--mode',
      'check',
      '--out-dir',
      outDir,
    ]);
    expect(checkBefore.exitCode).toBe(1);
    expect(fs.existsSync(path.join(outDir, 'config.toml'))).toBe(false);

    // Apply writes all 7 client files and backs up claude_desktop_config.json
    const applyRes = execCli([
      '--profile',
      'ops',
      '--config',
      configPath,
      '--client',
      'all',
      '--mode',
      'apply',
      '--out-dir',
      outDir,
      '--json',
    ]);
    expect(applyRes.exitCode).toBe(0);

    const parsedApply = JSON.parse(applyRes.stdout) as {
      applied: boolean;
      writtenPaths: string[];
      backupPaths: string[];
      invariantI7: string;
    };
    expect(parsedApply.invariantI7).toBe('PASS');
    expect(parsedApply.applied).toBe(true);
    expect(parsedApply.writtenPaths).toHaveLength(7);
    expect(parsedApply.backupPaths).toHaveLength(1);
    expect(parsedApply.backupPaths[0]).toContain('claude_desktop_config.json.bak-');
    expect(fs.existsSync(parsedApply.backupPaths[0] ?? '')).toBe(true);

    // Verify user_custom survived and whatsapp-gateway was removed
    const claudeAfter = JSON.parse(fs.readFileSync(claudeDesktopPath, 'utf8')) as {
      mcpServers: Record<string, unknown>;
    };
    expect(claudeAfter.mcpServers.user_custom).toBeDefined();
    expect(claudeAfter.mcpServers['billcutter-agent']).toBeDefined();
    expect(claudeAfter.mcpServers['whatsapp-gateway']).toBeUndefined();

    // Check after apply returns 0 (UP_TO_DATE)
    const checkAfter = execCli([
      '--profile',
      'ops',
      '--config',
      configPath,
      '--client',
      'all',
      '--mode',
      'check',
      '--out-dir',
      outDir,
    ]);
    expect(checkAfter.exitCode).toBe(0);
    expect(checkAfter.stdout).toContain('UP_TO_DATE');
  });

  it('supports --detect-client-paths with cross-platform paths and preserves unrelated user entries', () => {
    const fakeHome = makeTempDir();
    const workDir = makeTempDir();
    const configPath = writeOpsServersFile(workDir);
    const darwinEnv: PlatformEnv = { platform: 'darwin', homeDir: fakeHome };

    const targetPath = resolveClientConfigPath('claude-desktop', darwinEnv);
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.writeFileSync(
      targetPath,
      JSON.stringify({ mcpServers: { existing_user: { type: 'http', url: 'http://127.0.0.1:9001' } } }),
      'utf8',
    );

    const applyRes = execCli(
      [
        '--profile',
        'ops',
        '--config',
        configPath,
        '--client',
        'claude-desktop',
        '--mode',
        'apply',
        '--detect-client-paths',
      ],
      { platformEnv: darwinEnv },
    );
    expect(applyRes.exitCode).toBe(0);
    expect(applyRes.stdout).toContain('Backups created:');

    const updated = JSON.parse(fs.readFileSync(targetPath, 'utf8')) as {
      mcpServers: Record<string, unknown>;
    };
    expect(updated.mcpServers.existing_user).toBeDefined();
    expect(updated.mcpServers['billcutter-agent']).toBeDefined();

    const checkRes = execCli(
      [
        '--profile',
        'ops',
        '--config',
        configPath,
        '--client',
        'claude-desktop',
        '--mode',
        'check',
        '--detect-client-paths',
      ],
      { platformEnv: darwinEnv },
    );
    expect(checkRes.exitCode).toBe(0);
    expect(checkRes.stdout).toContain('UP_TO_DATE');
  });

  it('fails closed with ERR_INVARIANT_I7 without modifying any file when config mixes gateway read and propose', () => {
    const workDir = makeTempDir();
    const outDir = makeTempDir();
    const badConfigPath = path.join(workDir, 'mixed-i7.json');
    fs.writeFileSync(
      badConfigPath,
      JSON.stringify({
        aliasScope: ['alias_savings_group'],
        servers: [
          {
            id: 'billcutter-agent',
            tomlKey: 'billcutter_agent',
            kind: 'domain-agent',
            url: 'http://127.0.0.1:8795/mcp',
            scopes: ['read', 'propose'],
            transport: 'http',
            tokenEnvVar: 'BILLCUTTER_MCP_TOKEN',
          },
        ],
      }),
      'utf8',
    );

    const res = execCli([
      '--profile',
      'hermes',
      '--config',
      badConfigPath,
      '--client',
      'claude-desktop',
      '--mode',
      'apply',
      '--out-dir',
      outDir,
    ]);
    expect(res.exitCode).toBe(1);
    expect(res.stderr).toContain('ERR_INVARIANT_I7');
    expect(fs.readdirSync(outDir)).toEqual([]);
  });

  it('supports hermes with --alias-scope and --target-file + --json', () => {
    const outDir = makeTempDir();
    const targetFile = path.join(outDir, 'hermes-custom.yaml');

    const res = execCli([
      '--profile',
      'hermes',
      '--alias-scope',
      'alias_savings_group',
      '--client',
      'hermes',
      '--mode',
      'apply',
      '--target-file',
      targetFile,
      '--json',
    ]);
    expect(res.exitCode).toBe(0);

    const parsed = JSON.parse(res.stdout) as {
      profile: string;
      writtenPaths: string[];
      files: { client: string; content: string }[];
    };
    expect(parsed.profile).toBe('hermes');
    expect(parsed.writtenPaths).toEqual([targetFile]);
    expect(fs.readFileSync(targetFile, 'utf8')).toBe(parsed.files[0]?.content);
  });

  it('installs and checks SKILL.md bundles via `mcp-sync skills install|check`', () => {
    const fakeHome = makeTempDir();
    const bundleDir = makeTempDir('bundle-');
    const linuxEnv: PlatformEnv = { platform: 'linux', homeDir: fakeHome };

    const skillDir = path.join(bundleDir, 'discount-research');
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(
      path.join(skillDir, 'SKILL.md'),
      '---\nname: discount-research\ndescription: Research recurring bills.\n---\n# Research\n',
      'utf8',
    );

    const targetSkillsDir = resolveClientSkillsDir('opencode', linuxEnv);
    fs.mkdirSync(path.join(targetSkillsDir, 'unrelated-skill'), { recursive: true });
    fs.writeFileSync(
      path.join(targetSkillsDir, 'unrelated-skill', 'SKILL.md'),
      '# Keep me\n',
      'utf8',
    );

    // Check before install returns exit code 1
    const checkBefore = execCli(
      ['skills', 'check', '--from', bundleDir, '--client', 'opencode'],
      { platformEnv: linuxEnv },
    );
    expect(checkBefore.exitCode).toBe(1);
    expect(checkBefore.stdout).toContain('DRIFT');

    // Install into client's resolved skills dir
    const installRes = execCli(
      ['skills', 'install', '--from', bundleDir, '--client', 'opencode', '--json'],
      { platformEnv: linuxEnv },
    );
    expect(installRes.exitCode).toBe(0);
    const parsedInstall = JSON.parse(installRes.stdout) as {
      installedSkills: string[];
      preservedUserSkills: string[];
      applied: boolean;
    };
    expect(parsedInstall.applied).toBe(true);
    expect(parsedInstall.installedSkills).toEqual(['discount-research']);
    expect(parsedInstall.preservedUserSkills).toEqual(['unrelated-skill']);

    // Unrelated skill remained intact
    expect(
      fs.readFileSync(path.join(targetSkillsDir, 'unrelated-skill', 'SKILL.md'), 'utf8'),
    ).toBe('# Keep me\n');

    // Check after install returns exit code 0
    const checkAfter = execCli(
      ['skills', 'check', '--from', bundleDir, '--client', 'opencode'],
      { platformEnv: linuxEnv },
    );
    expect(checkAfter.exitCode).toBe(0);
    expect(checkAfter.stdout).toContain('UP_TO_DATE');
  });

  it('supports apply subcommand, --dry-run, --check, comma-separated --client, --with-skills, and negotiator profile', () => {
    const fakeHome = makeTempDir();
    const workDir = makeTempDir();
    const bundleDir = makeTempDir('bundle-');
    const configPath = writeOpsServersFile(workDir);
    const linuxEnv: PlatformEnv = { platform: 'linux', homeDir: fakeHome };

    const skillDir = path.join(bundleDir, 'discount-research');
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(
      path.join(skillDir, 'SKILL.md'),
      '---\nname: discount-research\ndescription: Research recurring bills.\n---\n# Research\n',
      'utf8',
    );

    // --dry-run preview with comma-separated clients and --with-skills does not write disk
    const dryRunRes = execCli(
      [
        '--profile',
        'ops',
        '--config',
        configPath,
        '--client',
        'claude-desktop,opencode',
        '--with-skills',
        bundleDir,
        '--dry-run',
        '--detect-client-paths',
      ],
      { platformEnv: linuxEnv },
    );
    expect(dryRunRes.exitCode).toBe(0);
    expect(dryRunRes.stdout).toContain('mode=dry-run');
    expect(dryRunRes.stdout).toContain('[claude-desktop]');
    expect(dryRunRes.stdout).toContain('[opencode]');
    expect(dryRunRes.stdout).toContain('[skills:claude-desktop]');
    expect(dryRunRes.stdout).toContain('[skills:opencode]');
    expect(fs.existsSync(resolveClientConfigPath('claude-desktop', linuxEnv))).toBe(false);
    expect(fs.existsSync(resolveClientSkillsDir('opencode', linuxEnv))).toBe(false);

    // --check detects missing configs and skills (exit 1)
    const checkBefore = execCli(
      [
        '--profile',
        'ops',
        '--config',
        configPath,
        '--client',
        'claude-desktop,opencode',
        '--with-skills',
        bundleDir,
        '--check',
        '--detect-client-paths',
      ],
      { platformEnv: linuxEnv },
    );
    expect(checkBefore.exitCode).toBe(1);

    // `mcp-sync apply` installs both MCP configs and skills for both clients
    const applyRes = execCli(
      [
        'apply',
        '--profile',
        'ops',
        '--config',
        configPath,
        '--client',
        'claude-desktop,opencode',
        '--with-skills',
        bundleDir,
        '--detect-client-paths',
        '--json',
      ],
      { platformEnv: linuxEnv },
    );
    expect(applyRes.exitCode).toBe(0);
    const parsedApply = JSON.parse(applyRes.stdout) as {
      applied: boolean;
      writtenPaths: string[];
      skillSyncs: { client: string; installedSkills: string[] }[];
    };
    expect(parsedApply.applied).toBe(true);
    expect(parsedApply.writtenPaths).toHaveLength(2);
    expect(parsedApply.skillSyncs).toHaveLength(2);
    expect(parsedApply.skillSyncs[0]?.installedSkills).toEqual(['discount-research']);
    expect(parsedApply.skillSyncs[1]?.installedSkills).toEqual(['discount-research']);

    // --check passes (exit 0) once both configs and skills match
    const checkAfter = execCli(
      [
        '--profile',
        'ops',
        '--config',
        configPath,
        '--client',
        'claude-desktop,opencode',
        '--with-skills',
        bundleDir,
        '--check',
        '--detect-client-paths',
      ],
      { platformEnv: linuxEnv },
    );
    expect(checkAfter.exitCode).toBe(0);

    // negotiator profile dry-run with bounded --alias-scope succeeds
    const negotiatorRes = execCli([
      '--profile',
      'negotiator',
      '--alias-scope',
      'alias_isp_support',
      '--client',
      'claude-desktop',
      '--dry-run',
      '--json',
    ]);
    expect(negotiatorRes.exitCode).toBe(0);
    const parsedNegotiator = JSON.parse(negotiatorRes.stdout) as {
      profile: string;
      invariantI7: string;
    };
    expect(parsedNegotiator.profile).toBe('negotiator');
    expect(parsedNegotiator.invariantI7).toBe('PASS');

    // Conflicting mode flags fail closed
    expect(
      execCli(['apply', '--profile', 'wa-reader', '--dry-run', '--client', 'claude-desktop'])
        .exitCode,
    ).toBe(1);
  });

  it('rejects invalid CLI flags and supports --help', () => {
    expect(execCli(['--unknown']).exitCode).toBe(1);
    expect(execCli(['--profile', 'nope']).exitCode).toBe(1);
    expect(execCli(['--profile', 'ops']).exitCode).toBe(1);
    expect(execCli(['--profile', 'wa-reader', '--client', 'bogus']).exitCode).toBe(1);
    expect(
      execCli(['--profile', 'wa-reader', '--client', 'all', '--target-file', '/tmp/x.json'])
        .exitCode,
    ).toBe(1);
    expect(execCli(['skills', 'bogus']).exitCode).toBe(1);
    expect(execCli(['--help']).exitCode).toBe(0);
    expect(execCli(['skills', '--help']).exitCode).toBe(0);
  });
});
