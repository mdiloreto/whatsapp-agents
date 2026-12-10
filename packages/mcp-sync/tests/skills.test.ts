import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { McpSyncError } from '../src/profiles.js';
import { applySkillSyncPlan, discoverSkillBundle, planSkillSync } from '../src/skills.js';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'mcp-sync-skills-'): string {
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

function writeSkill(
  bundleDir: string,
  dirName: string,
  skillMd: string,
  extraFiles: Record<string, string> = {},
): void {
  const skillDir = path.join(bundleDir, dirName);
  fs.mkdirSync(skillDir, { recursive: true });
  fs.writeFileSync(path.join(skillDir, 'SKILL.md'), skillMd, 'utf8');
  for (const [rel, content] of Object.entries(extraFiles)) {
    const fullPath = path.join(skillDir, rel);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.writeFileSync(fullPath, content, 'utf8');
  }
}

describe('portable SKILL.md bundle discovery, install, and drift checking', () => {
  it('discovers valid kebab-case skills with nested files and YAML frontmatter', () => {
    const bundleDir = makeTempDir();
    writeSkill(
      bundleDir,
      'discount-research',
      [
        '---',
        'name: discount-research',
        'version: "1.0.0"',
        'description: >',
        '  Discover recurring bills and active promotions.',
        '---',
        '',
        '# Discount Research',
      ].join('\n'),
      {
        'references/checklist.md': '# Checklist\n',
      },
    );
    writeSkill(
      bundleDir,
      'discount-negotiate',
      [
        '---',
        'name: discount-negotiate',
        'description: Negotiate recurring bill discounts over WhatsApp.',
        '---',
        '',
        '# Discount Negotiate',
      ].join('\n'),
    );

    // Non-skill directory (no SKILL.md) is safely ignored
    fs.mkdirSync(path.join(bundleDir, 'docs'), { recursive: true });
    fs.writeFileSync(path.join(bundleDir, 'docs', 'README.md'), 'readme', 'utf8');

    const bundle = discoverSkillBundle(bundleDir);
    expect(bundle.skills.map((s) => s.dirName)).toEqual([
      'discount-negotiate',
      'discount-research',
    ]);
    const research = bundle.skills.find((s) => s.dirName === 'discount-research');
    expect(research?.version).toBe('1.0.0');
    expect(research?.description).toBe('Discover recurring bills and active promotions.');
    expect(research?.files.map((f) => f.relativePath)).toEqual([
      'SKILL.md',
      'references/checklist.md',
    ]);
  });

  it('installs only declared skills, preserves unrelated user skills, creates backups on overwrite, and passes drift check', () => {
    const bundleDir = makeTempDir('bundle-');
    const targetSkillsDir = makeTempDir('target-skills-');
    const backupDir = makeTempDir('skill-backups-');

    writeSkill(
      bundleDir,
      'discount-research',
      '---\nname: discount-research\ndescription: Research savings.\n---\n# v1\n',
      { 'references/guide.md': 'v1 guide\n' },
    );
    writeSkill(
      bundleDir,
      'discount-negotiate',
      '---\nname: discount-negotiate\ndescription: Negotiate discounts.\n---\n# negotiate v1\n',
    );

    // Seed an unrelated user skill that MUST NOT be touched
    const userSkillDir = path.join(targetSkillsDir, 'my-private-skill');
    fs.mkdirSync(userSkillDir, { recursive: true });
    fs.writeFileSync(path.join(userSkillDir, 'SKILL.md'), '# My private skill\n', 'utf8');

    // Initial check detects missing skills
    const initialPlan = planSkillSync({ bundleDir, targetSkillsDir });
    expect(initialPlan.changed).toBe(true);
    expect(initialPlan.preservedUserSkills).toEqual(['my-private-skill']);

    // Install
    const installed = applySkillSyncPlan(initialPlan, {
      backupDir,
      now: new Date('2026-12-09T16:00:00Z'),
    });
    expect(installed.installedSkills).toEqual(['discount-negotiate', 'discount-research']);
    expect(installed.backupPaths).toEqual([]);
    expect(fs.readFileSync(path.join(userSkillDir, 'SKILL.md'), 'utf8')).toBe(
      '# My private skill\n',
    );
    expect(
      fs.readFileSync(
        path.join(targetSkillsDir, 'discount-research', 'references', 'guide.md'),
        'utf8',
      ),
    ).toBe('v1 guide\n');

    // Check immediately after install reports up to date
    const cleanPlan = planSkillSync({ bundleDir, targetSkillsDir });
    expect(cleanPlan.changed).toBe(false);
    expect(cleanPlan.preservedUserSkills).toEqual(['my-private-skill']);

    // Update bundle file -> check reports drift, apply backs up old file before updating
    fs.writeFileSync(
      path.join(bundleDir, 'discount-research', 'SKILL.md'),
      '---\nname: discount-research\ndescription: Research savings.\n---\n# v2\n',
      'utf8',
    );
    const driftPlan = planSkillSync({ bundleDir, targetSkillsDir });
    expect(driftPlan.changed).toBe(true);
    const researchDrift = driftPlan.skills.find((s) => s.dirName === 'discount-research');
    expect(researchDrift?.updatedFiles).toEqual(['SKILL.md']);
    expect(researchDrift?.unchangedFiles).toEqual(['references/guide.md']);

    const updated = applySkillSyncPlan(driftPlan, {
      backupDir,
      now: new Date('2026-12-09T16:05:00Z'),
    });
    expect(updated.backupPaths).toHaveLength(1);
    expect(updated.backupPaths[0]).toContain('.bak-20261209T160500Z');
    expect(fs.readFileSync(updated.backupPaths[0] ?? '', 'utf8')).toContain('# v1');
    expect(
      fs.readFileSync(path.join(targetSkillsDir, 'discount-research', 'SKILL.md'), 'utf8'),
    ).toContain('# v2');
    expect(fs.readFileSync(path.join(userSkillDir, 'SKILL.md'), 'utf8')).toBe(
      '# My private skill\n',
    );

    // Check after update returns changed === false
    expect(planSkillSync({ bundleDir, targetSkillsDir }).changed).toBe(false);
  });

  it('rejects non-kebab-case names, invalid frontmatter, path traversal, and escaping symlinks', () => {
    // 1. Non-kebab-case skill directory
    const badNameBundle = makeTempDir();
    writeSkill(
      badNameBundle,
      'Bad_Skill_Name',
      '---\nname: bad\ndescription: invalid dir name\n---\n',
    );
    expect(() => discoverSkillBundle(badNameBundle)).toThrow(McpSyncError);

    // 2. Missing frontmatter description
    const badFmBundle = makeTempDir();
    writeSkill(badFmBundle, 'missing-desc', '---\nname: missing-desc\n---\n# body\n');
    expect(() => discoverSkillBundle(badFmBundle)).toThrow(McpSyncError);

    // 3. Symlink escaping bundleDir
    const outsideDir = makeTempDir('outside-');
    fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'secret', 'utf8');
    const symlinkBundle = makeTempDir('symlink-bundle-');
    writeSkill(
      symlinkBundle,
      'valid-skill',
      '---\nname: valid-skill\ndescription: valid skill\n---\n# body\n',
    );
    fs.symlinkSync(
      path.join(outsideDir, 'secret.txt'),
      path.join(symlinkBundle, 'valid-skill', 'leaked.txt'),
    );
    expect(() => discoverSkillBundle(symlinkBundle)).toThrow(McpSyncError);

    // 4. Top-level skill symlink escaping bundleDir
    const topSymlinkBundle = makeTempDir('top-symlink-bundle-');
    const outsideSkillDir = path.join(outsideDir, 'external-skill');
    fs.mkdirSync(outsideSkillDir, { recursive: true });
    fs.writeFileSync(
      path.join(outsideSkillDir, 'SKILL.md'),
      '---\nname: external-skill\ndescription: external\n---\n',
      'utf8',
    );
    fs.symlinkSync(outsideSkillDir, path.join(topSymlinkBundle, 'external-skill'));
    expect(() => discoverSkillBundle(topSymlinkBundle)).toThrow(McpSyncError);

    // 5. Path traversal in onlySkills filter
    const validBundle = makeTempDir('valid-bundle-');
    const targetSkillsDir = makeTempDir('target-');
    writeSkill(
      validBundle,
      'discount-research',
      '---\nname: discount-research\ndescription: valid\n---\n',
    );
    expect(() =>
      planSkillSync({
        bundleDir: validBundle,
        targetSkillsDir,
        onlySkills: ['../escape'],
      }),
    ).toThrow(McpSyncError);
  });
});
