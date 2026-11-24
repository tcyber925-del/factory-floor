import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Committer identity for seeded repos; keeps `git commit` from needing config. */
const GIT_IDENTITY = ['-c', 'user.name=Warp Software Factory', '-c', 'user.email=factory@example.invalid'];

export interface MaterializeOptions {
  /** Template tree copied into the repo, e.g. `fixtures/repos/payments-api`. */
  templateDir: string;
  /** Absolute path the repo is created at (`repositories.local_path`). */
  repoPath: string;
  defaultBranch: string;
}

function git(cwd: string, args: string[]): string {
  return execFileSync('git', [...GIT_IDENTITY, ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

/**
 * Creates a real Git repo at `repoPath` from `templateDir` and commits it on
 * `defaultBranch`. Runs need a workable repo: `createWorktree` fails with
 * `git ENOENT` when `local_path` points at nothing.
 *
 * Idempotent — an existing repo with a commit is left untouched so a re-seed
 * does not discard work or rewrite history.
 */
export function materializeRepo(options: MaterializeOptions): { created: boolean; path: string } {
  const { templateDir, repoPath, defaultBranch } = options;

  // This runs on every demo boot, so it must never destroy what it did not
  // create: a plain directory a developer put here is left alone and reported.
  if (existsSync(repoPath) && !existsSync(join(repoPath, '.git'))) {
    throw new Error(`${repoPath} exists and is not a Git repository; leaving it untouched`);
  }
  if (existsSync(join(repoPath, '.git'))) {
    try {
      git(repoPath, ['rev-parse', '--verify', 'HEAD']);
      return { created: false, path: repoPath };
    } catch {
      // An initialised repo with no commit: fill it in below, adding to whatever
      // is already there instead of deleting it.
    }
  }

  mkdirSync(repoPath, { recursive: true });
  if (existsSync(templateDir)) {
    cpSync(templateDir, repoPath, { recursive: true });
  } else if (!existsSync(join(repoPath, 'README.md'))) {
    writeFileSync(join(repoPath, 'README.md'), `# ${repoPath.split('/').pop()}\n`);
  }

  if (!existsSync(join(repoPath, '.git'))) {
    git(repoPath, ['init', '--initial-branch', defaultBranch]);
  }
  // Template trees are copied verbatim; a `.gitignore` inside them would be a
  // template artefact, so nothing is excluded here.
  git(repoPath, ['add', '-A']);
  git(repoPath, ['commit', '--message', 'chore: seed repository']);
  return { created: true, path: repoPath };
}
