import fs from 'node:fs';
import path from 'node:path';
import {
  CreateWaAgentError,
  DEFAULT_AGENT_PORT,
  DEFAULT_AGENT_ROLE,
  defaultSinkForRole,
  renderStarterFiles,
  validateAgentName,
  validateAgentPort,
  validateAgentRole,
  validateNotificationSink,
  type AgentRole,
  type NotificationSink,
} from './templates.js';

export interface ScaffoldAgentOptions {
  readonly agentName: string;
  readonly targetDir?: string;
  readonly cwd?: string;
  readonly role?: AgentRole;
  readonly sink?: NotificationSink;
  readonly port?: number;
  readonly force?: boolean;
}

export interface ScaffoldAgentResult {
  readonly agentName: string;
  readonly targetDir: string;
  readonly role: AgentRole;
  readonly sink: NotificationSink;
  readonly port: number;
  readonly writtenFiles: readonly string[];
}

function isWithinDirectory(baseDir: string, candidatePath: string): boolean {
  const rel = path.relative(baseDir, candidatePath);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

export function scaffoldAgent(options: ScaffoldAgentOptions): ScaffoldAgentResult {
  const agentName = validateAgentName(options.agentName);
  const role = validateAgentRole(options.role ?? DEFAULT_AGENT_ROLE);
  const sink = validateNotificationSink(options.sink ?? defaultSinkForRole(role));
  const port = validateAgentPort(options.port ?? DEFAULT_AGENT_PORT);
  const cwd = path.resolve(options.cwd ?? process.cwd());

  let targetDir: string;
  if (options.targetDir !== undefined) {
    const trimmedDir = options.targetDir.trim();
    if (trimmedDir.length === 0 || trimmedDir.includes('\0')) {
      throw new CreateWaAgentError(
        'ERR_INVALID_OPTION',
        'Invalid --dir value: must be a non-empty filesystem path.',
      );
    }
    targetDir = path.resolve(cwd, trimmedDir);
  } else {
    targetDir = path.resolve(cwd, agentName);
  }

  if (fs.existsSync(targetDir)) {
    const stat = fs.statSync(targetDir);
    if (!stat.isDirectory()) {
      throw new CreateWaAgentError(
        'ERR_TARGET_NOT_EMPTY',
        `Target path '${targetDir}' already exists and is not a directory.`,
      );
    }
    const existingEntries = fs.readdirSync(targetDir);
    if (existingEntries.length > 0 && options.force !== true) {
      throw new CreateWaAgentError(
        'ERR_TARGET_NOT_EMPTY',
        `Target directory '${targetDir}' is not empty. Pass --force to overwrite.`,
      );
    }
  }

  const files = renderStarterFiles({ agentName, role, sink, port });
  fs.mkdirSync(targetDir, { recursive: true });

  const writtenFiles: string[] = [];
  for (const file of files) {
    const outputPath = path.resolve(targetDir, file.relativePath);
    if (!isWithinDirectory(targetDir, outputPath)) {
      throw new CreateWaAgentError(
        'ERR_INVALID_OPTION',
        `Refusing to write file outside target directory: '${file.relativePath}'.`,
      );
    }
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(outputPath, file.content, 'utf8');
    writtenFiles.push(file.relativePath);
  }

  return {
    agentName,
    targetDir,
    role,
    sink,
    port,
    writtenFiles,
  };
}
