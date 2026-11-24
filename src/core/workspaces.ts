import { join, resolve } from 'node:path';
import { removeWorktree } from './git';

export interface RepoLike {
  localPath: string | null;
  defaultBranch: string;
  name: string;
}

/**
 * Absolute paths only. Git resolves a worktree path relative to the repository
 * being run in, so a relative `dataDir` silently creates the worktree *inside*
 * the repo while the harness writes to a different directory — and a later
 * `git add -A` then walks up into an unrelated parent repository.
 */
export function repoPathFor(repository: RepoLike, dataDir: string): string {
  return resolve(repository.localPath ?? join(dataDir, 'repos', repository.name));
}

export function workspacePathFor(dataDir: string, runId: string): string {
  return resolve(join(dataDir, 'workspaces', runId));
}

/** `factory/<work-item-short-id>-<slug>`; spec and implementation share it. */
export function branchNameFor(workItemUid: string, slug: string): string {
  const shortId = workItemUid.replace(/-/g, '').slice(0, 8);
  const cleanSlug =
    slug
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'work';
  return `factory/${shortId}-${cleanSlug}`;
}

export function cleanupWorkspace(repoDir: string, workspacePath: string, keep: boolean): void {
  if (keep) return;
  removeWorktree(repoDir, workspacePath);
}
