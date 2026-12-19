import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  assertRepoRoot,
  commitAll,
  createWorktree,
  currentSha,
  deleteBranch,
  diffAgainstBase,
  fetchRemoteBranch,
  mergeBranch,
  pruneWorktrees,
  remoteBranchState,
  removeWorktree,
  syncBaseBranch,
  worktreeList,
} from '../../src/core/git';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

function makeTempRepo(dir: string): void {
  git(dir, 'init', '-b', 'main');
  git(dir, 'config', 'user.email', 'test@example.com');
  git(dir, 'config', 'user.name', 'Test');
  writeFileSync(join(dir, 'factory.config.json'), JSON.stringify({ testCommand: 'true' }));
  writeFileSync(join(dir, 'README.md'), '# Demo\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-m', 'init');
}

describe('git workspace layer', () => {
  let root: string;
  let repo: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'gitws-'));
    repo = join(root, 'repo');
    mkdirSync(repo, { recursive: true });
    makeTempRepo(repo);
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('creates a worktree on a new branch and reuses it on a second call', () => {
    const workspace = join(root, 'workspaces', 'run_1');
    const first = createWorktree(repo, workspace, 'factory/abc-slug', 'main');
    expect(first.path).toBe(workspace);
    const second = createWorktree(repo, workspace, 'factory/abc-slug', 'main');
    expect(second.path).toBe(workspace);
    const list = worktreeList(repo);
    expect(list.filter((entry) => entry.includes('run_1'))).toHaveLength(1);
  });

  it('commits changes and produces a live, changing diff', () => {
    const workspace = join(root, 'workspaces', 'run_2');
    createWorktree(repo, workspace, 'factory/def-slug', 'main');
    writeFileSync(join(workspace, 'note.md'), 'hello\n');
    const sha = commitAll(workspace, 'feat: add a note');
    expect(sha).toMatch(/^[0-9a-f]{40}$/);
    expect(currentSha(workspace)).toBe(sha);
    const firstDiff = diffAgainstBase(workspace, 'main');
    expect(firstDiff.diff).toContain('note.md');
    expect(firstDiff.filesChanged).toBeGreaterThan(0);
    writeFileSync(join(workspace, 'note.md'), 'hello world\n');
    commitAll(workspace, 'fix: tweak the note');
    const secondDiff = diffAgainstBase(workspace, 'main');
    expect(secondDiff.diff).not.toBe(firstDiff.diff);
    expect(secondDiff.diff).toContain('hello world');
  });

  it('removes a worktree and leaves git worktree list clean', () => {
    const workspace = join(root, 'workspaces', 'run_3');
    createWorktree(repo, workspace, 'factory/ghi-slug', 'main');
    removeWorktree(repo, workspace);
    expect(worktreeList(repo).some((entry) => entry.includes('run_3'))).toBe(false);
  });

  it('prunes a worktree registration whose directory disappeared before deleting its branch', () => {
    const workspace = join(root, 'workspaces', 'run_stale');
    createWorktree(repo, workspace, 'factory/stale-slug', 'main');
    rmSync(workspace, { recursive: true, force: true });
    expect(() => deleteBranch(repo, 'factory/stale-slug')).toThrow();
    pruneWorktrees(repo);
    expect(() => deleteBranch(repo, 'factory/stale-slug')).not.toThrow();
  });

  it('moves a worktree to a branch that a remote conversation pushed', async () => {
    const remote = join(root, 'remote.git');
    git(root, 'init', '--bare', remote);
    git(repo, 'remote', 'add', 'origin', remote);
    git(repo, 'push', '-u', 'origin', 'main');
    git(remote, 'symbolic-ref', 'HEAD', 'refs/heads/main');

    const other = join(root, 'other');
    git(root, 'clone', '--branch', 'main', remote, other);
    git(other, 'config', 'user.email', 'test@example.com');
    git(other, 'config', 'user.name', 'Test');
    git(other, 'checkout', '-b', 'factory/remote');
    writeFileSync(join(other, 'remote.md'), 'remote\n');
    git(other, 'add', '-A');
    git(other, 'commit', '-m', 'remote work');
    git(other, 'push', 'origin', 'factory/remote');
    const remoteSha = git(other, 'rev-parse', 'HEAD').trim();

    const workspace = join(root, 'workspaces', 'remote');
    createWorktree(repo, workspace, 'factory/local', 'main');
    const localSha = currentSha(workspace);
    expect(await remoteBranchState(workspace, 'factory/remote')).toEqual({
      state: 'present',
      sha: remoteSha,
    });
    expect(await remoteBranchState(workspace, 'factory/missing')).toEqual({ state: 'absent' });
    expect(currentSha(workspace)).toBe(localSha);
    expect(await fetchRemoteBranch(workspace, 'factory/remote')).toBe(true);
    expect(currentSha(workspace)).toBe(remoteSha);
  });

  it('refuses to adopt a remote branch over uncommitted changes', async () => {
    const remote = join(root, 'dirty-remote.git');
    git(root, 'init', '--bare', remote);
    git(repo, 'remote', 'add', 'origin', remote);
    git(repo, 'push', '-u', 'origin', 'main');
    git(remote, 'symbolic-ref', 'HEAD', 'refs/heads/main');

    const other = join(root, 'other-dirty');
    git(root, 'clone', '--branch', 'main', remote, other);
    git(other, 'config', 'user.email', 'test@example.com');
    git(other, 'config', 'user.name', 'Test');
    git(other, 'checkout', '-b', 'factory/dirty');
    writeFileSync(join(other, 'remote.md'), 'remote\n');
    git(other, 'add', '-A');
    git(other, 'commit', '-m', 'remote work');
    git(other, 'push', 'origin', 'factory/dirty');

    const workspace = join(root, 'workspaces', 'dirty');
    createWorktree(repo, workspace, 'factory/local', 'main');
    writeFileSync(join(workspace, 'README.md'), '# dirty\n');

    expect(await fetchRemoteBranch(workspace, 'factory/dirty')).toBe(false);
    expect(currentSha(workspace)).toBe(git(workspace, 'rev-parse', 'HEAD').trim());
  });

  it('rethrows an aborted remote read', async () => {
    const controller = new AbortController();
    controller.abort();
    const workspace = join(root, 'workspaces', 'abort');
    createWorktree(repo, workspace, 'factory/abort', 'main');

    await expect(
      remoteBranchState(workspace, 'factory/remote', {
        url: join(root, 'missing.git'),
        signal: controller.signal,
      }),
    ).rejects.toThrow();
  });

  it('reads and adopts a remote branch without an origin remote', async () => {
    const remote = join(root, 'no-origin.git');
    git(root, 'init', '--bare', remote);
    git(repo, 'push', remote, 'main');

    const other = join(root, 'other-no-origin');
    git(root, 'clone', '--branch', 'main', remote, other);
    git(other, 'config', 'user.email', 'test@example.com');
    git(other, 'config', 'user.name', 'Test');
    git(other, 'checkout', '-b', 'factory/remote');
    writeFileSync(join(other, 'remote.md'), 'remote\n');
    git(other, 'add', '-A');
    git(other, 'commit', '-m', 'remote work');
    git(other, 'push', 'origin', 'factory/remote');
    const remoteSha = git(other, 'rev-parse', 'HEAD').trim();

    const workspace = join(root, 'workspaces', 'no-origin');
    createWorktree(repo, workspace, 'factory/local', 'main');
    expect(await remoteBranchState(workspace, 'factory/remote', { url: remote })).toEqual({
      state: 'present',
      sha: remoteSha,
    });
    expect(await fetchRemoteBranch(workspace, 'factory/remote', { url: remote })).toBe(true);
    expect(currentSha(workspace)).toBe(remoteSha);
  });

  it('fast-forwards the local base to the remote tip before diffing', async () => {
    const remote = join(root, 'base-remote.git');
    git(root, 'init', '--bare', remote);
    git(repo, 'push', remote, 'main');

    const other = join(root, 'other-base');
    git(root, 'clone', '--branch', 'main', remote, other);
    git(other, 'config', 'user.email', 'test@example.com');
    git(other, 'config', 'user.name', 'Test');
    writeFileSync(join(other, 'base.md'), 'base\n');
    git(other, 'add', '-A');
    git(other, 'commit', '-m', 'base work');
    git(other, 'push', 'origin', 'main');
    git(other, 'checkout', '-b', 'factory/worker');
    writeFileSync(join(other, 'feature.md'), 'feature\n');
    git(other, 'add', '-A');
    git(other, 'commit', '-m', 'feature work');
    git(other, 'push', 'origin', 'factory/worker');

    const workspace = join(root, 'workspaces', 'base-sync');
    createWorktree(repo, workspace, 'factory/local', 'main');
    expect(await fetchRemoteBranch(workspace, 'factory/worker', { url: remote })).toBe(true);
    expect(diffAgainstBase(workspace, 'main').diff).toContain('base.md');

    const localBaseBefore = git(repo, 'rev-parse', 'main').trim();
    expect(await syncBaseBranch(workspace, 'main', { url: remote })).toBe(true);
    expect(git(repo, 'rev-parse', 'main').trim()).toBe(localBaseBefore);
    const after = diffAgainstBase(workspace, 'origin/main');
    expect(after.diff).not.toContain('base.md');
    expect(after.diff).toContain('feature.md');
  });

  it('fast-forwards a merge when the base has not moved', () => {
    const workspace = join(root, 'workspaces', 'run_4');
    createWorktree(repo, workspace, 'factory/jkl-slug', 'main');
    writeFileSync(join(workspace, 'a.txt'), 'a\n');
    commitAll(workspace, 'feat: add a');
    const result = mergeBranch(repo, 'main', 'factory/jkl-slug');
    expect(result.merged).toBe(true);
    expect(git(repo, 'log', '--oneline').includes('feat: add a')).toBe(true);
  });

  it('aborts a conflicting merge and reports it without a half-merged tree', () => {
    const workspace = join(root, 'workspaces', 'run_5');
    createWorktree(repo, workspace, 'factory/mno-slug', 'main');
    writeFileSync(join(workspace, 'README.md'), '# Branch change\n');
    commitAll(workspace, 'feat: branch edit');
    // Advance main so the two touch the same file differently.
    writeFileSync(join(repo, 'README.md'), '# Main change\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-m', 'main edit');
    const result = mergeBranch(repo, 'main', 'factory/mno-slug');
    expect(result.merged).toBe(false);
    expect(result.conflict).toBe(true);
    // No merge in progress and no conflict markers committed.
    expect(git(repo, 'status', '--porcelain').trim()).toBe('');
    expect(() => git(repo, 'rev-parse', '--verify', 'MERGE_HEAD')).toThrow();
  });

  /**
   * A workspace that is not its own repo root used to make `git add -A` walk
   * up and commit into an unrelated parent repository — the factory's own
   * checkout. The guard has to refuse instead of silently polluting it.
   */
  it('refuses to commit a directory that is not a repository root', () => {
    const notARepo = join(root, 'loose', 'dir');
    mkdirSync(notARepo, { recursive: true });
    writeFileSync(join(notARepo, 'a.txt'), 'a\n');

    expect(() => commitAll(notARepo, 'feat: nope')).toThrow(/not a Git repository root/);
    // The parent repo's history is untouched by the refused commit.
    expect(git(repo, 'log', '--oneline').includes('feat: nope')).toBe(false);
  });

  it('reports the resolved root so a mispointed workspace is diagnosable', () => {
    const nested = join(repo, 'nested', 'workspace');
    mkdirSync(nested, { recursive: true });
    expect(() => assertRepoRoot(nested)).toThrow(new RegExp(`resolved to ${repo}`));
  });
});
