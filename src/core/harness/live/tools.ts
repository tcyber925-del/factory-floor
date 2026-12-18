import { execFile, execFileSync } from 'node:child_process';
import {
  closeSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  readSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { redact } from '../../live/http';
import { binaryOnPath } from '../../live/probe';
import { branchNameFor, primaryRepository, repoPathFor } from '../../workspaces';
import { readFactoryConfig } from '../factory-config';
import type { HarnessContext, PullRequestInput } from '../types';

/** Spec §10.3: the tool loop is capped at 40 steps and 15 minutes per run. */
export const MAX_TOOL_STEPS = 40;
export const MAX_TOOL_DURATION_MS = 15 * 60_000;

/** Spec §10.3: one `run_command` may run for at most 10 minutes. */
export const COMMAND_TIMEOUT_MS = 10 * 60_000;

/** The only inherited environment keys; everything else is dropped (design D4). */
export const CHILD_ENV_ALLOWLIST = ['PATH', 'HOME', 'TMPDIR', 'LANG', 'CI'] as const;

/** The only backend that starts from an empty mount namespace and hides host reads. */
export const SANDBOX_BACKENDS = ['bwrap'] as const;

export type SandboxBackend = (typeof SANDBOX_BACKENDS)[number];

/**
 * `auto` is the production mode: bwrap must be installed or `run_command` fails
 * closed. `none` is a test-only seam that runs bash directly; production code
 * never selects it, and the seam is ignored outside a test process.
 */
export type SandboxMode = 'auto' | 'none';

export const NO_SANDBOX_REASON =
  'run_command is unavailable: the bwrap sandbox backend is not installed. Install bubblewrap to enable commands.';

const IGNORED_DIRS = new Set(['.git', 'node_modules', 'dist', 'coverage', 'test-results']);
const MAX_READ_CHARS = 200_000;
const MAX_SEARCH_FILE_BYTES = 1_000_000;
const MAX_COMMAND_OUTPUT = 10 * 1024 * 1024;
const DEFAULT_LIST_LIMIT = 500;
const DEFAULT_SEARCH_LIMIT = 100;

export const LIVE_TOOL_NAMES = [
  'list_files',
  'read_file',
  'write_file',
  'apply_patch',
  'search_files',
  'run_command',
  'git_status',
  'git_diff',
  'git_log',
  'create_branch',
  'commit',
  'open_pull_request',
  'read_skill',
  'post_message',
] as const;

export type LiveToolName = (typeof LIVE_TOOL_NAMES)[number];

export interface ToolDefinition {
  name: LiveToolName;
  description: string;
  /** Provider-neutral JSON Schema; the protocol adapter maps it per provider. */
  parameters: Record<string, unknown>;
}

export interface ToolResult {
  ok: boolean;
  output: string;
}

export interface CommandRecord {
  command: string;
  ok: boolean;
  output: string;
}

export interface LiveToolState {
  branch: string;
  baseBranch: string;
  commitSha: string | null;
  pullRequest: PullRequestInput | null;
  commands: CommandRecord[];
  messages: string[];
}

export interface LiveToolOptions {
  /**
   * Test seam only. Production always uses `COMMAND_TIMEOUT_MS`; a tool input
   * must never be able to raise the 10-minute cap.
   */
  commandTimeoutMs?: number;
  /**
   * Additional values to redact from tool output (design D5). The harness passes
   * the config-resident secrets here; they are never added to the child env.
   */
  redactionValues?: string[];
  /**
   * Test seam. The production default is `auto`, which probes for bwrap and
   * fails closed when it is not installed. `none` runs bash directly and is
   * only honoured when `NODE_ENV=test` or `VITEST` is set.
   */
  sandbox?: SandboxMode;
}

export interface LiveToolSession {
  definitions: ToolDefinition[];
  state: LiveToolState;
  execute(name: string, input: unknown): Promise<ToolResult>;
}

class ToolRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ToolRefusal';
  }
}

function stringSchema(description: string): Record<string, unknown> {
  return { type: 'string', description };
}

const DEFINITIONS: ToolDefinition[] = [
  {
    name: 'list_files',
    description: 'List files in the workspace, optionally under a subdirectory.',
    parameters: {
      type: 'object',
      properties: {
        path: stringSchema('Directory or file relative to the workspace root. Defaults to the root.'),
        max: { type: 'number', description: 'Maximum number of paths to return (default 500).' },
      },
    },
  },
  {
    name: 'read_file',
    description: 'Read a text file inside the workspace.',
    parameters: {
      type: 'object',
      properties: { path: stringSchema('File path relative to the workspace root.') },
      required: ['path'],
    },
  },
  {
    name: 'write_file',
    description: 'Create or overwrite a text file inside the workspace.',
    parameters: {
      type: 'object',
      properties: {
        path: stringSchema('File path relative to the workspace root.'),
        content: stringSchema('Full file content to write.'),
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'apply_patch',
    description: 'Apply a unified diff to the workspace.',
    parameters: {
      type: 'object',
      properties: { patch: stringSchema('A unified diff, as produced by `git diff`.') },
      required: ['patch'],
    },
  },
  {
    name: 'search_files',
    description: 'Search file contents inside the workspace with a regular expression.',
    parameters: {
      type: 'object',
      properties: {
        pattern: stringSchema('JavaScript regular expression.'),
        path: stringSchema('Directory or file to search. Defaults to the workspace root.'),
        max_results: { type: 'number', description: 'Maximum matches (default 100).' },
      },
      required: ['pattern'],
    },
  },
  {
    name: 'run_command',
    description:
      'Run a shell command sandboxed to the workspace. Disabled when ALLOW_AGENT_COMMANDS is false. Fails closed when bwrap is not installed. Times out after 10 minutes.',
    parameters: {
      type: 'object',
      properties: { command: stringSchema('Command to run with bash -c.') },
      required: ['command'],
    },
  },
  {
    name: 'git_status',
    description: 'Show `git status --porcelain` for the workspace.',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'git_diff',
    description: 'Show a git diff and its stat, optionally against a base revision.',
    parameters: {
      type: 'object',
      properties: {
        base: stringSchema('Optional base revision; compares `base...HEAD`.'),
      },
    },
  },
  {
    name: 'git_log',
    description: 'Show recent commits in the workspace.',
    parameters: {
      type: 'object',
      properties: { limit: { type: 'number', description: 'Number of commits (default 10, max 50).' } },
    },
  },
  {
    name: 'create_branch',
    description: 'Create and check out a new branch in the workspace.',
    parameters: {
      type: 'object',
      properties: { name: stringSchema('Branch name, e.g. factory/abcdef12-fix.') },
      required: ['name'],
    },
  },
  {
    name: 'commit',
    description: 'Stage every change in the workspace and create a commit.',
    parameters: {
      type: 'object',
      properties: { message: stringSchema('Commit message.') },
      required: ['message'],
    },
  },
  {
    name: 'open_pull_request',
    description: 'Record the pull request to open for the committed branch.',
    parameters: {
      type: 'object',
      properties: {
        title: stringSchema('Pull request title.'),
        body: stringSchema('Pull request body, in Markdown.'),
      },
      required: ['title', 'body'],
    },
  },
  {
    name: 'read_skill',
    description: 'Read one of the skills available to this agent.',
    parameters: {
      type: 'object',
      properties: { name: stringSchema('Skill name.') },
      required: ['name'],
    },
  },
  {
    name: 'post_message',
    description: 'Post a progress message to the run event log.',
    parameters: {
      type: 'object',
      properties: { message: stringSchema('Message to post.') },
      required: ['message'],
    },
  },
];

/**
 * Resolves `candidate` inside `workspace`, refusing traversal (`..`), absolute
 * paths elsewhere, and symlinks that leave the workspace. Every existing
 * component is checked with `lstat`/`readlink`: a symlink must resolve to an
 * existing path inside the workspace, so a dangling link cannot be used to
 * create a file outside it. The lexical path is returned for callers that
 * expect workspace-relative paths; `write_file` additionally uses
 * `O_NOFOLLOW` on the final component.
 */
export function resolveInsideWorkspace(workspace: string, candidate: string): string {
  if (typeof candidate !== 'string' || candidate.trim() === '') {
    throw new ToolRefusal('A path is required.');
  }
  const root = resolve(workspace);
  const full = isAbsolute(candidate) ? resolve(candidate) : resolve(root, candidate);
  if (full !== root && !full.startsWith(root + sep)) {
    throw new ToolRefusal(`Refusing path outside the workspace: ${candidate}`);
  }
  if (hasGitComponent(relative(root, full))) {
    throw new ToolRefusal('Refusing to access .git internals.');
  }

  let realRoot: string;
  try {
    realRoot = realpathSync(root);
  } catch {
    // The workspace itself may not exist yet; the lexical check still holds.
    return full;
  }
  validatePathComponents(realRoot, root, full, candidate);
  return full;
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as NodeJS.ErrnoException).code === 'ENOENT'
  );
}

function assertNoGit(realRoot: string, target: string): void {
  if (hasGitComponent(relative(realRoot, target))) {
    throw new ToolRefusal('Refusing to access .git internals.');
  }
}

function assertInside(realRoot: string, target: string, candidate: string): void {
  if (target !== realRoot && !target.startsWith(realRoot + sep)) {
    throw new ToolRefusal(`Refusing path outside the workspace: ${candidate}`);
  }
  assertNoGit(realRoot, target);
}

function validatePathComponents(
  realRoot: string,
  root: string,
  full: string,
  candidate: string,
): void {
  const rel = relative(root, full);
  if (rel === '') return;
  resolveComponents(realRoot, rel, realRoot, candidate);
}

/**
 * Resolves `path` one component at a time, following symlinks and applying
 * `..` to the already-resolved path. `realpathSync` normalises `..` before
 * following a symlink, so a target such as `inside/../outside` can be reported
 * as inside even when the kernel resolves it outside. This walk matches the
 * kernel's order and refuses a resolved target that leaves the workspace. A
 * symlink target that does not exist is refused as dangling even when its
 * lexical target looks inside.
 */
function resolveComponents(
  start: string,
  path: string,
  realRoot: string,
  candidate: string,
  fromSymlink = false,
  depth = 0,
): string {
  const components = path.split(sep);
  let current = isAbsolute(path) ? sep : start;
  for (let index = 0; index < components.length; index += 1) {
    const component = components[index] ?? '';
    if (component === '' || component === '.') continue;
    if (component === '..') {
      current = dirname(current);
      continue;
    }
    const next = join(current, component);
    let info;
    try {
      info = lstatSync(next);
    } catch (error) {
      if (isNotFound(error)) {
        if (fromSymlink) {
          throw new ToolRefusal(`Refusing to follow a dangling symlink: ${candidate}`);
        }
        const rest = components.slice(index).filter((part) => part !== '' && part !== '.');
        const result = join(current, ...rest);
        assertInside(realRoot, result, candidate);
        return result;
      }
      throw new ToolRefusal(`Refusing to access ${candidate}: ${errorText(error)}`);
    }
    if (info.isSymbolicLink()) {
      if (depth >= 40) {
        throw new ToolRefusal(`Refusing to follow too many symlinks: ${candidate}`);
      }
      const target = readlinkSync(next);
      current = resolveComponents(dirname(next), target, realRoot, candidate, true, depth + 1);
      continue;
    }
    current = next;
    assertNoGit(realRoot, current);
  }
  assertInside(realRoot, current, candidate);
  return current;
}

function hasGitComponent(path: string): boolean {
  return path.split(sep).includes('.git');
}

/** Builds the scrubbed child environment: the allowlist plus `ctx.secrets`. */
export function buildChildEnv(
  source: NodeJS.ProcessEnv,
  secrets: Record<string, string>,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of CHILD_ENV_ALLOWLIST) {
    const value = source[key];
    if (value !== undefined) env[key] = value;
  }
  for (const [key, value] of Object.entries(secrets)) {
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) env[key] = value;
  }
  return env;
}

function requireString(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== 'string' || value === '') {
    throw new ToolRefusal(`${key} must be a non-empty string.`);
  }
  return value;
}

function requireStringAllowEmpty(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== 'string') {
    throw new ToolRefusal(`${key} must be a string.`);
  }
  return value;
}

function readBounded(path: string): string {
  const fd = openSync(path, 'r');
  try {
    const buffer = Buffer.alloc(MAX_READ_CHARS + 1);
    const bytes = readSync(fd, buffer, 0, MAX_READ_CHARS + 1, 0);
    const content = buffer.subarray(0, Math.min(bytes, MAX_READ_CHARS)).toString('utf8');
    return bytes > MAX_READ_CHARS ? `${content}\n[truncated]` : content;
  } finally {
    closeSync(fd);
  }
}

function optionalString(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value === '') {
    throw new ToolRefusal(`${key} must be a non-empty string when provided.`);
  }
  return value;
}

function optionalNumber(args: Record<string, unknown>, key: string): number | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new ToolRefusal(`${key} must be a number when provided.`);
  }
  return value;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

const SAFE_GIT_ARGS = [
  '-c',
  'core.hooksPath=/dev/null',
  '-c',
  'core.fsmonitor=false',
  '-c',
  'core.pager=cat',
  '-c',
  'core.worktreeConfig=false',
] as const;

function safeGitEnv(): NodeJS.ProcessEnv {
  return {
    ...buildChildEnv(process.env, {}),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
  };
}

function git(workspace: string, args: string[], input?: string): string {
  return execFileSync('git', [...SAFE_GIT_ARGS, ...args], {
    cwd: workspace,
    encoding: 'utf8',
    stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    input,
    env: safeGitEnv(),
  });
}

function gitOutcome(workspace: string, args: string[]): ToolResult {
  try {
    return { ok: true, output: git(workspace, args) || '(no output)' };
  } catch (error) {
    return { ok: false, output: errorText(error) };
  }
}

function errorText(error: unknown): string {
  const record = error as { stdout?: string; stderr?: string; message?: string };
  return (
    `${record.stdout ?? ''}${record.stderr ?? ''}${record.message ?? ''}`.trim() || 'command failed'
  );
}

function currentBranch(workspace: string): string {
  try {
    const branch = git(workspace, ['rev-parse', '--abbrev-ref', 'HEAD']).trim();
    return branch === 'HEAD' ? '' : branch;
  } catch {
    return '';
  }
}

function commitWorkspace(workspace: string, message: string): string {
  const top = git(workspace, ['rev-parse', '--show-toplevel']).trim();
  if (resolve(top) !== resolve(workspace)) {
    throw new ToolRefusal('Workspace is not a Git repository root.');
  }
  git(workspace, ['add', '-A']);
  git(workspace, [
    '-c',
    'user.name=Warp Factory',
    '-c',
    'user.email=factory@localhost',
    'commit',
    '-m',
    message,
  ]);
  return git(workspace, ['rev-parse', 'HEAD']).trim();
}

function walkFiles(root: string, start: string, max: number): string[] {
  const files: string[] = [];
  const walk = (dir: string) => {
    if (files.length >= max) return;
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const entry of entries.sort()) {
      if (files.length >= max) return;
      if (IGNORED_DIRS.has(entry)) continue;
      const full = join(dir, entry);
      let isDir = false;
      try {
        const info = lstatSync(full);
        // A symlink can point outside the workspace; do not follow it.
        if (info.isSymbolicLink()) continue;
        isDir = info.isDirectory();
      } catch {
        continue;
      }
      if (isDir) walk(full);
      else files.push(relative(root, full).split(sep).join('/'));
    }
  };
  walk(start);
  return files;
}

function patchPaths(patch: string): string[] {
  const paths: string[] = [];
  for (const line of patch.split('\n')) {
    if (line.startsWith('diff --git ')) {
      const match = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
      if (match) {
        const left = match[1];
        const right = match[2];
        if (left) paths.push(left);
        if (right) paths.push(right);
      }
      continue;
    }
    if (!line.startsWith('+++ ') && !line.startsWith('--- ')) continue;
    const raw = (line.slice(4).split('\t')[0] ?? '').replace(/^[ab]\//, '');
    if (raw === '' || raw === '/dev/null') continue;
    paths.push(raw);
  }
  return paths;
}

function patchTouchesSymlink(patch: string): boolean {
  return patch.split('\n').some((line) => {
    if (/^(?:new file mode|new mode|old mode|deleted file mode)\s+120000[ \t]*\r?$/.test(line)) {
      return true;
    }
    return /^index [0-9a-f]+\.\.[0-9a-f]+ 120000[ \t]*\r?$/.test(line);
  });
}

function formatDuration(ms: number): string {
  return ms >= 60_000 ? `${Math.round(ms / 60_000)} minutes` : `${ms}ms`;
}

export interface SandboxCommand {
  file: string;
  args: string[];
}

const READ_ONLY_SYSTEM_PATHS = ['/usr', '/bin', '/sbin', '/lib', '/lib64', '/etc', '/opt'] as const;

/** Probes PATH for bwrap, the only backend that hides host reads. */
export function findSandboxBackend(
  pathValue: string | undefined = process.env.PATH,
): SandboxBackend | null {
  for (const backend of SANDBOX_BACKENDS) {
    if (binaryOnPath(backend, pathValue)) return backend;
  }
  return null;
}

/** The `none` seam is only valid inside a test process. */
function resolveSandboxMode(mode: SandboxMode | undefined): SandboxMode {
  if (mode !== 'none') return 'auto';
  return process.env.NODE_ENV === 'test' || Boolean(process.env.VITEST) ? 'none' : 'auto';
}

function readOnlySystemPaths(): string[] {
  return READ_ONLY_SYSTEM_PATHS.filter((path) => existsSync(path));
}

interface WorktreeGitDirs {
  gitDir: string;
  commonDir: string;
}

/** Reads a linked worktree's `.git` file; a normal checkout returns null. */
function worktreeGitDirs(workspace: string): WorktreeGitDirs | null {
  const dotGit = join(workspace, '.git');
  let info;
  try {
    info = lstatSync(dotGit);
  } catch {
    return null;
  }
  if (!info.isFile()) return null;
  let content: string;
  try {
    content = readFileSync(dotGit, 'utf8');
  } catch {
    return null;
  }
  const match = /^\s*gitdir:\s*(.+?)\s*$/m.exec(content);
  const raw = (match?.[1] ?? '').trim().replace(/^"|"$/g, '');
  if (raw === '') return null;
  const gitDir = isAbsolute(raw) ? resolve(raw) : resolve(workspace, raw);
  const marker = `${sep}.git${sep}worktrees${sep}`;
  const markerIndex = gitDir.indexOf(marker);
  if (markerIndex <= 0) return null;
  const commonDir = gitDir.slice(0, markerIndex + `${sep}.git`.length);
  const worktreeId = gitDir.slice(markerIndex + marker.length);
  if (worktreeId === '' || worktreeId === '.' || worktreeId === '..' || worktreeId.includes(sep)) {
    return null;
  }
  try {
    const rel = readFileSync(join(gitDir, 'commondir'), 'utf8').trim();
    // `commondir` is workspace-writable metadata; it may only agree with the
    // path-derived common dir. A rewritten value must not redirect the bind.
    if (rel !== '' && resolve(gitDir, rel) !== commonDir) return null;
  } catch {
    // The path derivation is authoritative when commondir is absent.
  }
  return { gitDir, commonDir };
}

function realDirectory(path: string): string | null {
  try {
    return statSync(path).isDirectory() ? realpathSync(path) : null;
  } catch {
    return null;
  }
}

/**
 * A linked worktree's `.git` is a file pointing at
 * `<repo>/.git/worktrees/<id>`, outside the workspace. Bind the common dir
 * read-only (objects, refs, config) and the worktree gitdir writable (index).
 * Reads, status, diff, log, and index writes work; commands that write refs,
 * such as `git commit`, must use the commit tool instead of `run_command`.
 * The whole repository root is never bound.
 */
function gitSandboxArgs(workspace: string, repoDir?: string): string[] {
  const dirs = worktreeGitDirs(workspace);
  if (!dirs) return [];
  const root = resolve(workspace);
  const inside = (path: string) => path === root || path.startsWith(root + sep);
  const commonSource = realDirectory(dirs.commonDir);
  const gitSource = realDirectory(dirs.gitDir);
  if (!commonSource || !gitSource) return [];
  if (basename(dirs.gitDir) !== basename(root)) return [];
  if (basename(commonSource) !== '.git') return [];
  const worktreesRoot = join(commonSource, 'worktrees');
  const worktreeRel = relative(worktreesRoot, gitSource);
  if (
    worktreeRel === '' ||
    worktreeRel === '..' ||
    worktreeRel.startsWith(`..${sep}`) ||
    isAbsolute(worktreeRel) ||
    worktreeRel.includes(sep)
  ) {
    return [];
  }
  if (repoDir) {
    const expectedCommon = realDirectory(join(resolve(repoDir), '.git'));
    if (!expectedCommon || expectedCommon !== commonSource) return [];
  }
  const args: string[] = [];
  if (commonSource !== gitSource && !inside(dirs.commonDir)) {
    args.push('--ro-bind', commonSource, dirs.commonDir);
    // The common dir holds remote credentials in config and history in logs.
    // Keep the object/ref data git needs, but hide config, reflogs, hooks,
    // submodule configs, and other worktrees from the sandbox.
    if (existsSync(join(commonSource, 'config'))) {
      args.push('--ro-bind', '/dev/null', join(dirs.commonDir, 'config'));
    }
    for (const hidden of ['logs', 'hooks', 'modules']) {
      if (existsSync(join(commonSource, hidden))) {
        args.push('--tmpfs', join(dirs.commonDir, hidden));
      }
    }
    if (existsSync(join(commonSource, 'worktrees'))) {
      args.push('--tmpfs', join(dirs.commonDir, 'worktrees'));
    }
  }
  if (!inside(dirs.gitDir)) {
    if (existsSync(join(commonSource, 'worktrees'))) {
      args.push('--dir', dirs.gitDir);
    }
    args.push('--bind', gitSource, dirs.gitDir);
  }
  return args;
}

/** The data dir implied by `<dataDir>/workspaces/<runId>`, when it matches. */
function inferDataDir(workspace: string): string | null {
  const parent = dirname(workspace);
  return basename(parent) === 'workspaces' ? dirname(parent) : null;
}

/** The primary repository path from trusted context, when it can be derived. */
function trustedRepoDir(ctx: HarnessContext): string | undefined {
  const primary = primaryRepository(ctx.repositories);
  if (!primary) return undefined;
  if (primary.localPath) return primary.localPath;
  const dataDir = inferDataDir(ctx.workspace);
  return dataDir ? repoPathFor(primary, dataDir) : undefined;
}

/**
 * Host Git tools read `.git` directly, so a sandboxed command must not be able
 * to redirect them to an arbitrary gitdir. Accept a normal checkout or a
 * structurally valid worktree, and require it to belong to the expected repo.
 */
function assertTrustedWorkspaceGit(workspace: string, repoDir?: string): void {
  const dotGit = join(workspace, '.git');
  let info;
  try {
    info = lstatSync(dotGit);
  } catch {
    throw new ToolRefusal('Refusing to use a workspace without a .git entry.');
  }
  if (info.isDirectory()) {
    if (repoDir) {
      const expected = realDirectory(join(resolve(repoDir), '.git'));
      const actual = realDirectory(dotGit);
      if (!expected || actual !== expected) {
        throw new ToolRefusal('Refusing to use an untrusted .git directory.');
      }
    }
    return;
  }
  if (!info.isFile()) {
    throw new ToolRefusal('Refusing to use an untrusted .git entry.');
  }
  const dirs = worktreeGitDirs(workspace);
  if (!dirs) throw new ToolRefusal('Refusing to use an untrusted .git entry.');
  const commonSource = realDirectory(dirs.commonDir);
  const gitSource = realDirectory(dirs.gitDir);
  if (!commonSource || !gitSource || basename(commonSource) !== '.git') {
    throw new ToolRefusal('Refusing to use an untrusted .git entry.');
  }
  const worktreeRel = relative(join(commonSource, 'worktrees'), gitSource);
  if (
    worktreeRel === '' ||
    worktreeRel === '..' ||
    worktreeRel.startsWith(`..${sep}`) ||
    isAbsolute(worktreeRel) ||
    worktreeRel.includes(sep)
  ) {
    throw new ToolRefusal('Refusing to use an untrusted .git entry.');
  }
  if (basename(dirs.gitDir) !== basename(resolve(workspace))) {
    throw new ToolRefusal(
      'Refusing to use a worktree gitdir that does not match the workspace.',
    );
  }
  if (repoDir) {
    const expectedCommon = realDirectory(join(resolve(repoDir), '.git'));
    if (!expectedCommon || expectedCommon !== commonSource) {
      throw new ToolRefusal('Refusing to use an untrusted .git entry.');
    }
  }
}

/** A private HOME is fine only when it is not already inside the writable workspace. */
function privateHome(home: string | undefined, workspace: string): string | null {
  if (!home || !isAbsolute(home) || home === '/' || home === '/tmp') return null;
  const rel = relative(workspace, home);
  if (rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))) return null;
  return home;
}

/**
 * Builds the bwrap invocation for one command. bwrap starts from an empty mount
 * namespace: the workspace and a linked worktree's gitdir are the writable host
 * paths; system paths (including `/opt`) are read-only, and `/tmp` plus a private
 * HOME are ephemeral tmpfs mounts. A linked worktree's git common dir is
 * read-only, while its worktree gitdir is writable for the index. The nvm
 * directory under the private HOME is read-only so nvm-installed toolchains
 * resolve. Host paths such as the server's `.env`, database, and sibling
 * checkouts are not mounted at all, so they cannot be read.
 */
export function buildSandboxCommand(
  workspace: string,
  command: string,
  home?: string,
  repoDir?: string,
): SandboxCommand {
  const args = ['--die-with-parent', '--unshare-all', '--new-session'];
  for (const path of readOnlySystemPaths()) args.push('--ro-bind-try', path, path);
  args.push('--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp');
  const homePath = privateHome(home, workspace);
  if (homePath) {
    args.push('--tmpfs', homePath);
    const nvmDir = join(homePath, '.nvm');
    const nvmSource = realDirectory(nvmDir);
    if (nvmSource) args.push('--ro-bind', nvmSource, nvmDir);
  }
  args.push(...gitSandboxArgs(workspace, repoDir));
  args.push('--bind', workspace, workspace, '--chdir', workspace, 'bash', '-c', command);
  return { file: 'bwrap', args };
}

function runShell(
  ctx: HarnessContext,
  command: string,
  timeoutMs: number,
  sandbox: SandboxMode,
): Promise<ToolResult> {
  const env = buildChildEnv(process.env, ctx.secrets);
  let file = 'bash';
  let args = ['-c', command];

  if (sandbox === 'auto') {
    if (!findSandboxBackend()) return Promise.resolve({ ok: false, output: NO_SANDBOX_REASON });
    const built = buildSandboxCommand(ctx.workspace, command, env.HOME, trustedRepoDir(ctx));
    file = built.file;
    args = built.args;
  }

  return new Promise((resolvePromise) => {
    let aborted = false;
    const child = execFile(
      file,
      args,
      {
        cwd: ctx.workspace,
        env,
        encoding: 'utf8',
        timeout: timeoutMs,
        killSignal: 'SIGKILL',
        maxBuffer: MAX_COMMAND_OUTPUT,
      },
      (error, stdout, stderr) => {
        ctx.signal.removeEventListener('abort', onAbort);
        const output = `${stdout ?? ''}${stderr ?? ''}`;
        if (!error) {
          resolvePromise({ ok: true, output: output || '(no output)' });
          return;
        }
        if (aborted) {
          resolvePromise({ ok: false, output: `${output}\nCommand aborted.` });
          return;
        }
        if ((error as { killed?: boolean }).killed) {
          resolvePromise({
            ok: false,
            output: `${output}\nCommand timed out after ${formatDuration(timeoutMs)}.`,
          });
          return;
        }
        resolvePromise({ ok: false, output: output || errorText(error) });
      },
    );
    const onAbort = () => {
      aborted = true;
      child.kill('SIGKILL');
    };
    if (ctx.signal.aborted) onAbort();
    else ctx.signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * The shared tool set for live harnesses (spec §10.3). Every tool is confined to
 * `ctx.workspace`; mutating tools and `run_command` are disabled when
 * `ALLOW_AGENT_COMMANDS` is false.
 */
export function createLiveToolSession(
  ctx: HarnessContext,
  options: LiveToolOptions = {},
): LiveToolSession {
  const commandTimeoutMs = options.commandTimeoutMs ?? COMMAND_TIMEOUT_MS;
  const sandboxMode = resolveSandboxMode(options.sandbox);
  const primary = primaryRepository(ctx.repositories);
  const repoDir = trustedRepoDir(ctx);
  const baseBranch = ctx.run.baseBranch ?? primary?.defaultBranch ?? 'main';
  const slug = ctx.workItem.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40);
  const initialBranch =
    currentBranch(ctx.workspace) || branchNameFor(ctx.workItem.uid, slug || 'work');
  const secrets = [...Object.values(ctx.secrets), ...(options.redactionValues ?? [])].filter(
    (value) => value !== '',
  );

  const state: LiveToolState = {
    branch: initialBranch,
    baseBranch,
    commitSha: null,
    pullRequest: null,
    commands: [],
    messages: [],
  };

  const requireWritable = () => {
    if (ctx.run.stage === 'TRIAGE') {
      throw new ToolRefusal(
        'Mutating tools are disabled for TRIAGE runs, which share the primary repository checkout.',
      );
    }
    if (ctx.run.stage === 'SPEC' && !readFactoryConfig(ctx.workspace).specPullRequest) {
      throw new ToolRefusal(
        'Mutating tools are disabled for artifact-only SPEC runs; set specPullRequest to true to commit and open a PR.',
      );
    }
    if (!ctx.allowCommands) {
      throw new ToolRefusal(
        'ALLOW_AGENT_COMMANDS is false; the live harness is read-only and cannot modify the workspace.',
      );
    }
  };

  async function execute(name: string, input: unknown): Promise<ToolResult> {
    const args =
      typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {};
    try {
      switch (name) {
        case 'list_files': {
          const target = optionalString(args, 'path');
          const full = target
            ? resolveInsideWorkspace(ctx.workspace, target)
            : resolve(ctx.workspace);
          const max = clamp(optionalNumber(args, 'max') ?? DEFAULT_LIST_LIMIT, 1, 2000);
          const stat = existsSync(full) ? statSync(full) : null;
          const files = stat?.isDirectory()
            ? walkFiles(ctx.workspace, full, max)
            : stat?.isFile()
              ? [relative(ctx.workspace, full).split(sep).join('/')]
              : [];
          return { ok: true, output: files.length > 0 ? files.join('\n') : '(no files)' };
        }

        case 'read_file': {
          const full = resolveInsideWorkspace(ctx.workspace, requireString(args, 'path'));
          return { ok: true, output: readBounded(full) };
        }

        case 'write_file': {
          requireWritable();
          const candidate = requireString(args, 'path');
          const full = resolveInsideWorkspace(ctx.workspace, candidate);
          const content = requireStringAllowEmpty(args, 'content');
          const parent = dirname(full);
          mkdirSync(parent, { recursive: true });
          const realRoot = realpathSync(ctx.workspace);
          resolveComponents(realRoot, relative(ctx.workspace, parent), realRoot, candidate);
          let fd: number;
          try {
            fd = openSync(
              full,
              constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW,
              0o666,
            );
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ELOOP') {
              throw new ToolRefusal(`Refusing to write through a symlink: ${candidate}`);
            }
            throw error;
          }
          try {
            writeFileSync(fd, content);
          } finally {
            closeSync(fd);
          }
          return { ok: true, output: `Wrote ${Buffer.byteLength(content, 'utf8')} bytes.` };
        }

        case 'apply_patch': {
          requireWritable();
          assertTrustedWorkspaceGit(ctx.workspace, repoDir);
          const patch = requireString(args, 'patch');
          if (patchTouchesSymlink(patch)) {
            throw new ToolRefusal('Refusing a patch that creates or changes a symlink.');
          }
          for (const path of patchPaths(patch)) resolveInsideWorkspace(ctx.workspace, path);
          try {
            git(ctx.workspace, ['apply', '--whitespace=nowarn', '-'], patch);
            return { ok: true, output: 'Patch applied.' };
          } catch (error) {
            return { ok: false, output: errorText(error) };
          }
        }

        case 'search_files': {
          const pattern = requireString(args, 'pattern');
          let regex: RegExp;
          try {
            regex = new RegExp(pattern, 'i');
          } catch {
            throw new ToolRefusal(`Invalid regular expression: ${pattern}`);
          }
          const target = optionalString(args, 'path');
          const start = target
            ? resolveInsideWorkspace(ctx.workspace, target)
            : resolve(ctx.workspace);
          const max = clamp(optionalNumber(args, 'max_results') ?? DEFAULT_SEARCH_LIMIT, 1, 500);
          const matches: string[] = [];
          let isFile = false;
          try {
            isFile = statSync(start).isFile();
          } catch {
            isFile = false;
          }
          const files = isFile
            ? [relative(ctx.workspace, start).split(sep).join('/')]
            : walkFiles(ctx.workspace, start, 5000);
          for (const file of files) {
            if (matches.length >= max) break;
            const full = join(ctx.workspace, file);
            try {
              if (statSync(full).size > MAX_SEARCH_FILE_BYTES) continue;
            } catch {
              continue;
            }
            let content: string;
            try {
              content = readFileSync(full, 'utf8');
            } catch {
              continue;
            }
            const lines = content.split('\n');
            for (let index = 0; index < lines.length && matches.length < max; index += 1) {
              const line = lines[index] ?? '';
              if (regex.test(line)) matches.push(`${file}:${index + 1}: ${line.trim()}`);
            }
          }
          return { ok: true, output: matches.length > 0 ? matches.join('\n') : '(no matches)' };
        }

        case 'run_command': {
          requireWritable();
          const command = requireString(args, 'command');
          const result = await runShell(ctx, command, commandTimeoutMs, sandboxMode);
          const output = redact(result.output, secrets);
          state.commands.push({ command, ok: result.ok, output });
          return { ok: result.ok, output };
        }

        case 'git_status':
          assertTrustedWorkspaceGit(ctx.workspace, repoDir);
          return gitOutcome(ctx.workspace, ['status', '--porcelain=v1']);

        case 'git_diff': {
          assertTrustedWorkspaceGit(ctx.workspace, repoDir);
          const base = optionalString(args, 'base');
          if (base !== undefined && (!/^[A-Za-z0-9._/-]+$/.test(base) || base.startsWith('-'))) {
            throw new ToolRefusal(`Invalid base revision: ${base}`);
          }
          const range = base ? `${base}...HEAD` : null;
          const stat = gitOutcome(ctx.workspace, range ? ['diff', '--stat', range] : ['diff', '--stat']);
          const patch = gitOutcome(ctx.workspace, range ? ['diff', range] : ['diff']);
          return { ok: stat.ok && patch.ok, output: `${stat.output}\n\n${patch.output}` };
        }

        case 'git_log': {
          assertTrustedWorkspaceGit(ctx.workspace, repoDir);
          const limit = clamp(optionalNumber(args, 'limit') ?? 10, 1, 50);
          return gitOutcome(ctx.workspace, ['log', '--oneline', `-n${limit}`]);
        }

        case 'create_branch': {
          requireWritable();
          assertTrustedWorkspaceGit(ctx.workspace, repoDir);
          const name = requireString(args, 'name');
          if (name.startsWith('-') || name === baseBranch || name === 'main' || name === 'master') {
            throw new ToolRefusal(`Refusing to create branch ${JSON.stringify(name)}.`);
          }
          try {
            git(ctx.workspace, ['check-ref-format', '--branch', name]);
          } catch {
            throw new ToolRefusal(`Invalid branch name: ${name}`);
          }
          const result = gitOutcome(ctx.workspace, ['checkout', '-b', name]);
          if (result.ok) state.branch = name;
          return result;
        }

        case 'commit': {
          requireWritable();
          assertTrustedWorkspaceGit(ctx.workspace, repoDir);
          const branch = currentBranch(ctx.workspace);
          if (branch === '' || branch === 'main' || branch === 'master' || branch !== state.branch) {
            throw new ToolRefusal(`Refusing to commit on branch ${branch || '(detached HEAD)'}.`);
          }
          const message = requireString(args, 'message');
          try {
            state.commitSha = commitWorkspace(ctx.workspace, message);
            state.branch = currentBranch(ctx.workspace) || state.branch;
            return { ok: true, output: `Committed ${state.commitSha}` };
          } catch (error) {
            return { ok: false, output: errorText(error) };
          }
        }

        case 'open_pull_request': {
          requireWritable();
          state.pullRequest = {
            title: requireString(args, 'title'),
            body: requireString(args, 'body'),
            branch: state.branch,
            baseBranch,
          };
          return { ok: true, output: `Pull request recorded for ${state.branch}.` };
        }

        case 'read_skill': {
          const name = requireString(args, 'name');
          const skill =
            ctx.skills.find((entry) => entry.name === name) ??
            ctx.skills.find((entry) => entry.name.toLowerCase() === name.toLowerCase());
          if (!skill) {
            const available = ctx.skills.map((entry) => entry.name).join(', ') || '(none)';
            return { ok: false, output: `No skill named ${name}. Available: ${available}` };
          }
          return { ok: true, output: skill.content.slice(0, MAX_READ_CHARS) };
        }

        case 'post_message': {
          const message = redact(requireString(args, 'message'), secrets);
          state.messages.push(message);
          await ctx.emit({ type: 'message', title: message.slice(0, 200) });
          return { ok: true, output: 'Message posted.' };
        }

        default:
          return { ok: false, output: `Unknown tool: ${name}` };
      }
    } catch (error) {
      if (error instanceof ToolRefusal) return { ok: false, output: error.message };
      const message = error instanceof Error ? error.message : String(error);
      return { ok: false, output: redact(message, secrets) };
    }
  }

  return { definitions: DEFINITIONS, state, execute };
}
