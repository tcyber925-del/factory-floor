import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export interface WorktreeHandle {
  path: string;
  branch: string;
  base: string;
  created: boolean;
}

function run(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

export function worktreeList(repoDir: string): string[] {
  return run(repoDir, ['worktree', 'list', '--porcelain'])
    .split('\n')
    .filter((line) => line.startsWith('worktree '))
    .map((line) => line.slice('worktree '.length).trim());
}

export function branchExists(repoDir: string, branch: string): boolean {
  try {
    run(repoDir, ['rev-parse', '--verify', `refs/heads/${branch}`]);
    return true;
  } catch {
    return false;
  }
}

/**
 * Creates a worktree at `workspacePath` on `branch` from `base`, or reuses the
 * existing one. Idempotent so a retried run does not fail on a leftover tree.
 * A branch that already exists is checked out as-is so earlier commits survive;
 * a new branch is reset to `base`.
 */
export function createWorktree(
  repoDir: string,
  workspacePath: string,
  branch: string,
  base: string,
): WorktreeHandle {
  if (existsSync(workspacePath) && worktreeList(repoDir).includes(workspacePath)) {
    return { path: workspacePath, branch, base, created: false };
  }
  mkdirSync(dirname(workspacePath), { recursive: true });
  if (branchExists(repoDir, branch)) {
    run(repoDir, ['worktree', 'add', workspacePath, branch]);
  } else {
    run(repoDir, ['worktree', 'add', '-b', branch, workspacePath, base]);
  }
  return { path: workspacePath, branch, base, created: true };
}

export function removeWorktree(repoDir: string, workspacePath: string): void {
  if (!existsSync(workspacePath)) return;
  run(repoDir, ['worktree', 'remove', '--force', workspacePath]);
}

/** Stages everything and commits with `message`; returns the new HEAD sha. */
export function commitAll(workspace: string, message: string): string {
  run(workspace, ['add', '-A']);
  run(workspace, [
    '-c',
    'user.name=Warp Factory',
    '-c',
    'user.email=factory@localhost',
    'commit',
    '-m',
    message,
  ]);
  return currentSha(workspace);
}

export function currentSha(workspace: string): string {
  return run(workspace, ['rev-parse', 'HEAD']).trim();
}

export interface DiffResult {
  diff: string;
  stat: string;
  filesChanged: number;
  additions: number;
  deletions: number;
}

export function diffAgainstBase(workspace: string, base: string): DiffResult {
  const diff = run(workspace, ['diff', `${base}...HEAD`]);
  const stat = run(workspace, ['diff', '--stat', `${base}...HEAD`]);
  const numstat = run(workspace, ['diff', '--numstat', `${base}...HEAD`]);
  let additions = 0;
  let deletions = 0;
  let filesChanged = 0;
  for (const line of numstat.split('\n')) {
    if (!line.trim()) continue;
    const [add, del] = line.split('\t');
    if (add === undefined || del === undefined) continue;
    filesChanged += 1;
    if (add !== '-') additions += Number(add);
    if (del !== '-') deletions += Number(del);
  }
  return { diff, stat, filesChanged, additions, deletions };
}

export interface MergeResult {
  merged: boolean;
  conflict: boolean;
}

/**
 * Merges `branch` into `base` in the repo, fast-forwarding when possible. On
 * conflict it aborts so the tree is never left half-merged; the human resolves
 * it, not the agent.
 */
export function mergeBranch(repoDir: string, base: string, branch: string): MergeResult {
  run(repoDir, ['checkout', base]);
  try {
    run(repoDir, ['merge', '--ff', branch]);
    return { merged: true, conflict: false };
  } catch {
    try {
      run(repoDir, ['merge', '--abort']);
    } catch {
      // Nothing to abort; the merge never started.
    }
    return { merged: false, conflict: true };
  }
}
