import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { materializeRepo } from '../../src/core/repo-materialize';

const roots: string[] = [];

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'wf-materialize-'));
  roots.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('materializeRepo', () => {
  it('creates a real repository from the template with a commit', () => {
    const root = scratch();
    const templateDir = join(root, 'template');
    mkdirSync(templateDir, { recursive: true });
    writeFileSync(join(templateDir, 'index.ts'), 'export const answer = 42;\n');
    const repoPath = join(root, 'repos', 'api');

    const result = materializeRepo({ templateDir, repoPath, defaultBranch: 'main' });

    expect(result.created).toBe(true);
    expect(readFileSync(join(repoPath, 'index.ts'), 'utf8')).toContain('42');
    expect(execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: repoPath, encoding: 'utf8' }).trim()).toBe('main');
    expect(execFileSync('git', ['rev-list', '--count', 'HEAD'], { cwd: repoPath, encoding: 'utf8' }).trim()).toBe('1');
  });

  it('leaves an existing repository and its history alone', () => {
    const root = scratch();
    const templateDir = join(root, 'template');
    mkdirSync(templateDir, { recursive: true });
    writeFileSync(join(templateDir, 'index.ts'), 'export const answer = 42;\n');
    const repoPath = join(root, 'repos', 'api');
    materializeRepo({ templateDir, repoPath, defaultBranch: 'main' });
    writeFileSync(join(repoPath, 'index.ts'), 'export const answer = 43;\n');
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qam', 'local work'], { cwd: repoPath });

    const result = materializeRepo({ templateDir, repoPath, defaultBranch: 'main' });

    expect(result.created).toBe(false);
    // The developer's uncommitted edit survives: this runs on every demo boot.
    expect(readFileSync(join(repoPath, 'index.ts'), 'utf8')).toContain('43');
    expect(execFileSync('git', ['rev-list', '--count', 'HEAD'], { cwd: repoPath, encoding: 'utf8' }).trim()).toBe('2');
  });

  it('refuses to touch a directory it did not create', () => {
    const root = scratch();
    const templateDir = join(root, 'template');
    mkdirSync(templateDir, { recursive: true });
    writeFileSync(join(templateDir, 'index.ts'), 'export const answer = 42;\n');
    const repoPath = join(root, 'repos', 'api');
    mkdirSync(repoPath, { recursive: true });
    writeFileSync(join(repoPath, 'notes.md'), 'mine\n');

    expect(() => materializeRepo({ templateDir, repoPath, defaultBranch: 'main' })).toThrow(
      /not a Git repository/,
    );
    expect(existsSync(join(repoPath, 'notes.md'))).toBe(true);
    expect(existsSync(join(repoPath, 'index.ts'))).toBe(false);
  });
});
