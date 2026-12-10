#!/usr/bin/env node
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { scaffoldAgent } from './scaffold.js';
import {
  AGENT_ROLES,
  CreateWaAgentError,
  DEFAULT_AGENT_PORT,
  DEFAULT_AGENT_ROLE,
  NOTIFICATION_SINKS,
  defaultSinkForRole,
  validateAgentName,
  validateAgentPort,
  validateAgentRole,
  validateNotificationSink,
  type AgentRole,
  type NotificationSink,
} from './templates.js';

export interface ParsedHelpArgs {
  readonly command: 'help';
}

export interface ParsedScaffoldArgs {
  readonly command: 'scaffold';
  readonly agentName: string;
  readonly dir?: string;
  readonly role: AgentRole;
  readonly sink: NotificationSink;
  readonly port: number;
  readonly force: boolean;
}

export type ParsedCreateWaAgentArgs = ParsedHelpArgs | ParsedScaffoldArgs;

export interface CliIo {
  readonly stdout: (line: string) => void;
  readonly stderr: (line: string) => void;
  readonly cwd?: string;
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
    '  create-wa-agent <agent-name> [--dir <target-dir>] [--role bot|personal] [--sink whatsapp-group|whatsapp-dm|mcp-pull|ics-export] [--port <port>] [--force]',
    '',
    'Options:',
    '  --dir <target-dir>  Target output directory (default: ./<agent-name>)',
    `  --role <role>       WhatsApp account role (${AGENT_ROLES.join(' | ')}) [default: ${DEFAULT_AGENT_ROLE}]`,
    `  --sink <sink>       Notification sink (${NOTIFICATION_SINKS.join(' | ')}) [default: whatsapp-group for bot, mcp-pull for personal]`,
    `  --port <port>       Loopback Domain MCP server port (1024-65535) [default: ${DEFAULT_AGENT_PORT}]`,
    '  --force             Allow scaffolding into a non-empty target directory',
    '  -h, --help          Show this help message',
  ].join('\n');
}

function readFlagValue(argv: readonly string[], index: number, flag: string): string {
  const next = argv[index + 1];
  if (next === undefined || next.startsWith('-')) {
    throw new CreateWaAgentError('ERR_CLI_ARGS', `Flag '${flag}' requires a value.`);
  }
  return next;
}

export function parseCliArgs(argv: readonly string[]): ParsedCreateWaAgentArgs {
  if (argv.length === 0 || argv.includes('-h') || argv.includes('--help')) {
    return { command: 'help' };
  }

  let rawAgentName: string | undefined;
  let dir: string | undefined;
  let role: AgentRole = DEFAULT_AGENT_ROLE;
  let sink: NotificationSink | undefined;
  let port: number = DEFAULT_AGENT_PORT;
  let force = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? '';
    if (arg === '--dir') {
      dir = readFlagValue(argv, i, arg);
      i += 1;
      continue;
    }
    if (arg === '--role') {
      role = validateAgentRole(readFlagValue(argv, i, arg));
      i += 1;
      continue;
    }
    if (arg === '--sink') {
      sink = validateNotificationSink(readFlagValue(argv, i, arg));
      i += 1;
      continue;
    }
    if (arg === '--port') {
      port = validateAgentPort(readFlagValue(argv, i, arg));
      i += 1;
      continue;
    }
    if (arg === '--force') {
      force = true;
      continue;
    }
    if (arg.startsWith('-')) {
      throw new CreateWaAgentError('ERR_CLI_ARGS', `Unknown CLI argument: '${arg}'.`);
    }
    if (rawAgentName !== undefined) {
      throw new CreateWaAgentError(
        'ERR_CLI_ARGS',
        `Unexpected extra positional argument '${arg}'; expected a single <agent-name>.`,
      );
    }
    rawAgentName = arg;
  }

  if (rawAgentName === undefined) {
    throw new CreateWaAgentError('ERR_CLI_ARGS', 'Missing required positional <agent-name>.');
  }

  const agentName = validateAgentName(rawAgentName);
  const resolvedSink = sink ?? defaultSinkForRole(role);

  return {
    command: 'scaffold',
    agentName,
    ...(dir !== undefined ? { dir } : {}),
    role,
    sink: resolvedSink,
    port,
    force,
  };
}

export function runCli(argv: readonly string[], io: Partial<CliIo> = {}): number {
  const out = io.stdout ?? DEFAULT_IO.stdout;
  const err = io.stderr ?? DEFAULT_IO.stderr;

  try {
    const parsed = parseCliArgs(argv);
    if (parsed.command === 'help') {
      out(usageText());
      return 0;
    }

    const result = scaffoldAgent({
      agentName: parsed.agentName,
      ...(parsed.dir !== undefined ? { targetDir: parsed.dir } : {}),
      ...(io.cwd !== undefined ? { cwd: io.cwd } : {}),
      role: parsed.role,
      sink: parsed.sink,
      port: parsed.port,
      force: parsed.force,
    });

    out(
      [
        `Scaffolded WhatsApp domain agent '${result.agentName}' in ${result.targetDir}`,
        `  role: ${result.role}`,
        `  sink: ${result.sink}`,
        `  mcpPort: 127.0.0.1:${result.port}`,
        `  files: ${result.writtenFiles.join(', ')}`,
      ].join('\n'),
    );
    return 0;
  } catch (error: unknown) {
    if (error instanceof CreateWaAgentError) {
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
