import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CreateWaAgentError,
  NOTIFICATION_SINKS,
  parseCliArgs,
  runCli,
  scaffoldAgent,
  validateAgentName,
} from '../src/index.js';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, '..', '..', '..');
const REPO_NODE_MODULES = path.join(REPO_ROOT, 'node_modules');
const SDK_PACKAGE_DIR = path.join(REPO_ROOT, 'packages', 'sdk');
const TSC_BIN = path.join(REPO_NODE_MODULES, '.bin', 'tsc');
const VITEST_BIN = path.join(REPO_NODE_MODULES, '.bin', 'vitest');

const tempDirs: string[] = [];

function makeTempDir(prefix = 'create-wa-agent-test-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function execCli(
  argv: readonly string[],
  cwd?: string,
): {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
} {
  const stdoutLines: string[] = [];
  const stderrLines: string[] = [];
  const exitCode = runCli(argv, {
    ...(cwd !== undefined ? { cwd } : {}),
    stdout: (line) => stdoutLines.push(line),
    stderr: (line) => stderrLines.push(line),
  });
  return {
    exitCode,
    stdout: stdoutLines.join('\n'),
    stderr: stderrLines.join('\n'),
  };
}

function linkWorkspaceDependencies(projectDir: string): void {
  const targetNodeModules = path.join(projectDir, 'node_modules');
  fs.mkdirSync(targetNodeModules, { recursive: true });

  for (const entry of fs.readdirSync(REPO_NODE_MODULES)) {
    if (entry === '@whatsapp-agents') {
      continue;
    }
    const src = path.join(REPO_NODE_MODULES, entry);
    const dst = path.join(targetNodeModules, entry);
    fs.symlinkSync(src, dst);
  }

  const scopeDir = path.join(targetNodeModules, '@whatsapp-agents');
  fs.mkdirSync(scopeDir, { recursive: true });
  fs.symlinkSync(SDK_PACKAGE_DIR, path.join(scopeDir, 'sdk'));
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('create-wa-agent validation and CLI', () => {
  it('validates strict kebab-case agent names and fails closed on path traversal or invalid characters', () => {
    expect(validateAgentName('bill-watcher')).toBe('bill-watcher');
    expect(validateAgentName('ops2-agent')).toBe('ops2-agent');

    const badNames = [
      '',
      '../escape',
      'a/b',
      'a\\b',
      'BadName',
      '-leading',
      'trailing-',
      'double--dash',
      '1starts-with-digit',
      'has space',
      'snake_case',
      'a'.repeat(65),
    ];

    for (const bad of badNames) {
      expect(() => validateAgentName(bad)).toThrow(CreateWaAgentError);
      const res = execCli([bad]);
      expect(res.exitCode).toBe(1);
      expect(res.stderr).toContain(
        bad.startsWith('-') ? 'ERR_CLI_ARGS' : 'ERR_INVALID_AGENT_NAME',
      );
    }
  });

  it('parses options, chooses safe default sink per role, and rejects invalid flags', () => {
    expect(parseCliArgs(['my-agent'])).toEqual({
      command: 'scaffold',
      agentName: 'my-agent',
      role: 'bot',
      sink: 'whatsapp-group',
      port: 8792,
      force: false,
    });

    expect(parseCliArgs(['my-personal-agent', '--role', 'personal', '--port', '8811'])).toEqual({
      command: 'scaffold',
      agentName: 'my-personal-agent',
      role: 'personal',
      sink: 'mcp-pull',
      port: 8811,
      force: false,
    });

    expect(parseCliArgs(['--help'])).toEqual({ command: 'help' });
    expect(execCli(['--help']).exitCode).toBe(0);
    expect(execCli(['my-agent', '--role', 'admin']).exitCode).toBe(1);
    expect(execCli(['my-agent', '--sink', 'email']).exitCode).toBe(1);
    expect(execCli(['my-agent', '--port', '80']).exitCode).toBe(1);
    expect(execCli(['my-agent', '--port', 'not-a-number']).exitCode).toBe(1);
    expect(execCli(['my-agent', '--unknown']).exitCode).toBe(1);
  });

  it('refuses to overwrite a non-empty target directory without --force and succeeds with --force', () => {
    const parentDir = makeTempDir();
    const targetDir = path.join(parentDir, 'existing-agent');
    fs.mkdirSync(targetDir, { recursive: true });
    fs.writeFileSync(path.join(targetDir, 'keep.txt'), 'existing\n', 'utf8');

    const failRes = execCli(['existing-agent', '--dir', targetDir]);
    expect(failRes.exitCode).toBe(1);
    expect(failRes.stderr).toContain('ERR_TARGET_NOT_EMPTY');

    const okRes = execCli(['existing-agent', '--dir', targetDir, '--force']);
    expect(okRes.exitCode).toBe(0);
    expect(fs.existsSync(path.join(targetDir, 'src', 'index.ts'))).toBe(true);
    expect(fs.existsSync(path.join(targetDir, 'tests', 'agent.test.ts'))).toBe(true);
  });

  it('generates all expected starter files for every supported sink', () => {
    const parentDir = makeTempDir();
    for (const sink of NOTIFICATION_SINKS) {
      const targetDir = path.join(parentDir, `agent-${sink}`);
      const res = scaffoldAgent({
        agentName: `agent-${sink}`,
        targetDir,
        role: 'bot',
        sink,
        port: 8801,
      });
      expect(res.writtenFiles).toEqual([
        'package.json',
        'tsconfig.json',
        'vitest.config.ts',
        '.gitignore',
        '.env.example',
        'README.md',
        'src/index.ts',
        'tests/agent.test.ts',
      ]);
      const envExample = fs.readFileSync(path.join(targetDir, '.env.example'), 'utf8');
      expect(envExample).toContain(`AGENT_NOTIFICATION_SINK=${sink}`);
      expect(envExample).toContain('AGENT_MCP_PORT=8801');
    }
  });
});

describe('create-wa-agent end-to-end offline compile & test', () => {
  it(
    'scaffolds a fresh bot/whatsapp-group starter agent that passes tsc --noEmit, tsc, and vitest run offline',
    () => {
      const workDir = makeTempDir('e2e-bot-');
      const targetDir = path.join(workDir, 'bill-helper');

      const cliRes = execCli([
        'bill-helper',
        '--dir',
        targetDir,
        '--role',
        'bot',
        '--sink',
        'whatsapp-group',
        '--port',
        '8794',
      ]);
      expect(cliRes.exitCode).toBe(0);
      expect(cliRes.stdout).toContain('bill-helper');

      linkWorkspaceDependencies(targetDir);

      // Typecheck without emitting
      execFileSync(TSC_BIN, ['--noEmit'], { cwd: targetDir, stdio: 'pipe' });

      // Full TypeScript build
      execFileSync(TSC_BIN, [], { cwd: targetDir, stdio: 'pipe' });
      expect(fs.existsSync(path.join(targetDir, 'dist', 'index.js'))).toBe(true);

      // Run generated Vitest unit tests
      const vitestOut = execFileSync(VITEST_BIN, ['run'], {
        cwd: targetDir,
        encoding: 'utf8',
        stdio: 'pipe',
      });
      expect(vitestOut).toContain('2 passed');
    },
    60_000,
  );

  it(
    'scaffolds a personal/ics-export starter agent that passes tsc --noEmit and vitest run offline',
    () => {
      const workDir = makeTempDir('e2e-personal-');
      const targetDir = path.join(workDir, 'renewal-tracker');

      const cliRes = execCli([
        'renewal-tracker',
        '--dir',
        targetDir,
        '--role',
        'personal',
        '--sink',
        'ics-export',
        '--port',
        '8812',
      ]);
      expect(cliRes.exitCode).toBe(0);

      linkWorkspaceDependencies(targetDir);

      execFileSync(TSC_BIN, ['--noEmit'], { cwd: targetDir, stdio: 'pipe' });
      const vitestOut = execFileSync(VITEST_BIN, ['run'], {
        cwd: targetDir,
        encoding: 'utf8',
        stdio: 'pipe',
      });
      expect(vitestOut).toContain('2 passed');
    },
    60_000,
  );
});
