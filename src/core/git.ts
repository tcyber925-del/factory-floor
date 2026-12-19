import { execFile, execFileSync, type ExecFileOptions } from 'node:child_process';
import { existsSync, mkdirSync, realpathSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface WorktreeHandle {
  path: string;
  branch: string;
  base: string;
  created: boolean;
}

/** Committer identity for operations that write history; CI has no global one. */
const IDENTITY = ['-c', 'user.name=Warp Factory', '-c', 'user.email=factory@localhost'];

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

export function deleteBranch(repoDir: string, branch: string): void {
  if (!branchExists(repoDir, branch)) return;
  run(repoDir, ['branch', '-D', branch]);
}

export function branchExists(repoDir: string, branch: string): boolean {
  try {
    run(repoDir, ['rev-parse', '--verify', `refs/heads/${branch}`]);
    return true;
  } catch {
    return false;
  }
}

const PROTECTED_BRANCHES = new Set(['main', 'master']);

/**
 * The branch comes from the harness's result payload, so treat it as untrusted:
 * it must be a syntactically valid local ref, must not be the base branch, and
 * must exist in the checkout. This keeps option-like or revision-like strings
 * out of git argv and stops a misreported branch from pushing main.
 */
export function assertPushableBranch(
  repoDir: string,
  branch: string,
  baseBranch: string,
): void {
  if (branch === '' || branch.startsWith('-')) {
    throw new Error(`branch ${JSON.stringify(branch)} is not a safe local branch name`);
  }
  if (branch === baseBranch || PROTECTED_BRANCHES.has(branch)) {
    throw new Error(`branch ${branch} is the base branch and cannot be pushed`);
  }
  try {
    run(repoDir, ['check-ref-format', `refs/heads/${branch}`]);
  } catch {
    throw new Error(`branch ${JSON.stringify(branch)} is not a safe local branch name`);
  }
  if (!branchExists(repoDir, branch)) {
    throw new Error(`branch ${branch} does not exist in the local checkout`);
  }
}

/**
 * Creates `branch` at `base` with one empty commit, so a seeded PR has a real
 * ref to merge. A no-op when the branch already exists, and a missing `base`
 * throws rather than silently inventing history.
 */
export function createSeededBranch(
  repoDir: string,
  branch: string,
  base: string,
  message: string,
): boolean {
  if (branchExists(repoDir, branch)) return false;
  run(repoDir, ['checkout', base]);
  run(repoDir, ['checkout', '-b', branch]);
  run(repoDir, [...IDENTITY, 'commit', '--allow-empty', '--message', message]);
  run(repoDir, ['checkout', base]);
  return true;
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
  const registered = worktreeList(repoDir);
  if (existsSync(workspacePath) && registered.includes(workspacePath)) {
    return { path: workspacePath, branch, base, created: false };
  }
  // A crash can leave the registration behind after the directory is gone.
  // Prune that stale entry so `worktree add` can recreate the path.
  if (!existsSync(workspacePath) && registered.includes(workspacePath)) {
    run(repoDir, ['worktree', 'prune']);
  }
  // A crash can also leave a plain directory at the target path without a git
  // registration. A real worktree always has a `.git` link, so only remove the
  // directory when that link is absent.
  if (
    existsSync(workspacePath) &&
    !registered.includes(workspacePath) &&
    !existsSync(join(workspacePath, '.git'))
  ) {
    rmSync(workspacePath, { recursive: true, force: true });
  }
  mkdirSync(dirname(workspacePath), { recursive: true });
  if (branchExists(repoDir, branch)) {
    // An older failed attempt may have left the main worktree on this branch;
    // git refuses to check the same branch out twice.
    if (run(repoDir, ['rev-parse', '--abbrev-ref', 'HEAD']).trim() === branch) {
      run(repoDir, ['checkout', base]);
    }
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

/**
 * Detaches a kept worktree so its branch ref can be deleted while the files
 * stay available for inspection.
 */
export function detachWorktree(workspacePath: string): void {
  run(workspacePath, ['checkout', '--detach']);
}

/** Drops registrations for worktrees whose directory disappeared. */
export function pruneWorktrees(repoDir: string): void {
  run(repoDir, ['worktree', 'prune']);
}

export interface RemoteGitOptions {
  /** Remote name or URL; defaults to `origin`. */
  url?: string;
  token?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

function gitAuthEnv(token?: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
  if (token) {
    const basic = Buffer.from(`x-access-token:${token}`).toString('base64');
    env.GIT_CONFIG_COUNT = '1';
    env.GIT_CONFIG_KEY_0 = 'http.https://github.com/.extraHeader';
    env.GIT_CONFIG_VALUE_0 = `Authorization: Basic ${basic}`;
  }
  return env;
}

/**
 * Fetches one remote branch into its `origin/` ref without touching the
 * worktree. Returns false when the branch is absent or the fetch fails.
 */
async function fetchRemoteRef(
  workspace: string,
  branch: string,
  options: RemoteGitOptions = {},
): Promise<boolean> {
  if (branch === '' || branch.startsWith('-')) return false;
  const url = options.url ?? 'origin';
  const env = gitAuthEnv(options.token);
  const timeoutMs = options.timeoutMs ?? 120_000;
  try {
    run(workspace, ['check-ref-format', `refs/heads/${branch}`]);
    await runAsync(
      'git',
      ['fetch', '--quiet', url, `+refs/heads/${branch}:refs/remotes/origin/${branch}`],
      {
        cwd: workspace,
        encoding: 'utf8',
        env,
        timeout: timeoutMs,
        killSignal: 'SIGKILL',
        signal: options.signal,
      },
    );
    return true;
  } catch (error) {
    if (options.signal?.aborted) throw error;
    return false;
  }
}

export type RemoteBranchState =
  | { state: 'present'; sha: string }
  | { state: 'absent' }
  | { state: 'error' };

/**
 * Reads the remote worker branch before a run. `absent` is a first run;
 * `error` means the remote could not be read and a reused branch cannot be
 * trusted. Network calls are async and abortable so a slow remote does not
 * block the Fastify event loop or ignore a run stop.
 */
export async function remoteBranchState(
  workspace: string,
  branch: string,
  options: RemoteGitOptions = {},
): Promise<RemoteBranchState> {
  if (branch === '' || branch.startsWith('-')) return { state: 'error' };
  const url = options.url ?? 'origin';
  const env = gitAuthEnv(options.token);
  const timeoutMs = options.timeoutMs ?? 120_000;
  const execOptions: ExecFileOptions = {
    cwd: workspace,
    encoding: 'utf8',
    env,
    timeout: timeoutMs,
    killSignal: 'SIGKILL',
    signal: options.signal,
  };
  try {
    run(workspace, ['check-ref-format', `refs/heads/${branch}`]);
    const listed = (
      await runAsyncOutput('git', ['ls-remote', '--heads', url, `refs/heads/${branch}`], execOptions)
    ).trim();
    if (listed === '') return { state: 'absent' };
    const sha = listed.split(/\s+/)[0] ?? '';
    if (!/^[0-9a-f]{40}$/.test(sha)) return { state: 'error' };
    await runAsync(
      'git',
      ['fetch', '--quiet', url, `+refs/heads/${branch}:refs/remotes/origin/${branch}`],
      execOptions,
    );
    return { state: 'present', sha };
  } catch (error) {
    if (options.signal?.aborted) throw error;
    return { state: 'error' };
  }
}

/** True when the workspace has staged, unstaged, or untracked changes. */
export function worktreeIsDirty(workspace: string): boolean {
  return run(workspace, ['status', '--porcelain']).trim() !== '';
}

/**
 * Moves the local branch to the remote's copy after a conversation pushed it.
 * The later forge push is then a no-op or fast-forward, so an existing pull
 * request can be adopted instead of failing on a non-fast-forward push.
 */
export async function fetchRemoteBranch(
  workspace: string,
  branch: string,
  options: RemoteGitOptions = {},
): Promise<boolean> {
  if (!(await fetchRemoteRef(workspace, branch, options))) return false;
  try {
    if (worktreeIsDirty(workspace)) return false;
    run(workspace, ['checkout', '-B', branch, `origin/${branch}`]);
    return true;
  } catch (error) {
    if (options.signal?.aborted) throw error;
    return false;
  }
}

/**
 * Fetches the remote base branch into `refs/remotes/origin/<base>`.
 *
 * Callers that need an up-to-date base diff against `origin/<base>` instead of
 * rewriting `refs/heads/<base>`: the repository's main checkout may have that
 * local branch checked out, and moving the ref would leave its index and
 * working tree at the old commit.
 */
export async function syncBaseBranch(
  workspace: string,
  baseBranch: string,
  options: RemoteGitOptions = {},
): Promise<boolean> {
  if (baseBranch === '' || baseBranch.startsWith('-')) return false;
  const url = options.url ?? 'origin';
  const env = gitAuthEnv(options.token);
  const timeoutMs = options.timeoutMs ?? 120_000;
  try {
    run(workspace, ['check-ref-format', `refs/heads/${baseBranch}`]);
    await runAsync(
      'git',
      ['fetch', '--quiet', url, `+refs/heads/${baseBranch}:refs/remotes/origin/${baseBranch}`],
      {
        cwd: workspace,
        encoding: 'utf8',
        env,
        timeout: timeoutMs,
        killSignal: 'SIGKILL',
        signal: options.signal,
      },
    );
    run(workspace, ['rev-parse', `refs/remotes/origin/${baseBranch}`]);
    return true;
  } catch (error) {
    if (options.signal?.aborted) throw error;
    return false;
  }
}

/**
 * Stages everything and commits with `message`; returns the new HEAD sha.
 *
 * The workspace must be the root of its own repository. Without this check a
 * workspace path that is not a repo root makes git walk up to an unrelated
 * parent repository and commit the factory's work into it.
 */
export function commitAll(workspace: string, message: string): string {
  assertRepoRoot(workspace);
  run(workspace, ['add', '-A']);
  run(workspace, [...IDENTITY, 'commit', '-m', message]);
  return currentSha(workspace);
}

/** Throws unless `workspace` is itself the top level of a Git repository. */
export function assertRepoRoot(workspace: string): void {
  let top: string;
  try {
    top = run(workspace, ['rev-parse', '--show-toplevel']).trim();
  } catch {
    // Not inside any repository: rev-parse itself fails. Report the same
    // diagnosable error as the nested case instead of leaking the raw exit.
    throw new Error(`workspace ${workspace} is not a Git repository root`);
  }
  if (realpathSync(top) !== realpathSync(workspace)) {
    throw new Error(`workspace ${workspace} is not a Git repository root (resolved to ${top})`);
  }
}

export function currentSha(workspace: string): string {
  return run(workspace, ['rev-parse', 'HEAD']).trim();
}

export interface PushBranchOptions {
  /** Remote to push to; a clone URL in production. */
  remoteUrl: string;
  /** GitHub token, sent as an HTTP header rather than embedded in the URL. */
  token?: string;
}

const GITHUB_HOST = 'github.com';

/**
 * The forge credential is server-wide, so the push remote must be GitHub over
 * TLS. `clone_url` is editor-writable, and git would otherwise send the
 * Authorization header to whatever host the URL names.
 */
export function isGithubHttpsRemote(remoteUrl: string): boolean {
  let url: URL;
  try {
    url = new URL(remoteUrl);
  } catch {
    return false;
  }
  return (
    url.protocol === 'https:' &&
    url.hostname.toLowerCase() === GITHUB_HOST &&
    url.username === '' &&
    url.password === '' &&
    url.search === '' &&
    url.hash === ''
  );
}

/**
 * Binds the push to the repository the API call names. `clone_url` is
 * editor-writable, so a URL for another repo would push the branch somewhere
 * the PR does not reference; only the exact owner/name path is accepted, and
 * the returned URL is canonical.
 */
export function canonicalGithubRemote(
  cloneUrl: string,
  owner: string,
  name: string,
): string | null {
  if (!isGithubHttpsRemote(cloneUrl)) return null;
  const path = new URL(cloneUrl).pathname
    .replace(/\/+$/, '')
    .replace(/\.git$/i, '');
  if (path.toLowerCase() !== `/${owner}/${name}`.toLowerCase()) return null;
  return `https://github.com/${owner}/${name}.git`;
}

/**
 * Pushes `branch` to `remoteUrl` as the same branch name.
 *
 * The token travels in `GIT_CONFIG_*` environment variables, not in argv or the
 * remote configuration, so it never appears in `ps` output or a persisted
 * remote. The header is scoped to `https://github.com/`, not global, so it
 * cannot be replayed against another host. `GIT_TERMINAL_PROMPT=0` makes a
 * rejected credential fail immediately instead of waiting for input on a
 * server. The push is async and bounded: a hung remote must not block the
 * Fastify event loop that shares this process.
 */
export async function pushBranch(
  repoDir: string,
  branch: string,
  options: PushBranchOptions,
): Promise<void> {
  assertRepoRoot(repoDir);
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
  if (options.token) {
    if (!isGithubHttpsRemote(options.remoteUrl)) {
      throw new Error(
        'refusing to push with a token to a remote that is not https://github.com/',
      );
    }
    const basic = Buffer.from(`x-access-token:${options.token}`).toString('base64');
    env.GIT_CONFIG_COUNT = '1';
    env.GIT_CONFIG_KEY_0 = 'http.https://github.com/.extraHeader';
    env.GIT_CONFIG_VALUE_0 = `Authorization: Basic ${basic}`;
  }
  try {
    await runAsync('git', ['push', options.remoteUrl, `refs/heads/${branch}:refs/heads/${branch}`], {
      cwd: repoDir,
      encoding: 'utf8',
      env,
      timeout: 120_000,
      killSignal: 'SIGKILL',
    });
  } catch (error) {
    throw new Error(`git push of ${branch} failed${describeGitFailure(error)}`);
  }
}

function runAsync(file: string, args: string[], options: ExecFileOptions): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(file, args, options, (error) => (error ? reject(error) : resolve()));
  });
}

function runAsyncOutput(
  file: string,
  args: string[],
  options: ExecFileOptions,
): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, options, (error, stdout) =>
      error ? reject(error) : resolve(String(stdout)),
    );
  });
}

function describeGitFailure(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'stderr' in error) {
    const stderr = (error as { stderr?: unknown }).stderr;
    const text = Buffer.isBuffer(stderr) ? stderr.toString('utf8') : String(stderr ?? '');
    const detail = text.replace(/\s+/g, ' ').trim().slice(0, 500);
    if (detail !== '') return `: ${detail}`;
  }
  return '';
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
 * Merges `branch` into `base` in the repo, fast-forwarding when possible and
 * creating a merge commit when the base has moved ahead. Only a real content
 * conflict aborts the merge, so the tree is never left half-merged; any other
 * git failure is rethrown, because reporting it as a conflict would blame the
 * branch for an environment problem.
 */
export function mergeBranch(repoDir: string, base: string, branch: string): MergeResult {
  run(repoDir, ['checkout', base]);
  try {
    // A merge commit needs a committer, and a server has no global git config.
    run(repoDir, [...IDENTITY, 'merge', '--no-edit', branch]);
    return { merged: true, conflict: false };
  } catch (error) {
    // A conflicted merge leaves MERGE_HEAD behind; a failure before the merge
    // starts (missing base, broken repo) does not.
    if (!existsSync(join(repoDir, '.git', 'MERGE_HEAD'))) throw error;
    try {
      run(repoDir, ['merge', '--abort']);
    } catch {
      // The abort is best-effort; the tree is reported as conflicted either way.
    }
    return { merged: false, conflict: true };
  }
}
