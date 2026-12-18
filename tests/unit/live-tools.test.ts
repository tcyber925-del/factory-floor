import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  COMMAND_TIMEOUT_MS,
  MAX_TOOL_DURATION_MS,
  MAX_TOOL_STEPS,
  SANDBOX_BACKENDS,
  buildSandboxCommand,
  createLiveToolSession,
  findSandboxBackend,
} from '../../src/core/harness/live/tools';
import type { LiveToolOptions } from '../../src/core/harness/live/tools';
import type { HarnessContext, HarnessEvent } from '../../src/core/harness/types';

const NOW = '2026-01-01T00:00:00.000Z';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function baseContext(workspace: string, overrides: Partial<HarnessContext> = {}): HarnessContext {
  const base: HarnessContext = {
    run: {
      id: 'run_1',
      uid: 'run-1',
      factoryId: 'fac_1',
      workItemId: 'wi_1',
      parentRunId: null,
      agentId: 'agt_1',
      title: 'Add a file',
      prompt: 'Add src/added.ts',
      stage: 'IMPLEMENT',
      status: 'INPROGRESS',
      source: 'MANUAL',
      createdByUserId: null,
      harness: 'openai',
      model: null,
      workerHost: null,
      branch: null,
      baseBranch: 'main',
      commitSha: null,
      pullRequestId: null,
      inputTokens: null,
      outputTokens: null,
      costCents: null,
      error: null,
      queuedAt: NOW,
      cancelRequested: false,
      timeoutAt: null,
      startedAt: NOW,
      finishedAt: null,
      metadata: {},
      createdAt: NOW,
      updatedAt: NOW,
    },
    workItem: {
      id: 'wi_1',
      uid: 'abcdef12-0000-4000-8000-000000000000',
      factoryId: 'fac_1',
      factoryUid: 'factory-1',
      factoryName: 'Payments',
      title: 'Add a file',
      prompt: 'Add src/added.ts',
      stage: 'IMPLEMENT',
      status: 'ACTIVE',
      checkpoint: 'NONE',
      priority: 'MEDIUM',
      requesterUserId: 'usr_1',
      labels: [],
      revisionCount: 0,
      createdAt: NOW,
      updatedAt: NOW,
      completedAt: null,
    },
    factory: { id: 'fac_1', uid: 'factory-1', name: 'Payments', alias: 'payments', settings: {} },
    agent: {
      id: 'agt_1',
      uid: 'agent-1',
      factoryId: 'fac_1',
      name: 'implementer',
      displayName: 'Implementer',
      agentType: 'IMPLEMENT',
      description: '',
      instructions: '',
      model: null,
      harness: 'openai',
      authSecretId: null,
      runnerId: null,
      runnerName: null,
      environmentId: null,
      environmentName: null,
      enabled: true,
      isDefault: false,
      settings: {},
      metadata: {},
      createdAt: NOW,
      updatedAt: NOW,
    },
    repositories: [
      {
        id: 'repo_1',
        factoryId: 'fac_1',
        owner: 'acme',
        name: 'payments',
        codeForge: 'GITHUB',
        defaultBranch: 'main',
        localPath: null,
        cloneUrl: null,
        isPrimary: true,
        createdAt: NOW,
      },
    ],
    workspace,
    instructions: 'Follow the repository conventions.',
    skills: [],
    secrets: {},
    allowCommands: true,
    hasVerifyAgent: false,
    demoSpeed: 0,
    signal: new AbortController().signal,
    emit: async () => {},
  };
  return { ...base, ...overrides };
}

function createSession(ctx: HarnessContext, options: LiveToolOptions = {}) {
  return createLiveToolSession(ctx, { sandbox: 'none', ...options });
}

describe('live tool set', () => {
  let root: string;
  let workspace: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'live-tools-'));
    workspace = join(root, 'repo');
    mkdirSync(workspace);
    git(workspace, 'init', '-b', 'main');
    git(workspace, 'config', 'user.email', 'test@example.com');
    git(workspace, 'config', 'user.name', 'Test');
    writeFileSync(join(workspace, 'README.md'), '# Payments\n');
    mkdirSync(join(workspace, 'src'));
    writeFileSync(join(workspace, 'src/index.ts'), 'export const value = 1;\n');
    git(workspace, 'add', '-A');
    git(workspace, 'commit', '-m', 'chore: init');
    git(workspace, 'checkout', '-b', 'factory/test');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });

  it('publishes exactly the fourteen spec tools', () => {
    const session = createSession(baseContext(workspace));
    expect(session.definitions.map((definition) => definition.name).sort()).toEqual(
      [
        'apply_patch',
        'commit',
        'create_branch',
        'git_diff',
        'git_log',
        'git_status',
        'list_files',
        'open_pull_request',
        'post_message',
        'read_file',
        'read_skill',
        'run_command',
        'search_files',
        'write_file',
      ].sort(),
    );
  });

  it('fixes the spec limits as constants', () => {
    expect(MAX_TOOL_STEPS).toBe(40);
    expect(MAX_TOOL_DURATION_MS).toBe(15 * 60_000);
    expect(COMMAND_TIMEOUT_MS).toBe(10 * 60_000);
  });

  it('refuses every path tool when the path escapes with ..', async () => {
    const session = createSession(baseContext(workspace));
    const outside = '../escaped.txt';

    const read = await session.execute('read_file', { path: outside });
    expect(read.ok).toBe(false);
    expect(read.output).toContain('outside the workspace');

    const write = await session.execute('write_file', { path: outside, content: 'x' });
    expect(write.ok).toBe(false);
    expect(write.output).toContain('outside the workspace');
    expect(existsSync(join(root, 'escaped.txt'))).toBe(false);

    const list = await session.execute('list_files', { path: '..' });
    expect(list.ok).toBe(false);
    expect(list.output).toContain('outside the workspace');

    const search = await session.execute('search_files', { pattern: 'x', path: '..' });
    expect(search.ok).toBe(false);
    expect(search.output).toContain('outside the workspace');
  });

  it('refuses every path tool when given an absolute path outside the workspace', async () => {
    const session = createSession(baseContext(workspace));
    const outside = join(root, 'outside.txt');

    const read = await session.execute('read_file', { path: outside });
    expect(read.ok).toBe(false);
    expect(read.output).toContain('outside the workspace');

    const write = await session.execute('write_file', { path: outside, content: 'x' });
    expect(write.ok).toBe(false);
    expect(existsSync(outside)).toBe(false);

    const list = await session.execute('list_files', { path: root });
    expect(list.ok).toBe(false);
    expect(list.output).toContain('outside the workspace');

    const search = await session.execute('search_files', { pattern: 'x', path: root });
    expect(search.ok).toBe(false);
    expect(search.output).toContain('outside the workspace');

    const patch = [
      '--- /dev/null',
      `+++ ${outside}`,
      '@@ -0,0 +1 @@',
      '+x',
      '',
    ].join('\n');
    const applied = await session.execute('apply_patch', { patch });
    expect(applied.ok).toBe(false);
    expect(applied.output).toContain('outside the workspace');
    expect(existsSync(outside)).toBe(false);
  });

  it('refuses to read .git internals', async () => {
    const session = createSession(baseContext(workspace));
    const result = await session.execute('read_file', { path: '.git/config' });
    expect(result.ok).toBe(false);
    expect(result.output).toContain('.git');
  });

  it('does not follow a symlink that leaves the workspace', async () => {
    writeFileSync(join(root, 'outside.txt'), 'outside\n');
    symlinkSync(root, join(workspace, 'escape'));
    const session = createSession(baseContext(workspace));

    const list = await session.execute('list_files', {});
    expect(list.ok).toBe(true);
    expect(list.output).not.toContain('escape/');

    const read = await session.execute('read_file', { path: 'escape/outside.txt' });
    expect(read.ok).toBe(false);
    expect(read.output).toContain('outside the workspace');
  });

  it('refuses a dangling symlink to an outside file', async () => {
    const outside = join(root, 'outside-created.txt');
    symlinkSync(outside, join(workspace, 'dangling-outside'));
    const session = createSession(baseContext(workspace));

    const write = await session.execute('write_file', {
      path: 'dangling-outside',
      content: 'x',
    });
    expect(write.ok).toBe(false);
    expect(write.output).toContain('dangling symlink');
    expect(existsSync(outside)).toBe(false);
  });

  it('refuses a dangling symlink into .git', async () => {
    symlinkSync(join(workspace, '.git', 'newfile'), join(workspace, 'dangling-git'));
    const session = createSession(baseContext(workspace));

    const write = await session.execute('write_file', {
      path: 'dangling-git',
      content: 'x',
    });
    expect(write.ok).toBe(false);
    expect(write.output).toContain('.git');
    expect(existsSync(join(workspace, '.git', 'newfile'))).toBe(false);
  });

  it('refuses a nested dangling symlink that points outside', async () => {
    const outside = join(root, 'nested-outside.txt');
    mkdirSync(join(workspace, 'nested'));
    symlinkSync('../../nested-outside.txt', join(workspace, 'nested', 'link'));
    const session = createSession(baseContext(workspace));

    const write = await session.execute('write_file', {
      path: 'nested/link',
      content: 'x',
    });
    expect(write.ok).toBe(false);
    expect(write.output).toContain('dangling symlink');
    expect(existsSync(outside)).toBe(false);
  });

  it('refuses a path through a dangling symlink directory', async () => {
    const outside = join(root, 'outside-dir');
    symlinkSync(outside, join(workspace, 'dangling-dir'));
    const session = createSession(baseContext(workspace));

    const write = await session.execute('write_file', {
      path: 'dangling-dir/new.txt',
      content: 'x',
    });
    expect(write.ok).toBe(false);
    expect(write.output).toContain('dangling symlink');
    expect(existsSync(outside)).toBe(false);
  });

  it('refuses to write through a symlink that leaves the workspace', async () => {
    const outside = join(root, 'outside.txt');
    writeFileSync(outside, 'outside\n');
    symlinkSync(outside, join(workspace, 'outside-link'));
    const session = createSession(baseContext(workspace));

    const write = await session.execute('write_file', {
      path: 'outside-link',
      content: 'changed\n',
    });
    expect(write.ok).toBe(false);
    expect(write.output).toContain('outside the workspace');
    expect(readFileSync(outside, 'utf8')).toBe('outside\n');
  });

  it('reads through a symlink that resolves inside the workspace', async () => {
    writeFileSync(join(workspace, 'target.txt'), 'inside\n');
    symlinkSync('target.txt', join(workspace, 'inside-link'));
    const session = createSession(baseContext(workspace));

    const read = await session.execute('read_file', { path: 'inside-link' });
    expect(read.ok).toBe(true);
    expect(read.output).toBe('inside\n');
  });

  it('follows a symlink target with .. in kernel order', async () => {
    mkdirSync(join(workspace, 'sub', 'deeper'), { recursive: true });
    writeFileSync(join(workspace, 'target.txt'), 'inside\n');
    symlinkSync(join(workspace, 'sub', 'deeper'), join(workspace, 'inside'));
    symlinkSync('inside/../../target.txt', join(workspace, 'link'));
    const session = createSession(baseContext(workspace));

    const read = await session.execute('read_file', { path: 'link' });
    expect(read.ok).toBe(true);
    expect(read.output).toBe('inside\n');
  });

  it('refuses a symlink target whose .. escapes the workspace', async () => {
    mkdirSync(join(workspace, 'sub'), { recursive: true });
    const outside = join(root, 'outside.txt');
    writeFileSync(outside, 'OUTSIDE\n');
    symlinkSync('sub/../../outside.txt', join(workspace, 'link'));
    const session = createSession(baseContext(workspace));

    const read = await session.execute('read_file', { path: 'link' });
    expect(read.ok).toBe(false);
    expect(read.output).toContain('outside the workspace');
    expect(read.output).not.toContain('OUTSIDE');
  });

  it('writes through an intermediate symlink that resolves inside the workspace', async () => {
    mkdirSync(join(workspace, 'real-dir'));
    symlinkSync('real-dir', join(workspace, 'dir-link'));
    const session = createSession(baseContext(workspace));

    const write = await session.execute('write_file', {
      path: 'dir-link/new.txt',
      content: 'x',
    });
    expect(write.ok).toBe(true);
    expect(readFileSync(join(workspace, 'real-dir', 'new.txt'), 'utf8')).toBe('x');
  });

  it('refuses to write through a final symlink even when it resolves inside', async () => {
    writeFileSync(join(workspace, 'target.txt'), 'old\n');
    symlinkSync('target.txt', join(workspace, 'final-link'));
    const session = createSession(baseContext(workspace));

    const write = await session.execute('write_file', {
      path: 'final-link',
      content: 'new\n',
    });
    expect(write.ok).toBe(false);
    expect(write.output).toContain('symlink');
    expect(readFileSync(join(workspace, 'target.txt'), 'utf8')).toBe('old\n');
  });

  it('refuses an apply_patch that creates or changes a symlink', async () => {
    const session = createSession(baseContext(workspace));
    const create = [
      'diff --git a/link b/link',
      'new file mode 120000',
      'index 0000000..1234567',
      '--- /dev/null',
      '+++ b/link',
      '@@ -0,0 +1 @@',
      '+../../outside.txt',
      '\\ No newline at end of file',
      '',
    ].join('\n');
    const created = await session.execute('apply_patch', { patch: create });
    expect(created.ok).toBe(false);
    expect(created.output).toContain('symlink');
    expect(() => lstatSync(join(workspace, 'link'))).toThrow();

    const change = [
      'diff --git a/link b/link',
      'index 1234567..89abcde 120000',
      '--- a/link',
      '+++ b/link',
      '@@ -1 +1 @@',
      '-old-target',
      '+new-target',
      '\\ No newline at end of file',
      '',
    ].join('\n');
    const changed = await session.execute('apply_patch', { patch: change });
    expect(changed.ok).toBe(false);
    expect(changed.output).toContain('symlink');
  });

  it('refuses an apply_patch that targets a path outside the workspace', async () => {
    const session = createSession(baseContext(workspace));
    const patch = [
      'diff --git a/../escape.txt b/../escape.txt',
      '--- a/../escape.txt',
      '+++ b/../escape.txt',
      '@@ -1 +1 @@',
      '-old',
      '+new',
      '',
    ].join('\n');
    const result = await session.execute('apply_patch', { patch });
    expect(result.ok).toBe(false);
    expect(result.output).toContain('outside the workspace');
    expect(existsSync(join(root, 'escape.txt'))).toBe(false);
  });

  it('reads and writes inside the workspace', async () => {
    const session = createSession(baseContext(workspace));
    const write = await session.execute('write_file', {
      path: 'src/added.ts',
      content: 'export const added = 1;\n',
    });
    expect(write.ok).toBe(true);
    expect(readFileSync(join(workspace, 'src/added.ts'), 'utf8')).toBe(
      'export const added = 1;\n',
    );

    const read = await session.execute('read_file', { path: 'src/added.ts' });
    expect(read.ok).toBe(true);
    expect(read.output).toBe('export const added = 1;\n');

    const list = await session.execute('list_files', { path: 'src' });
    expect(list.ok).toBe(true);
    expect(list.output).toContain('src/added.ts');

    const search = await session.execute('search_files', { pattern: 'added' });
    expect(search.ok).toBe(true);
    expect(search.output).toContain('src/added.ts:1');
  });

  it('applies a patch inside the workspace', async () => {
    const session = createSession(baseContext(workspace));
    const patch = [
      'diff --git a/added.txt b/added.txt',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/added.txt',
      '@@ -0,0 +1 @@',
      '+hello',
      '',
    ].join('\n');
    const result = await session.execute('apply_patch', { patch });
    expect(result.ok).toBe(true);
    expect(readFileSync(join(workspace, 'added.txt'), 'utf8')).toBe('hello\n');
  });

  it('refuses run_command and mutating tools when commands are disabled', async () => {
    const session = createSession(baseContext(workspace, { allowCommands: false }));
    const run = await session.execute('run_command', { command: 'echo hi' });
    expect(run.ok).toBe(false);
    expect(run.output).toContain('ALLOW_AGENT_COMMANDS');

    const write = await session.execute('write_file', { path: 'x.txt', content: 'x' });
    expect(write.ok).toBe(false);
    expect(write.output).toContain('ALLOW_AGENT_COMMANDS');
    expect(existsSync(join(workspace, 'x.txt'))).toBe(false);
  });

  it('runs a command in the workspace and only passes the environment allowlist', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'sk-env-openai-secret');
    vi.stubEnv('GITHUB_TOKEN', 'gh-env-token-secret');
    vi.stubEnv('SESSION_SECRET', 'session-env-secret');
    const session = createSession(baseContext(workspace));

    const cwd = await session.execute('run_command', { command: 'pwd' });
    expect(cwd.ok).toBe(true);
    expect(cwd.output.trim()).toBe(realpathSync(workspace));

    const env = await session.execute('run_command', {
      command: 'node -e "console.log(JSON.stringify(process.env))"',
    });
    expect(env.ok).toBe(true);
    const child = JSON.parse(env.output) as Record<string, string>;
    expect(child.PATH).toBeTruthy();
    expect(child.OPENAI_API_KEY).toBeUndefined();
    expect(child.GITHUB_TOKEN).toBeUndefined();
    expect(child.SESSION_SECRET).toBeUndefined();
    expect(env.output).not.toContain('sk-env-openai-secret');
    expect(env.output).not.toContain('gh-env-token-secret');
    expect(env.output).not.toContain('session-env-secret');
  });

  it('passes configured secrets to the child environment', async () => {
    const session = createSession(
      baseContext(workspace, { secrets: { AGENT_TOKEN: 'configured-secret' } }),
    );
    const result = await session.execute('run_command', {
      command:
        'node -e "require(\'fs\').writeFileSync(\'token.txt\', process.env.AGENT_TOKEN ?? \'\')"',
    });
    expect(result.ok).toBe(true);
    expect(readFileSync(join(workspace, 'token.txt'), 'utf8')).toBe('configured-secret');
  });

  it('times out a command at the configured cap', async () => {
    const session = createSession(baseContext(workspace), { commandTimeoutMs: 50 });
    const result = await session.execute('run_command', {
      command: 'node -e "setTimeout(() => {}, 5000)"',
    });
    expect(result.ok).toBe(false);
    expect(result.output).toContain('timed out');
    expect(session.state.commands).toHaveLength(1);
    expect(session.state.commands[0]?.ok).toBe(false);
  });

  it('kills a command when the run is aborted', async () => {
    const controller = new AbortController();
    const session = createSession(baseContext(workspace, { signal: controller.signal }));
    const pending = session.execute('run_command', {
      command: 'node -e "setTimeout(() => {}, 5000)"',
    });
    setTimeout(() => controller.abort(), 50);
    const result = await pending;
    expect(result.ok).toBe(false);
    expect(result.output).toContain('aborted');
    expect(session.state.commands[0]?.ok).toBe(false);
  });

  it('fails closed when bwrap is not installed', async () => {
    const emptyPath = join(root, 'empty-path');
    mkdirSync(emptyPath);
    vi.stubEnv('PATH', emptyPath);
    const session = createSession(baseContext(workspace), { sandbox: 'auto' });
    const result = await session.execute('run_command', { command: 'echo hi' });
    expect(result.ok).toBe(false);
    expect(result.output).toContain('bwrap');
    expect(result.output).toContain('not installed');
    expect(result.output).not.toContain('firejail');
    expect(result.output).not.toContain('nsjail');
    expect(session.state.commands[0]?.ok).toBe(false);
  });

  it('ignores the test-only sandbox seam outside tests', async () => {
    const emptyPath = join(root, 'empty-path');
    mkdirSync(emptyPath);
    vi.stubEnv('PATH', emptyPath);
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('VITEST', '');
    const session = createSession(baseContext(workspace), { sandbox: 'none' });
    const result = await session.execute('run_command', { command: 'echo hi' });
    expect(result.ok).toBe(false);
    expect(result.output).toContain('bwrap');
    expect(result.output).toContain('not installed');
  });

  it('routes a command through the detected backend, not bash directly', async () => {
    const bin = join(root, 'fake-bin');
    const argsFile = join(root, 'sandbox-args.txt');
    mkdirSync(bin);
    const fake = join(bin, 'bwrap');
    writeFileSync(
      fake,
      `#!/bin/sh\nprintf '%s\\n' "$@" > ${JSON.stringify(argsFile)}\necho sandboxed\n`,
    );
    chmodSync(fake, 0o755);
    vi.stubEnv('PATH', `${bin}:${process.env.PATH ?? ''}`);
    const session = createSession(baseContext(workspace), { sandbox: 'auto' });
    const result = await session.execute('run_command', { command: 'echo hi' });
    expect(result.ok).toBe(true);
    expect(result.output).toContain('sandboxed');
    const args = readFileSync(argsFile, 'utf8').trimEnd().split('\n');
    expect(args).toContain('--bind');
    expect(args).toContain(workspace);
    expect(args.slice(-3)).toEqual(['bash', '-c', 'echo hi']);
  });

  it('cannot read a sibling secret through run_command', async () => {
    writeFileSync(join(root, 'secret.txt'), 'TOP-SECRET\n');
    const session = createLiveToolSession(baseContext(workspace), { sandbox: 'auto' });
    const result = await session.execute('run_command', {
      command: 'cd .. && cat ../secret.txt',
    });
    expect(result.ok).toBe(false);
    expect(result.output).not.toContain('TOP-SECRET');
    expect(readFileSync(join(root, 'secret.txt'), 'utf8')).toContain('TOP-SECRET');
  });

  it('builds a bwrap command with only the workspace writable', () => {
    const command = buildSandboxCommand(workspace, 'echo hi', '/home/test');
    expect(command.file).toBe('bwrap');
    expect(command.args.filter((arg) => arg === '--bind')).toHaveLength(1);
    const bind = command.args.indexOf('--bind');
    expect(command.args.slice(bind + 1, bind + 3)).toEqual([workspace, workspace]);
    expect(command.args).toContain('--ro-bind-try');
    expect(command.args).toContain('--unshare-all');
    expect(command.args.slice(-3)).toEqual(['bash', '-c', 'echo hi']);
  });

  it('does not add a git mount for a normal checkout', () => {
    const command = buildSandboxCommand(workspace, 'echo hi', '/home/test');
    expect(command.args.filter((arg) => arg === '--bind')).toHaveLength(1);
    expect(command.args).not.toContain(join(workspace, '.git'));
  });

  it('binds a linked worktree gitdir writable and its common dir read-only', () => {
    const repo = join(root, 'main-repo');
    const worktree = join(root, 'linked-worktree');
    mkdirSync(repo);
    git(repo, 'init', '-b', 'main');
    git(repo, 'config', 'user.email', 'test@example.com');
    git(repo, 'config', 'user.name', 'Test');
    writeFileSync(join(repo, 'README.md'), '# repo\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-m', 'init');
    git(repo, 'worktree', 'add', '-b', 'feature', worktree);

    const gitDir = resolve(worktree, git(worktree, 'rev-parse', '--git-dir').trim());
    const commonDir = resolve(worktree, git(worktree, 'rev-parse', '--git-common-dir').trim());
    const command = buildSandboxCommand(worktree, 'echo hi', '/home/test', repo);

    const commonIndex = command.args.findIndex(
      (arg, index) =>
        arg === '--ro-bind' &&
        command.args[index + 1] === realpathSync(commonDir) &&
        command.args[index + 2] === commonDir,
    );
    expect(commonIndex).toBeGreaterThan(-1);

    const configIndex = command.args.findIndex(
      (arg, index) =>
        arg === '--ro-bind' &&
        command.args[index + 1] === '/dev/null' &&
        command.args[index + 2] === join(commonDir, 'config'),
    );
    expect(configIndex).toBeGreaterThan(commonIndex);

    const worktreesTmpfs = command.args.findIndex(
      (arg, index) => arg === '--tmpfs' && command.args[index + 1] === join(commonDir, 'worktrees'),
    );
    expect(worktreesTmpfs).toBeGreaterThan(configIndex);

    const gitDirCreated = command.args.findIndex(
      (arg, index) => arg === '--dir' && command.args[index + 1] === gitDir,
    );
    expect(gitDirCreated).toBeGreaterThan(worktreesTmpfs);

    const logsTmpfs = command.args.findIndex(
      (arg, index) => arg === '--tmpfs' && command.args[index + 1] === join(commonDir, 'logs'),
    );
    expect(logsTmpfs).toBeGreaterThan(-1);

    const gitIndex = command.args.findIndex(
      (arg, index) =>
        arg === '--bind' &&
        command.args[index + 1] === realpathSync(gitDir) &&
        command.args[index + 2] === gitDir,
    );
    expect(gitIndex).toBeGreaterThan(gitDirCreated);
    const workspaceIndex = command.args.findIndex(
      (arg, index) =>
        arg === '--bind' &&
        command.args[index + 1] === worktree &&
        command.args[index + 2] === worktree,
    );
    expect(workspaceIndex).toBeGreaterThan(-1);
    expect(command.args).not.toContain(repo);
  });

  it('does not mount arbitrary host paths from a poisoned .git file', () => {
    const poisoned = join(root, 'poisoned-workspace');
    mkdirSync(poisoned);
    writeFileSync(join(poisoned, '.git'), 'gitdir: /\n');
    const command = buildSandboxCommand(poisoned, 'echo hi');
    expect(command.args.filter((arg) => arg === '--bind')).toHaveLength(1);
    expect(command.args.filter((arg) => arg === '--ro-bind')).toHaveLength(0);
  });

  it('does not mount a worktree whose commondir is rewritten outside the repo', () => {
    const repo = join(root, 'commondir-repo');
    const worktree = join(root, 'commondir-worktree');
    mkdirSync(repo);
    git(repo, 'init', '-b', 'main');
    git(repo, 'config', 'user.email', 'test@example.com');
    git(repo, 'config', 'user.name', 'Test');
    writeFileSync(join(repo, 'README.md'), '# repo\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-m', 'init');
    git(repo, 'worktree', 'add', '-b', 'feature', worktree);
    const gitDir = resolve(worktree, git(worktree, 'rev-parse', '--git-dir').trim());
    writeFileSync(join(gitDir, 'commondir'), '/\n');
    const command = buildSandboxCommand(worktree, 'echo hi', undefined, repo);
    expect(command.args.filter((arg) => arg === '--bind')).toHaveLength(1);
    expect(command.args.filter((arg) => arg === '--ro-bind')).toHaveLength(0);
  });

  it('does not mount a worktree gitdir outside the expected repository', () => {
    const repoA = join(root, 'repo-a');
    const worktreeA = join(root, 'worktree-a');
    const repoB = join(root, 'repo-b');
    const worktreeB = join(root, 'worktree-b');
    for (const [repo, worktree, branch] of [
      [repoA, worktreeA, 'feature-a'],
      [repoB, worktreeB, 'feature-b'],
    ] as const) {
      mkdirSync(repo);
      git(repo, 'init', '-b', 'main');
      git(repo, 'config', 'user.email', 'test@example.com');
      git(repo, 'config', 'user.name', 'Test');
      writeFileSync(join(repo, 'README.md'), '# repo\n');
      git(repo, 'add', '-A');
      git(repo, 'commit', '-m', 'init');
      git(repo, 'worktree', 'add', '-b', branch, worktree);
    }
    const gitDirB = resolve(worktreeB, git(worktreeB, 'rev-parse', '--git-dir').trim());
    writeFileSync(join(worktreeA, '.git'), `gitdir: ${gitDirB}\n`);
    const command = buildSandboxCommand(worktreeA, 'echo hi', undefined, repoA);
    expect(command.args.filter((arg) => arg === '--bind')).toHaveLength(1);
    expect(command.args.filter((arg) => arg === '--ro-bind')).toHaveLength(0);
  });

  it('rejects a sibling worktree gitdir in mounts and host git', async () => {
    const repo = join(root, 'sibling-repo');
    const worktreeA = join(root, 'run-a');
    const worktreeB = join(root, 'run-b');
    mkdirSync(repo);
    git(repo, 'init', '-b', 'main');
    git(repo, 'config', 'user.email', 'test@example.com');
    git(repo, 'config', 'user.name', 'Test');
    writeFileSync(join(repo, 'README.md'), '# repo\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-m', 'init');
    git(repo, 'worktree', 'add', '-b', 'feature-a', worktreeA);
    git(repo, 'worktree', 'add', '-b', 'feature-b', worktreeB);

    const gitDirB = resolve(worktreeB, git(worktreeB, 'rev-parse', '--git-dir').trim());
    const ctx = baseContext(worktreeA, {
      repositories: [{ ...baseContext(worktreeA).repositories[0]!, localPath: repo }],
    });
    const session = createSession(ctx);
    writeFileSync(join(worktreeA, '.git'), `gitdir: ${gitDirB}\n`);

    const command = buildSandboxCommand(worktreeA, 'echo hi', undefined, repo);
    expect(command.args.filter((arg) => arg === '--bind')).toHaveLength(1);
    expect(command.args.filter((arg) => arg === '--ro-bind')).toHaveLength(0);

    const result = await session.execute('git_status', {});
    expect(result.ok).toBe(false);
    expect(result.output).toContain('does not match');
  });

  it('refuses host git tools when .git is replaced with an arbitrary path', async () => {
    const session = createSession(baseContext(workspace));
    rmSync(join(workspace, '.git'), { recursive: true, force: true });
    writeFileSync(join(workspace, '.git'), 'gitdir: /\n');
    const result = await session.execute('git_status', {});
    expect(result.ok).toBe(false);
    expect(result.output).toContain('untrusted');
  });

  it('refuses to commit when a writable worktree HEAD is rewritten to main', async () => {
    const repo = join(root, 'commit-repo');
    const worktree = join(root, 'commit-worktree');
    mkdirSync(repo);
    git(repo, 'init', '-b', 'main');
    git(repo, 'config', 'user.email', 'test@example.com');
    git(repo, 'config', 'user.name', 'Test');
    writeFileSync(join(repo, 'README.md'), '# repo\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-m', 'init');
    const mainSha = git(repo, 'rev-parse', 'HEAD').trim();
    git(repo, 'worktree', 'add', '-b', 'feature', worktree);
    const gitDir = resolve(worktree, git(worktree, 'rev-parse', '--git-dir').trim());
    const ctx = baseContext(worktree, {
      repositories: [{ ...baseContext(worktree).repositories[0]!, localPath: repo }],
    });
    const session = createSession(ctx);
    writeFileSync(join(gitDir, 'HEAD'), 'ref: refs/heads/main\n');
    const result = await session.execute('commit', { message: 'should not commit' });
    expect(result.ok).toBe(false);
    expect(result.output).toContain('Refusing to commit');
    expect(git(repo, 'rev-parse', 'refs/heads/main').trim()).toBe(mainSha);
  });

  it('runs host git status in a valid worktree', async () => {
    const repo = join(root, 'status-repo');
    const worktree = join(root, 'status-worktree');
    mkdirSync(repo);
    git(repo, 'init', '-b', 'main');
    git(repo, 'config', 'user.email', 'test@example.com');
    git(repo, 'config', 'user.name', 'Test');
    writeFileSync(join(repo, 'README.md'), '# repo\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-m', 'init');
    git(repo, 'worktree', 'add', '-b', 'feature', worktree);
    const ctx = baseContext(worktree, {
      repositories: [{ ...baseContext(worktree).repositories[0]!, localPath: repo }],
    });
    const session = createSession(ctx);
    const result = await session.execute('git_status', {});
    expect(result.ok).toBe(true);
  });

  it('mounts /opt and nvm read-only only when they exist', () => {
    const command = buildSandboxCommand(workspace, 'echo hi', '/home/test');
    const optIndex = command.args.findIndex(
      (arg, index) => arg === '--ro-bind-try' && command.args[index + 1] === '/opt',
    );
    expect(optIndex > -1).toBe(existsSync('/opt'));

    const home = join(root, 'home-with-nvm');
    const nvm = join(home, '.nvm');
    mkdirSync(join(nvm, 'versions', 'node', 'v24'), { recursive: true });
    const withNvm = buildSandboxCommand(workspace, 'echo hi', home);
    const homeTmpfs = withNvm.args.findIndex(
      (arg, index) => arg === '--tmpfs' && withNvm.args[index + 1] === home,
    );
    expect(homeTmpfs).toBeGreaterThan(-1);
    const nvmIndex = withNvm.args.findIndex(
      (arg, index) =>
        arg === '--ro-bind' &&
        withNvm.args[index + 1] === realpathSync(nvm) &&
        withNvm.args[index + 2] === nvm,
    );
    expect(nvmIndex).toBeGreaterThan(-1);
    expect(nvmIndex).toBeGreaterThan(homeTmpfs);

    const bareHome = join(root, 'home-without-nvm');
    mkdirSync(bareHome);
    const withoutNvm = buildSandboxCommand(workspace, 'echo hi', bareHome);
    expect(
      withoutNvm.args.some(
        (arg, index) =>
          arg === '--ro-bind' && withoutNvm.args[index + 1] === join(bareHome, '.nvm'),
      ),
    ).toBe(false);
  });

  it('lists bwrap as the only sandbox backend', () => {
    expect(SANDBOX_BACKENDS).toEqual(['bwrap']);
  });

  it('detects bwrap on PATH and ignores firejail and nsjail', () => {
    const bin = join(root, 'bin');
    mkdirSync(bin);
    for (const backend of ['firejail', 'nsjail']) {
      writeFileSync(join(bin, backend), '#!/bin/sh\nexit 0\n');
      chmodSync(join(bin, backend), 0o755);
    }
    expect(findSandboxBackend(bin)).toBeNull();

    const bwrap = join(bin, 'bwrap');
    writeFileSync(bwrap, '#!/bin/sh\nexit 0\n');
    chmodSync(bwrap, 0o755);
    expect(findSandboxBackend(bin)).toBe('bwrap');
    expect(findSandboxBackend(join(root, 'no-such-path'))).toBeNull();
  });

  it('commits, reports git evidence, and records a pull request', async () => {
    const session = createSession(baseContext(workspace));
    await session.execute('write_file', {
      path: 'src/change.ts',
      content: 'export const change = 1;\n',
    });

    const commit = await session.execute('commit', { message: 'feat: add change' });
    expect(commit.ok).toBe(true);
    expect(session.state.commitSha).toMatch(/^[0-9a-f]{40}$/);
    expect(git(workspace, 'rev-parse', 'HEAD').trim()).toBe(session.state.commitSha);

    const diff = await session.execute('git_diff', { base: 'main' });
    expect(diff.ok).toBe(true);
    expect(diff.output).toContain('src/change.ts');

    const log = await session.execute('git_log', { limit: 5 });
    expect(log.ok).toBe(true);
    expect(log.output).toContain('feat: add change');

    const status = await session.execute('git_status', {});
    expect(status.ok).toBe(true);

    const pr = await session.execute('open_pull_request', {
      title: 'Add change',
      body: 'Body',
    });
    expect(pr.ok).toBe(true);
    expect(session.state.pullRequest).toEqual({
      title: 'Add change',
      body: 'Body',
      branch: 'factory/test',
      baseBranch: 'main',
    });
  });

  it('creates a branch and tracks it', async () => {
    const session = createSession(baseContext(workspace));
    const result = await session.execute('create_branch', { name: 'factory/test-2' });
    expect(result.ok).toBe(true);
    expect(session.state.branch).toBe('factory/test-2');
    expect(git(workspace, 'rev-parse', '--abbrev-ref', 'HEAD').trim()).toBe('factory/test-2');

    const refused = await session.execute('create_branch', { name: 'main' });
    expect(refused.ok).toBe(false);
  });

  it('reads skills and posts messages', async () => {
    const events: HarnessEvent[] = [];
    const session = createSession(
      baseContext(workspace, {
        skills: [{ name: 'design-system', content: 'Use the tokens.' }],
        emit: async (event) => {
          events.push(event);
        },
      }),
    );

    const skill = await session.execute('read_skill', { name: 'design-system' });
    expect(skill.ok).toBe(true);
    expect(skill.output).toBe('Use the tokens.');

    const missing = await session.execute('read_skill', { name: 'nope' });
    expect(missing.ok).toBe(false);
    expect(missing.output).toContain('Available: design-system');

    const posted = await session.execute('post_message', { message: 'Working on it' });
    expect(posted.ok).toBe(true);
    expect(events).toEqual([{ type: 'message', title: 'Working on it' }]);
    expect(session.state.messages).toEqual(['Working on it']);
  });

  it('refuses a symlink that hides .git behind a harmless path', async () => {
    symlinkSync(join(workspace, '.git'), join(workspace, 'docs'));
    const session = createSession(baseContext(workspace));

    const read = await session.execute('read_file', { path: 'docs/config' });
    expect(read.ok).toBe(false);
    expect(read.output).toContain('.git');

    const write = await session.execute('write_file', { path: 'docs/config', content: 'x' });
    expect(write.ok).toBe(false);
    expect(write.output).toContain('.git');
  });

  it('refuses a nested .git directory', async () => {
    mkdirSync(join(workspace, 'sub', '.git'), { recursive: true });
    writeFileSync(join(workspace, 'sub', '.git', 'config'), '[core]\n');
    const session = createSession(baseContext(workspace));

    const read = await session.execute('read_file', { path: 'sub/.git/config' });
    expect(read.ok).toBe(false);
    expect(read.output).toContain('.git');
  });

  it('refuses mutating tools for TRIAGE runs', async () => {
    const ctx = baseContext(workspace);
    ctx.run.stage = 'TRIAGE';
    const session = createSession(ctx);

    for (const [name, input] of [
      ['write_file', { path: 'x.txt', content: 'x' }],
      ['apply_patch', { patch: '--- a/x\n+++ b/x\n@@ -0,0 +1 @@\n+x\n' }],
      ['create_branch', { name: 'factory/next' }],
      ['commit', { message: 'x' }],
      ['run_command', { command: 'echo hi' }],
    ] as const) {
      const result = await session.execute(name, input);
      expect(result.ok).toBe(false);
      expect(result.output).toContain('TRIAGE');
    }
  });

  it('refuses mutating tools for artifact-only SPEC runs', async () => {
    const ctx = baseContext(workspace);
    ctx.run.stage = 'SPEC';
    const session = createSession(ctx);

    for (const [name, input] of [
      ['write_file', { path: 'x.txt', content: 'x' }],
      ['commit', { message: 'x' }],
      ['open_pull_request', { title: 'Spec', body: 'Spec' }],
    ] as const) {
      const result = await session.execute(name, input);
      expect(result.ok).toBe(false);
      expect(result.output).toContain('artifact-only SPEC');
    }
  });

  it('allows SPEC mutations when specPullRequest is enabled', async () => {
    writeFileSync(join(workspace, 'factory.config.json'), '{"specPullRequest":true}');
    const ctx = baseContext(workspace);
    ctx.run.stage = 'SPEC';
    const session = createSession(ctx);

    const result = await session.execute('write_file', { path: 'x.txt', content: 'x' });
    expect(result.ok).toBe(true);
  });

  it('uses the run base branch rather than the repository default', () => {
    const ctx = baseContext(workspace);
    ctx.run.baseBranch = 'release/1.0';
    const session = createSession(ctx);
    expect(session.state.baseBranch).toBe('release/1.0');
  });

  it('redacts config-resident secrets supplied by the harness', async () => {
    const events: HarnessEvent[] = [];
    const session = createSession(
      baseContext(workspace, {
        emit: async (event) => {
          events.push(event);
        },
      }),
      { redactionValues: ['ghp_config_secret'] },
    );

    const command = await session.execute('run_command', { command: 'echo ghp_config_secret' });
    expect(command.ok).toBe(true);
    expect(command.output).not.toContain('ghp_config_secret');

    const posted = await session.execute('post_message', { message: 'token=ghp_config_secret' });
    expect(posted.ok).toBe(true);
    expect(JSON.stringify(events)).not.toContain('ghp_config_secret');
    expect(session.state.messages.join('\n')).not.toContain('ghp_config_secret');
  });

  it('searches a single file when path names a file', async () => {
    const session = createSession(baseContext(workspace));
    const result = await session.execute('search_files', {
      pattern: 'value',
      path: 'src/index.ts',
    });
    expect(result.ok).toBe(true);
    expect(result.output).toContain('src/index.ts:1');
  });

  it('writes an empty file', async () => {
    const session = createSession(baseContext(workspace));
    const result = await session.execute('write_file', { path: 'empty.txt', content: '' });
    expect(result.ok).toBe(true);
    expect(readFileSync(join(workspace, 'empty.txt'), 'utf8')).toBe('');
  });

  it('truncates a large file instead of returning it whole', async () => {
    writeFileSync(join(workspace, 'large.txt'), 'x'.repeat(250_000));
    const session = createSession(baseContext(workspace));
    const result = await session.execute('read_file', { path: 'large.txt' });
    expect(result.ok).toBe(true);
    expect(result.output.endsWith('[truncated]')).toBe(true);
    expect(result.output.length).toBeLessThan(210_000);
  });
});
