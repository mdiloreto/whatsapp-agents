import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  McpSyncError,
  createTimestampedBackup,
  formatBackupTimestamp,
  writeFileAtomically,
} from './profiles.js';

const KEBAB_CASE_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export interface SkillFrontmatter {
  readonly name: string;
  readonly description: string;
  readonly version?: string;
}

export interface DiscoveredSkillFile {
  readonly relativePath: string;
  readonly sourcePath: string;
  readonly sha256: string;
}

export interface DiscoveredSkill {
  readonly dirName: string;
  readonly name: string;
  readonly description: string;
  readonly version?: string;
  readonly sourceDir: string;
  readonly files: readonly DiscoveredSkillFile[];
}

export interface DiscoveredSkillBundle {
  readonly bundleDir: string;
  readonly skills: readonly DiscoveredSkill[];
}

export interface PlanSkillSyncOptions {
  readonly bundleDir: string;
  readonly targetSkillsDir: string;
  readonly onlySkills?: readonly string[];
}

export type SkillFileAction = 'add' | 'update' | 'unchanged';

export interface PlannedSkillFileSync {
  readonly relativePath: string;
  readonly sourcePath: string;
  readonly targetPath: string;
  readonly action: SkillFileAction;
}

export interface PlannedSkillSync {
  readonly dirName: string;
  readonly name: string;
  readonly description: string;
  readonly version?: string;
  readonly targetDir: string;
  readonly changed: boolean;
  readonly files: readonly PlannedSkillFileSync[];
  readonly addedFiles: readonly string[];
  readonly updatedFiles: readonly string[];
  readonly unchangedFiles: readonly string[];
}

export interface SkillSyncPlan {
  readonly bundleDir: string;
  readonly targetSkillsDir: string;
  readonly changed: boolean;
  readonly skills: readonly PlannedSkillSync[];
  readonly preservedUserSkills: readonly string[];
}

export interface ApplySkillSyncOptions {
  readonly backupDir?: string;
  readonly createBackup?: boolean;
  readonly now?: Date;
}

export interface ApplySkillSyncResult {
  readonly installedSkills: readonly string[];
  readonly writtenPaths: readonly string[];
  readonly backupPaths: readonly string[];
}

function compareCodePoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isWithinDirectory(baseDir: string, candidatePath: string): boolean {
  const rel = path.relative(baseDir, candidatePath);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function sha256Buffer(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

export function parseSkillFrontmatter(content: string, skillPath: string): SkillFrontmatter {
  const normalized = content.replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) {
    throw new McpSyncError(
      'ERR_INVALID_SKILL_BUNDLE',
      `Skill file '${skillPath}' must begin with YAML frontmatter ('---').`,
    );
  }

  const lines = normalized.split('\n');
  let endIndex = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i]?.trim() === '---') {
      endIndex = i;
      break;
    }
  }

  if (endIndex === -1) {
    throw new McpSyncError(
      'ERR_INVALID_SKILL_BUNDLE',
      `Skill file '${skillPath}' has unterminated YAML frontmatter.`,
    );
  }

  const frontmatterLines = lines.slice(1, endIndex);
  const fields = new Map<string, string>();

  for (let i = 0; i < frontmatterLines.length; i += 1) {
    const line = frontmatterLines[i] ?? '';
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith('#')) {
      continue;
    }
    if (line.startsWith(' ') || line.startsWith('\t')) {
      continue;
    }

    const match = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (!match) {
      throw new McpSyncError(
        'ERR_INVALID_SKILL_BUNDLE',
        `Malformed YAML frontmatter line in '${skillPath}': '${line}'.`,
      );
    }

    const key = (match[1] ?? '').trim();
    const rawValue = (match[2] ?? '').trim();

    if (rawValue === '>' || rawValue === '>-' || rawValue === '|' || rawValue === '|-') {
      const blockLines: string[] = [];
      while (i + 1 < frontmatterLines.length) {
        const nextLine = frontmatterLines[i + 1] ?? '';
        if (nextLine.startsWith(' ') || nextLine.startsWith('\t') || nextLine.trim() === '') {
          blockLines.push(nextLine.trim());
          i += 1;
        } else {
          break;
        }
      }
      const joined = (rawValue.startsWith('>') ? blockLines.join(' ') : blockLines.join('\n')).trim();
      fields.set(key, joined);
    } else {
      fields.set(key, unquoteYamlScalar(rawValue));
    }
  }

  const name = fields.get('name')?.trim() ?? '';
  const description = fields.get('description')?.trim() ?? '';
  const version = fields.get('version')?.trim();

  if (name.length === 0) {
    throw new McpSyncError(
      'ERR_INVALID_SKILL_BUNDLE',
      `Skill file '${skillPath}' frontmatter is missing required non-empty 'name'.`,
    );
  }
  if (description.length === 0) {
    throw new McpSyncError(
      'ERR_INVALID_SKILL_BUNDLE',
      `Skill file '${skillPath}' frontmatter is missing required non-empty 'description'.`,
    );
  }

  return {
    name,
    description,
    ...(version && version.length > 0 ? { version } : {}),
  };
}

function resolveSafePathWithin(baseRealDir: string, candidatePath: string, label: string): string {
  let realPath: string;
  try {
    realPath = fs.realpathSync(candidatePath);
  } catch {
    throw new McpSyncError(
      'ERR_INVALID_SKILL_BUNDLE',
      `Unresolvable or broken symlink for ${label}: '${candidatePath}'.`,
    );
  }
  if (realPath !== baseRealDir && !isWithinDirectory(baseRealDir, realPath)) {
    throw new McpSyncError(
      'ERR_INVALID_SKILL_BUNDLE',
      `Path traversal or symlink escape detected for ${label}: '${candidatePath}' resolves outside '${baseRealDir}'.`,
    );
  }
  return realPath;
}

function collectSkillFilesRecursive(
  bundleRealPath: string,
  skillRealDir: string,
  currentDir: string,
  relSegments: readonly string[],
  out: DiscoveredSkillFile[],
): void {
  const entries = fs.readdirSync(currentDir, { withFileTypes: true });
  entries.sort((a, b) => compareCodePoint(a.name, b.name));

  for (const entry of entries) {
    if (
      entry.name === '.' ||
      entry.name === '..' ||
      entry.name.includes('/') ||
      entry.name.includes('\\')
    ) {
      throw new McpSyncError(
        'ERR_INVALID_SKILL_BUNDLE',
        `Unsafe entry name '${entry.name}' inside skill directory '${skillRealDir}'.`,
      );
    }

    const entryPath = path.join(currentDir, entry.name);
    const lstat = fs.lstatSync(entryPath);
    const nextSegments = [...relSegments, entry.name];

    if (lstat.isSymbolicLink()) {
      const targetReal = resolveSafePathWithin(skillRealDir, entryPath, `entry '${entry.name}'`);
      resolveSafePathWithin(bundleRealPath, targetReal, `entry '${entry.name}'`);
      const targetStat = fs.statSync(targetReal);
      if (targetStat.isDirectory()) {
        collectSkillFilesRecursive(bundleRealPath, skillRealDir, targetReal, nextSegments, out);
      } else if (targetStat.isFile()) {
        const buf = fs.readFileSync(targetReal);
        out.push({
          relativePath: nextSegments.join('/'),
          sourcePath: targetReal,
          sha256: sha256Buffer(buf),
        });
      }
      continue;
    }

    if (lstat.isDirectory()) {
      collectSkillFilesRecursive(bundleRealPath, skillRealDir, entryPath, nextSegments, out);
      continue;
    }

    if (lstat.isFile()) {
      const buf = fs.readFileSync(entryPath);
      out.push({
        relativePath: nextSegments.join('/'),
        sourcePath: entryPath,
        sha256: sha256Buffer(buf),
      });
    }
  }
}

export function discoverSkillBundle(bundleDir: string): DiscoveredSkillBundle {
  if (!fs.existsSync(bundleDir)) {
    throw new McpSyncError(
      'ERR_INVALID_SKILL_BUNDLE',
      `Skill bundle directory not found: '${bundleDir}'.`,
    );
  }

  const stat = fs.statSync(bundleDir);
  if (!stat.isDirectory()) {
    throw new McpSyncError(
      'ERR_INVALID_SKILL_BUNDLE',
      `Skill bundle path is not a directory: '${bundleDir}'.`,
    );
  }

  const bundleRealPath = fs.realpathSync(bundleDir);
  const entries = fs.readdirSync(bundleRealPath, { withFileTypes: true });
  entries.sort((a, b) => compareCodePoint(a.name, b.name));

  const skills: DiscoveredSkill[] = [];

  for (const entry of entries) {
    const entryPath = path.join(bundleRealPath, entry.name);
    const lstat = fs.lstatSync(entryPath);

    let skillRealDir: string;
    if (lstat.isSymbolicLink()) {
      skillRealDir = resolveSafePathWithin(bundleRealPath, entryPath, `skill '${entry.name}'`);
      if (!fs.statSync(skillRealDir).isDirectory()) {
        continue;
      }
    } else if (lstat.isDirectory()) {
      skillRealDir = entryPath;
    } else {
      continue;
    }

    const skillMdCandidate = path.join(skillRealDir, 'SKILL.md');
    if (!fs.existsSync(skillMdCandidate)) {
      continue;
    }

    if (!KEBAB_CASE_REGEX.test(entry.name)) {
      throw new McpSyncError(
        'ERR_INVALID_SKILL_BUNDLE',
        `Invalid skill directory name '${entry.name}': skill directory names must be strict kebab-case.`,
      );
    }

    const skillMdReal = resolveSafePathWithin(
      skillRealDir,
      skillMdCandidate,
      `SKILL.md in '${entry.name}'`,
    );
    resolveSafePathWithin(bundleRealPath, skillMdReal, `SKILL.md in '${entry.name}'`);

    const skillMdContent = fs.readFileSync(skillMdReal, 'utf8');
    const frontmatter = parseSkillFrontmatter(skillMdContent, skillMdReal);

    const files: DiscoveredSkillFile[] = [];
    collectSkillFilesRecursive(bundleRealPath, skillRealDir, skillRealDir, [], files);
    files.sort((a, b) => compareCodePoint(a.relativePath, b.relativePath));

    skills.push({
      dirName: entry.name,
      name: frontmatter.name,
      description: frontmatter.description,
      ...(frontmatter.version !== undefined ? { version: frontmatter.version } : {}),
      sourceDir: skillRealDir,
      files,
    });
  }

  if (skills.length === 0) {
    throw new McpSyncError(
      'ERR_INVALID_SKILL_BUNDLE',
      `No valid skill directories containing SKILL.md were found in '${bundleDir}'.`,
    );
  }

  return {
    bundleDir: bundleRealPath,
    skills,
  };
}

export function planSkillSync(options: PlanSkillSyncOptions): SkillSyncPlan {
  if (options.targetSkillsDir.trim().length === 0) {
    throw new McpSyncError('ERR_CLI_ARGS', 'targetSkillsDir must be a non-empty path.');
  }

  const bundle = discoverSkillBundle(options.bundleDir);
  let selectedSkills: readonly DiscoveredSkill[] = bundle.skills;

  if (options.onlySkills !== undefined) {
    if (options.onlySkills.length === 0) {
      throw new McpSyncError(
        'ERR_INVALID_SKILL_BUNDLE',
        'onlySkills filter cannot be empty when specified.',
      );
    }
    const bundleByDir = new Map(bundle.skills.map((s) => [s.dirName, s]));
    const filtered: DiscoveredSkill[] = [];
    const seen = new Set<string>();

    for (const requested of options.onlySkills) {
      if (!KEBAB_CASE_REGEX.test(requested)) {
        throw new McpSyncError(
          'ERR_INVALID_SKILL_BUNDLE',
          `Invalid skill name '${requested}': must be strict kebab-case without path traversal.`,
        );
      }
      const match = bundleByDir.get(requested);
      if (!match) {
        throw new McpSyncError(
          'ERR_INVALID_SKILL_BUNDLE',
          `Requested skill '${requested}' was not found in bundle '${options.bundleDir}'.`,
        );
      }
      if (!seen.has(requested)) {
        seen.add(requested);
        filtered.push(match);
      }
    }
    selectedSkills = filtered;
  }

  const resolvedTargetRoot = path.resolve(options.targetSkillsDir);
  const selectedDirNames = new Set(selectedSkills.map((s) => s.dirName));
  const preservedUserSkills: string[] = [];

  if (fs.existsSync(resolvedTargetRoot)) {
    const rootStat = fs.statSync(resolvedTargetRoot);
    if (!rootStat.isDirectory()) {
      throw new McpSyncError(
        'ERR_INVALID_CONFIG',
        `Target skills path '${resolvedTargetRoot}' exists and is not a directory.`,
      );
    }
    const existingEntries = fs.readdirSync(resolvedTargetRoot, { withFileTypes: true });
    for (const entry of existingEntries) {
      if (
        (entry.isDirectory() || entry.isSymbolicLink()) &&
        !selectedDirNames.has(entry.name)
      ) {
        preservedUserSkills.push(entry.name);
      }
    }
    preservedUserSkills.sort(compareCodePoint);
  }

  const plannedSkills: PlannedSkillSync[] = selectedSkills.map((skill) => {
    const targetDir = path.join(resolvedTargetRoot, skill.dirName);
    if (!isWithinDirectory(resolvedTargetRoot, targetDir)) {
      throw new McpSyncError(
        'ERR_INVALID_SKILL_BUNDLE',
        `Computed target directory '${targetDir}' escapes '${resolvedTargetRoot}'.`,
      );
    }

    if (fs.existsSync(targetDir)) {
      const targetLstat = fs.lstatSync(targetDir);
      if (targetLstat.isSymbolicLink()) {
        const targetRealRoot = fs.realpathSync(resolvedTargetRoot);
        resolveSafePathWithin(targetRealRoot, targetDir, `target skill '${skill.dirName}'`);
      }
    }

    const addedFiles: string[] = [];
    const updatedFiles: string[] = [];
    const unchangedFiles: string[] = [];

    const plannedFiles: PlannedSkillFileSync[] = skill.files.map((file) => {
      const targetPath = path.join(targetDir, ...file.relativePath.split('/'));
      if (!isWithinDirectory(targetDir, targetPath)) {
        throw new McpSyncError(
          'ERR_INVALID_SKILL_BUNDLE',
          `Computed target file '${targetPath}' escapes '${targetDir}'.`,
        );
      }

      let action: SkillFileAction;
      if (!fs.existsSync(targetPath)) {
        action = 'add';
        addedFiles.push(file.relativePath);
      } else {
        const existingBuf = fs.readFileSync(targetPath);
        if (sha256Buffer(existingBuf) === file.sha256) {
          action = 'unchanged';
          unchangedFiles.push(file.relativePath);
        } else {
          action = 'update';
          updatedFiles.push(file.relativePath);
        }
      }

      return {
        relativePath: file.relativePath,
        sourcePath: file.sourcePath,
        targetPath,
        action,
      };
    });

    return {
      dirName: skill.dirName,
      name: skill.name,
      description: skill.description,
      ...(skill.version !== undefined ? { version: skill.version } : {}),
      targetDir,
      changed: addedFiles.length > 0 || updatedFiles.length > 0,
      files: plannedFiles,
      addedFiles,
      updatedFiles,
      unchangedFiles,
    };
  });

  return {
    bundleDir: bundle.bundleDir,
    targetSkillsDir: resolvedTargetRoot,
    changed: plannedSkills.some((s) => s.changed),
    skills: plannedSkills,
    preservedUserSkills,
  };
}

export function applySkillSyncPlan(
  plan: SkillSyncPlan,
  options: ApplySkillSyncOptions = {},
): ApplySkillSyncResult {
  const createBackup = options.createBackup ?? true;
  const timestamp = formatBackupTimestamp(options.now);
  const installedSkills: string[] = [];
  const writtenPaths: string[] = [];
  const backupPaths: string[] = [];

  for (const skill of plan.skills) {
    installedSkills.push(skill.dirName);
    for (const file of skill.files) {
      if (file.action === 'unchanged' && fs.existsSync(file.targetPath)) {
        continue;
      }

      if (file.action === 'update' && createBackup && fs.existsSync(file.targetPath)) {
        const backupPath = createTimestampedBackup(
          file.targetPath,
          timestamp,
          options.backupDir,
          path.join(skill.dirName, ...file.relativePath.split('/')),
        );
        backupPaths.push(backupPath);
      }

      const sourceBytes = fs.readFileSync(file.sourcePath);
      writeFileAtomically(file.targetPath, sourceBytes);
      writtenPaths.push(file.targetPath);
    }
  }

  return {
    installedSkills,
    writtenPaths,
    backupPaths,
  };
}
