import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCliHarness, type CliConfig } from '../../src/core/harness/live/cli';
import type { HarnessContext, HarnessEvent } from '../../src/core/harness/types';
import type { RunStage } from '../../src/shared/types';

const NOW = '2026-01-01T00:00:00.000Z';
const SECRET = 'cli-decrypted-secret-0123456789';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function config(overrides: Partial<CliConfig> = {}): CliConfig {
  return {
    liveMode: true,
    openaiApiKey: undefined,
    anthropicApiKey: undefined,
    ...overrides,
  };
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
      harness: 'claude-code',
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
      harness: 'claude-code',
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

function stageContext(
  workspace: string,
  stage: RunStage,
  overrides: Partial<HarnessContext> = {},
): HarnessContext {
  const base = baseContext(workspace, overrides);
  return { ...base, run: { ...base.run, stage } };
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('timed out waiting for a condition');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe('CLI harnesses', () => {
  let root: string;
  let workspace: string;
  let binDir: string;
  let outDir: string;

  function writeScript(name: string, lines: string[]): void {
    const file = join(binDir, name);
    writeFileSync(file, `#!/bin/sh\n${lines.join('\n')}\n`);
    chmodSync(file, 0o755);
  }

  function out(name: string): string {
    return join(outDir, name);
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'live-cli-'));
    workspace = join(root, 'repo');
    binDir = join(root, 'bin');
    outDir = join(root, 'out');
    mkdirSync(workspace);
    mkdirSync(binDir);
    mkdirSync(outDir);
    git(workspace, 'init', '-b', 'main');
    git(workspace, 'config', 'user.email', 'test@example.com');
    git(workspace, 'config', 'user.name', 'Test');
    writeFileSync(join(workspace, 'README.md'), '# Payments\n');
    mkdirSync(join(workspace, 'src'));
    writeFileSync(join(workspace, 'src/index.ts'), 'export const value = 1;\n');
    git(workspace, 'add', '-A');
    git(workspace, 'commit', '-m', 'chore: init');
    git(workspace, 'checkout', '-b', 'factory/test');
    vi.stubEnv('PATH', `${binDir}${delimiter}${process.env.PATH ?? ''}`);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });

  it('reports the probe remediation when the CLI is missing', async () => {
    vi.stubEnv('PATH', binDir);

    const claude = await createCliHarness('claude-code', { config: config() }).isAvailable();
    expect(claude.available).toBe(false);
    expect(claude.reason).toContain('claude');
    expect(claude.reason).toMatch(/install/i);
    expect(claude.reason).toMatch(/PATH/);

    const codex = await createCliHarness('codex', { config: config() }).isAvailable();
    expect(codex.available).toBe(false);
    expect(codex.reason).toContain('codex');
    expect(codex.reason).toMatch(/install/i);
    expect(codex.reason).toMatch(/PATH/);
  });

  it('stays unavailable while live mode is off even when the CLI exists', async () => {
    writeScript('claude', ['exit 0']);
    const result = await createCliHarness('claude-code', {
      config: config({ liveMode: false }),
    }).isAvailable();
    expect(result.available).toBe(false);
    expect(result.reason).toMatch(/live mode is off/i);
  });

  it('runs claude, maps the agent secret, and returns the commit and diff', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'sk-env-openai-secret');
    vi.stubEnv('SESSION_SECRET', 'session-env-secret');
    writeScript('claude', [
      `printf '%s' "\${ANTHROPIC_API_KEY-}" > ${out('secret.txt')}`,
      `printf '%s' "\${OPENAI_API_KEY-}" > ${out('openai.txt')}`,
      `printf '%s' "\${SESSION_SECRET-}" > ${out('session.txt')}`,
      `echo "$1" > ${out('arg1.txt')}`,
      `echo "$2" > ${out('prompt.txt')}`,
      `echo "$3" > ${out('arg3.txt')}`,
      `echo "$4" > ${out('arg4.txt')}`,
      "printf 'export const added = 1;\\n' > added.ts",
      'git add -A',
      "git commit -m 'feat: add added.ts' >/dev/null",
      `printf '%s\\n' '{"type":"result","result":"Implemented the change."}'`,
    ]);

    const events: HarnessEvent[] = [];
    const harness = createCliHarness('claude-code', { config: config() });
    const result = await harness.run(
      baseContext(workspace, {
        secrets: { 'My Agent': SECRET },
        emit: async (event) => {
          events.push(event);
        },
      }),
    );

    expect(result.status).toBe('SUCCEEDED');
    expect(result.summary).toBe('Implemented the change.');
    expect(result.commitSha).toMatch(/^[0-9a-f]{40}$/);
    expect(result.branch).toBe('factory/test');
    expect(result.baseBranch).toBe('main');
    expect(result.pullRequest?.branch).toBe('factory/test');
    expect(result.pullRequest?.baseBranch).toBe('main');

    const diff = result.artifacts.find((artifact) => artifact.kind === 'DIFF');
    expect(diff?.content).toContain('added.ts');
    expect(result.artifacts.some((artifact) => artifact.kind === 'TEST_OUTPUT')).toBe(true);
    expect(result.artifacts.some((artifact) => artifact.kind === 'LOG')).toBe(true);

    expect(readFileSync(out('secret.txt'), 'utf8')).toBe(SECRET);
    expect(readFileSync(out('openai.txt'), 'utf8')).toBe('');
    expect(readFileSync(out('session.txt'), 'utf8')).toBe('');
    expect(readFileSync(out('arg1.txt'), 'utf8').trim()).toBe('-p');
    expect(readFileSync(out('arg3.txt'), 'utf8').trim()).toBe('--output-format');
    expect(readFileSync(out('arg4.txt'), 'utf8').trim()).toBe('stream-json');
    expect(readFileSync(out('prompt.txt'), 'utf8')).toContain('Add src/added.ts');
    expect(readFileSync(out('prompt.txt'), 'utf8')).toContain('IMPLEMENT run');
    expect(events).toContainEqual({
      type: 'message',
      title: 'Claude Code started',
      payload: { harness: 'claude-code' },
    });
    expect(JSON.stringify(events)).not.toContain(SECRET);
  });

  it('refuses an artifact-only SPEC instead of mutating the checkout', async () => {
    writeScript('claude', ['exit 0']);

    const result = await createCliHarness('claude-code', { config: config() }).run(
      stageContext(workspace, 'SPEC'),
    );

    expect(result.status).toBe('FAILED');
    expect(result.summary).toContain('artifact-only SPEC');
    expect(existsSync(out('arg1.txt'))).toBe(false);
  });

  it('commits the spec and returns a pull request when specPullRequest is true', async () => {
    writeFileSync(join(workspace, 'factory.config.json'), JSON.stringify({ specPullRequest: true }));
    git(workspace, 'add', '-A');
    git(workspace, 'commit', '-m', 'chore: enable spec pull requests');
    writeScript('claude', [
      "printf 'spec\\n' > SPEC.md",
      'git add -A',
      "git commit -m 'docs: add spec' >/dev/null",
      `printf '%s\\n' '{"type":"result","result":"Wrote the spec."}'`,
    ]);

    const result = await createCliHarness('claude-code', { config: config() }).run(
      stageContext(workspace, 'SPEC'),
    );

    expect(result.status).toBe('SUCCEEDED');
    expect(result.summary).toBe('Wrote the spec.');
    expect(result.commitSha).toMatch(/^[0-9a-f]{40}$/);
    expect(result.pullRequest?.branch).toBe('factory/test');
    expect(result.pullRequest?.baseBranch).toBe('main');
    expect(result.pullRequest?.draft).toBeUndefined();
  });

  it('does not require a commit for REVIEW when specPullRequest is true', async () => {
    writeFileSync(join(workspace, 'factory.config.json'), JSON.stringify({ specPullRequest: true }));
    git(workspace, 'add', '-A');
    git(workspace, 'commit', '-m', 'chore: enable spec pull requests');
    writeScript('claude', [`printf '%s\\n' '{"type":"result","result":"Reviewed."}'`]);

    const result = await createCliHarness('claude-code', { config: config() }).run(
      stageContext(workspace, 'REVIEW'),
    );

    expect(result.status).toBe('SUCCEEDED');
    expect(result.commitSha).toBeUndefined();
    expect(result.pullRequest).toBeUndefined();
  });

  it('runs codex exec, maps the agent secret, and passes the work-item prompt', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'sk-env-openai-secret');
    vi.stubEnv('SESSION_SECRET', 'session-env-secret');
    writeScript('codex', [
      `printf '%s' "\${OPENAI_API_KEY-}" > ${out('secret.txt')}`,
      `printf '%s' "\${SESSION_SECRET-}" > ${out('session.txt')}`,
      `echo "$1" > ${out('arg1.txt')}`,
      `echo "$2" > ${out('prompt.txt')}`,
      "printf 'export const added = 2;\\n' > added.txt",
      'git add -A',
      "git commit -m 'feat: add added.txt' >/dev/null",
      "printf 'Codex completed.\\n'",
    ]);

    const result = await createCliHarness('codex', { config: config() }).run(
      baseContext(workspace, { secrets: { 'My Agent': SECRET } }),
    );

    expect(result.status).toBe('SUCCEEDED');
    expect(result.summary).toBe('Codex completed.');
    expect(result.commitSha).toMatch(/^[0-9a-f]{40}$/);
    expect(readFileSync(out('secret.txt'), 'utf8')).toBe(SECRET);
    expect(readFileSync(out('session.txt'), 'utf8')).toBe('');
    expect(readFileSync(out('arg1.txt'), 'utf8').trim()).toBe('exec');
    expect(readFileSync(out('prompt.txt'), 'utf8')).toContain('Add src/added.ts');
    const diff = result.artifacts.find((artifact) => artifact.kind === 'DIFF');
    expect(diff?.content).toContain('added.txt');
  });

  it('fails a non-zero exit with the last 40 redacted stderr lines', async () => {
    writeScript('claude', [
      'i=1',
      'while [ "$i" -le 49 ]; do',
      '  echo "stderr-line-$i" >&2',
      '  i=$((i+1))',
      'done',
      `echo "stderr-line-50 \${ANTHROPIC_API_KEY}" >&2`,
      'exit 3',
    ]);

    const events: HarnessEvent[] = [];
    const result = await createCliHarness('claude-code', { config: config() }).run(
      baseContext(workspace, {
        secrets: { 'My Agent': SECRET },
        emit: async (event) => {
          events.push(event);
        },
      }),
    );

    expect(result.status).toBe('FAILED');
    expect(result.error).toContain('exited with code 3');
    expect(result.error).toContain('stderr-line-50');
    expect(result.error).toContain('stderr-line-11');
    expect(result.error).not.toContain('stderr-line-10');
    expect(result.error).toContain('***');
    expect(result.error).not.toContain(SECRET);
    expect(JSON.stringify(events)).not.toContain(SECRET);
    const log = result.artifacts.find((artifact) => artifact.kind === 'LOG');
    expect(log?.content).toContain('stderr-line-50');
    expect(log?.content).not.toContain(SECRET);
  });

  it('kills the child process when the run signal aborts', async () => {
    const pidFile = out('pid.txt');
    const finishedFile = out('finished.txt');
    writeScript('claude', [`echo $$ > ${pidFile}`, 'sleep 5', `echo done > ${finishedFile}`]);

    const controller = new AbortController();
    const promise = createCliHarness('claude-code', { config: config() }).run(
      baseContext(workspace, { signal: controller.signal }),
    );
    await waitFor(() => existsSync(pidFile));
    controller.abort();
    const result = await promise;

    expect(result.status).toBe('FAILED');
    expect(result.error).toContain('aborted');
    const pid = Number(readFileSync(pidFile, 'utf8').trim());
    await waitFor(() => !isAlive(pid));
    expect(isAlive(pid)).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(existsSync(finishedFile)).toBe(false);
  });

  it('fails an IMPLEMENT run that does not commit', async () => {
    writeScript('claude', [`printf '%s\\n' '{"type":"result","result":"Nothing to do."}'`]);

    const result = await createCliHarness('claude-code', { config: config() }).run(
      baseContext(workspace),
    );

    expect(result.status).toBe('FAILED');
    expect(result.error).toContain('without committing');
    expect(result.artifacts.some((artifact) => artifact.kind === 'LOG')).toBe(true);
    expect(result.artifacts.some((artifact) => artifact.kind === 'DIFF')).toBe(false);
  });

  it('refuses a TRIAGE run before spawning the CLI', async () => {
    const pidFile = out('triage-pid.txt');
    writeScript('claude', [
      `echo $$ > ${pidFile}`,
      `printf '%s\\n' '{"type":"result","result":"Triage complete."}'`,
    ]);

    const result = await createCliHarness('claude-code', { config: config() }).run(
      stageContext(workspace, 'TRIAGE'),
    );

    expect(result.status).toBe('FAILED');
    expect(result.error).toContain('TRIAGE');
    expect(existsSync(pidFile)).toBe(false);
  });

  it('refuses a read-only run before spawning the CLI', async () => {
    const pidFile = out('readonly-pid.txt');
    writeScript('claude', [
      `echo $$ > ${pidFile}`,
      `printf '%s\\n' '{"type":"result","result":"Read-only complete."}'`,
    ]);

    const result = await createCliHarness('claude-code', { config: config() }).run(
      baseContext(workspace, { allowCommands: false }),
    );

    expect(result.status).toBe('FAILED');
    expect(result.error).toContain('ALLOW_AGENT_COMMANDS');
    expect(existsSync(pidFile)).toBe(false);
  });

  it('does not return a pull request for a non-IMPLEMENT run', async () => {
    writeScript('claude', [
      "printf 'export const added = 3;\\n' > added.txt",
      'git add -A',
      "git commit -m 'feat: add added.txt' >/dev/null",
      `printf '%s\\n' '{"type":"result","result":"Review complete."}'`,
    ]);

    const result = await createCliHarness('claude-code', { config: config() }).run(
      stageContext(workspace, 'REVIEW'),
    );

    expect(result.status).toBe('SUCCEEDED');
    expect(result.commitSha).toMatch(/^[0-9a-f]{40}$/);
    expect(result.pullRequest).toBeUndefined();
    expect(result.artifacts.some((artifact) => artifact.kind === 'DIFF')).toBe(true);
  });

  it('does not return a pull request on the base branch', async () => {
    git(workspace, 'checkout', 'main');
    writeScript('claude', [
      "printf 'export const added = 4;\\n' > added.txt",
      'git add -A',
      "git commit -m 'feat: add added.txt' >/dev/null",
      `printf '%s\\n' '{"type":"result","result":"Review complete."}'`,
    ]);

    const result = await createCliHarness('claude-code', { config: config() }).run(
      stageContext(workspace, 'REVIEW'),
    );

    expect(result.status).toBe('SUCCEEDED');
    expect(result.commitSha).toMatch(/^[0-9a-f]{40}$/);
    expect(result.pullRequest).toBeUndefined();
  });

  it('fails a non-IMPLEMENT run with an empty final message', async () => {
    writeScript('claude', ['exit 0']);

    const result = await createCliHarness('claude-code', { config: config() }).run(
      stageContext(workspace, 'REVIEW'),
    );

    expect(result.status).toBe('FAILED');
    expect(result.error).toContain('empty final message');
  });

  it('detects a commit when the repository had no prior HEAD', async () => {
    const empty = join(root, 'empty-repo');
    mkdirSync(empty);
    git(empty, 'init', '-b', 'factory/empty');
    writeScript('claude', [
      "printf 'export const added = 5;\\n' > added.txt",
      'git add -A',
      "git commit -m 'feat: add added.txt' >/dev/null",
      `printf '%s\\n' '{"type":"result","result":"Review complete."}'`,
    ]);

    const result = await createCliHarness('claude-code', { config: config() }).run(
      stageContext(empty, 'REVIEW'),
    );

    expect(result.status).toBe('SUCCEEDED');
    expect(result.commitSha).toMatch(/^[0-9a-f]{40}$/);
  });

  it('settles a spawn failure without waiting for a close event', async () => {
    const file = join(binDir, 'claude');
    writeFileSync(file, '#!/nonexistent/interpreter\n');
    chmodSync(file, 0o755);

    const result = await createCliHarness('claude-code', { config: config() }).run(
      baseContext(workspace),
    );

    expect(result.status).toBe('FAILED');
    expect(result.error).toContain('could not be started');
  });

  it('fails when the CLI exceeds the run time limit', async () => {
    writeScript('claude', ['sleep 2']);

    const result = await createCliHarness('claude-code', {
      config: config(),
      maxDurationMs: 50,
    }).run(baseContext(workspace));

    expect(result.status).toBe('FAILED');
    expect(result.error).toContain('time limit');
  });
});
