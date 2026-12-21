import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DemoHarness } from '../../src/core/harness/demo';
import { decideForeman } from '../../src/core/harness/demo/foreman';
import { implement } from '../../src/core/harness/demo/implement';
import { readBaseFactoryConfig, review } from '../../src/core/harness/demo/review';
import { spec } from '../../src/core/harness/demo/spec';
import { triage } from '../../src/core/harness/demo/triage';
import { chromiumAvailable, verify } from '../../src/core/harness/demo/verify';
import { getHarness, isHarnessAvailable } from '../../src/core/harness/registry';
import * as probe from '../../src/core/live/probe';
import { loadConfig } from '../../src/shared/config';
import type { Finding, HarnessContext, HarnessEvent } from '../../src/core/harness/types';
import type { RunStage } from '../../src/shared/types';
import { createWorktree } from '../../src/core/git';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

function commitAll(cwd: string, message: string): void {
  execFileSync('git', ['add', '-A'], { cwd });
  execFileSync(
    'git',
    ['-c', 'user.name=T', '-c', 'user.email=t@t', 'commit', '-m', message],
    { cwd },
  );
}

/** REVIEW reads its config from the base ref, so tests configure `repo`'s `main`. */
function commitBaseConfig(repo: string, config: Record<string, unknown>): void {
  writeFileSync(join(repo, 'factory.config.json'), JSON.stringify(config));
  commitAll(repo, 'base factory config');
}

async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const server = createServer();
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

interface ContextOptions {
  stage?: RunStage;
  events?: HarnessEvent[];
  overrides?: Partial<HarnessContext>;
}

function baseContext(
  workspace: string,
  prompt: string,
  options: ContextOptions = {},
): HarnessContext {
  const now = new Date().toISOString();
  const base: HarnessContext = {
    run: {
      id: 'run_1',
      uid: 'run-1',
      factoryId: 'fac_1',
      workItemId: 'wi_1',
      parentRunId: null,
      agentId: 'agt_1',
      title: 't',
      prompt,
      stage: options.stage ?? 'IMPLEMENT',
      status: 'INPROGRESS',
      source: 'MANUAL',
      createdByUserId: null,
      harness: 'demo',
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
      queuedAt: now,
      cancelRequested: false,
      timeoutAt: null,
      startedAt: now,
      finishedAt: null,
      metadata: {},
      createdAt: now,
      updatedAt: now,
    },
    workItem: {
      id: 'wi_1',
      uid: 'abcdef12-0000-4000-8000-000000000000',
      factoryId: 'fac_1',
      factoryUid: 'factory-1',
      factoryName: 'Payments',
      title: 'Add a refund note',
      prompt,
      stage: 'IMPLEMENT',
      status: 'ACTIVE',
      checkpoint: 'NONE',
      priority: 'MEDIUM',
      requesterUserId: 'usr_1',
      labels: [],
      revisionCount: 0,
      createdAt: now,
      updatedAt: now,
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
      harness: 'demo',
      authSecretId: null,
      runnerId: null,
      runnerName: null,
      environmentId: null,
      environmentName: null,
      enabled: true,
      isDefault: false,
      settings: {},
      metadata: {},
      createdAt: now,
      updatedAt: now,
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
        createdAt: now,
      },
    ],
    workspace,
    instructions: '',
    skills: [],
    secrets: {},
    allowCommands: true,
    hasVerifyAgent: false,
    demoSpeed: 0,
    signal: new AbortController().signal,
    emit: async (event) => {
      options.events?.push(event);
    },
  };
  return { ...base, ...options.overrides };
}

describe('demo harness', () => {
  let root: string;
  let repo: string;
  let workspace: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'demo-harness-'));
    repo = join(root, 'repo');
    mkdirSync(repo, { recursive: true });
    git(repo, 'init', '-b', 'main');
    git(repo, 'config', 'user.email', 'test@example.com');
    git(repo, 'config', 'user.name', 'Test');
    writeFileSync(
      join(repo, 'factory.config.json'),
      JSON.stringify({ testCommand: 'node -e "process.exit(0)"' }),
    );
    writeFileSync(join(repo, 'README.md'), '# Payments API\n\nHandles refunds and invoices.\n');
    mkdirSync(join(repo, 'src'), { recursive: true });
    writeFileSync(join(repo, 'src/refunds.ts'), 'export const refund = () => {};\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-m', 'init');
    workspace = join(root, 'workspaces', 'run_1');
    createWorktree(repo, workspace, 'factory/abcdef12-demo', 'main');
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('registry returns the demo harness and reports live harnesses unavailable', async () => {
    const demo = getHarness('demo');
    expect(await demo.isAvailable()).toEqual({ available: true });
    const openai = getHarness('openai', { liveMode: false });
    const availability = await openai.isAvailable();
    expect(availability.available).toBe(false);
    expect(availability.reason).toBeTruthy();
  });

  it('returns the real live harnesses when live mode is on', () => {
    expect(getHarness('openai', { liveMode: true })).toMatchObject({
      id: 'openai',
      label: 'OpenAI-compatible',
    });
    expect(getHarness('anthropic', { liveMode: true })).toMatchObject({
      id: 'anthropic',
      label: 'Anthropic',
    });
    expect(getHarness('claude-code', { liveMode: true })).toMatchObject({
      id: 'claude-code',
      label: 'Claude Code',
    });
    expect(getHarness('codex', { liveMode: true })).toMatchObject({
      id: 'codex',
      label: 'Codex',
    });
  });

  it('normalizes the definition aliases before resolving', () => {
    expect(getHarness('claude', { liveMode: true })).toMatchObject({ id: 'claude-code' });
    expect(getHarness('oz', { liveMode: true })).toBeInstanceOf(DemoHarness);
    expect(getHarness('oz', { liveMode: false })).toBeInstanceOf(DemoHarness);
  });

  it('does not treat inherited object names as live harness ids', async () => {
    for (const id of ['constructor', 'toString', '__proto__']) {
      const harness = getHarness(id, { liveMode: true });
      expect(harness).toBeDefined();
      await expect(harness.isAvailable()).resolves.toMatchObject({ available: false });
      expect(isHarnessAvailable(id, { config: { liveMode: true } })).toBe(false);
    }
  });

  it('reaches the real harness the probe reports available', async () => {
    const config = loadConfig({
      LIVE_MODE: 'true',
      OPENAI_API_KEY: 'sk-test',
      OPENAI_MODEL: 'gpt-test',
      DATABASE_URL: `file:${join(root, 'config.db')}`,
    });
    const harness = getHarness('openai', { config });
    expect(harness.id).toBe('openai');
    await expect(harness.isAvailable()).resolves.toEqual({ available: true });
    expect(isHarnessAvailable('openai', { config, isOnPath: () => false })).toBe(true);
  });

  it('keeps the stub, the 501, and the probe off when live mode is off', async () => {
    const probeSpy = vi.spyOn(probe, 'probeHarnessSync');
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    for (const id of ['openai', 'anthropic', 'openhands', 'claude-code', 'codex'] as const) {
      const harness = getHarness(id, { liveMode: false });
      await expect(harness.isAvailable()).resolves.toMatchObject({ available: false });
      await expect(harness.run({} as HarnessContext)).rejects.toMatchObject({
        code: 'operation_not_supported',
        statusCode: 501,
      });
    }
    expect(probeSpy).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('delegates availability to the credential probe', () => {
    const config = { liveMode: true, openaiApiKey: 'sk-test', anthropicApiKey: undefined };
    expect(isHarnessAvailable('demo', { config, isOnPath: () => false })).toBe(true);
    expect(isHarnessAvailable('oz', { config, isOnPath: () => false })).toBe(true);
    expect(isHarnessAvailable('openai', { config, isOnPath: () => false })).toBe(true);
    expect(isHarnessAvailable('anthropic', { config, isOnPath: () => false })).toBe(false);
    expect(
      isHarnessAvailable('claude-code', { config, isOnPath: (binary) => binary === 'claude' }),
    ).toBe(true);
    expect(
      isHarnessAvailable('claude', { config, isOnPath: (binary) => binary === 'claude' }),
    ).toBe(true);
    expect(isHarnessAvailable('codex', { config, isOnPath: () => false })).toBe(false);
    expect(isHarnessAvailable('unknown', { config, isOnPath: () => false })).toBe(false);
  });

  it('reports every live id unavailable while live mode is off, without probing', () => {
    const probeSpy = vi.spyOn(probe, 'probeHarnessSync');
    const config = { liveMode: false, openaiApiKey: 'sk-test', anthropicApiKey: 'sk-ant-test' };
    for (const id of ['openai', 'anthropic', 'openhands', 'claude-code', 'codex'] as const) {
      expect(isHarnessAvailable(id, { config, isOnPath: () => true })).toBe(false);
    }
    expect(probeSpy).not.toHaveBeenCalled();
  });

  it('foreman classifies prompts deterministically', () => {
    const dispatch = decideForeman({
      prompt: 'Fix src/refunds.ts rounding',
      specApproval: 'required',
      hasVerifyAgent: false,
    });
    expect(dispatch.stage).toBe('IMPLEMENT');

    const specDecision = decideForeman({
      prompt:
        'Refactor the architecture to support a multi-repo migration and redesign the platform schema across services in a phased rollout plan that spans many weeks of work',
      specApproval: 'required',
      hasVerifyAgent: false,
    });
    expect(specDecision.stage).toBe('SPEC');

    const docs = decideForeman({
      prompt: 'Fix a typo in README',
      specApproval: 'auto',
      hasVerifyAgent: false,
    });
    expect(docs.specSkipped).toBe(true);
    expect(docs.stage).toBe('IMPLEMENT');
    // Review is never skipped.
    expect(docs.plan).toContain('review always runs');
  });

  it('C1: labels every event from every stage as the demo harness', async () => {
    const harness = new DemoHarness();

    const triageEvents: HarnessEvent[] = [];
    await harness.run(
      baseContext(workspace, 'Fix the refunds rounding bug in src/refunds.ts', {
        stage: 'TRIAGE',
        events: triageEvents,
      }),
    );
    expect(triageEvents.length).toBeGreaterThan(0);
    for (const event of triageEvents) {
      expect(event.payload?.harness).toBe('demo');
    }

    const implementEvents: HarnessEvent[] = [];
    await harness.run(
      baseContext(workspace, 'Fix the refunds rounding bug', {
        stage: 'IMPLEMENT',
        events: implementEvents,
      }),
    );
    expect(implementEvents.length).toBeGreaterThan(0);
    for (const event of implementEvents) {
      expect(event.payload?.harness).toBe('demo');
    }
  });

  it('C4: forces IMPLEMENT when specApproval is never', () => {
    const longArchitecture =
      'Refactor the architecture to support a multi-repo migration and redesign the platform schema across services in a phased rollout plan that spans many weeks of work';

    const never = decideForeman({
      prompt: longArchitecture,
      specApproval: 'never',
      hasVerifyAgent: false,
    });
    expect(never.stage).toBe('IMPLEMENT');

    const auto = decideForeman({
      prompt: 'Fix a typo in README',
      specApproval: 'auto',
      hasVerifyAgent: false,
    });
    expect(auto.stage).toBe('IMPLEMENT');
    expect(auto.specSkipped).toBe(true);

    const required = decideForeman({
      prompt: longArchitecture,
      specApproval: 'required',
      hasVerifyAgent: false,
    });
    expect(required.stage).toBe('SPEC');
  });

  it('C7: routes high complexity to spec and UI changes with a verifier to verify', () => {
    const complex = decideForeman({
      prompt: 'Fix src/refunds.ts rounding',
      specApproval: 'required',
      hasVerifyAgent: false,
      complexity: 'high',
    });
    expect(complex.stage).toBe('SPEC');

    const verifyDecision = decideForeman({
      prompt: 'Update the UI button layout on the screen',
      specApproval: 'required',
      hasVerifyAgent: true,
      complexity: 'low',
    });
    expect(verifyDecision.stage).toBe('VERIFY');
  });

  it('C7: the demo harness threads verify-agent and complexity into the foreman plan', async () => {
    const events: HarnessEvent[] = [];
    await new DemoHarness().run(
      baseContext(workspace, 'Update the UI button layout on the screen', {
        stage: 'TRIAGE',
        events,
        overrides: { hasVerifyAgent: true },
      }),
    );
    const plan = events.find((event) => event.type === 'plan');
    expect(plan).toBeDefined();
    expect(String(plan!.title)).toContain('verification child run');
    expect(String(plan!.title)).toContain('complexity');
  });

  it('triage writes a findings artifact with 2-4 files and a complexity estimate', async () => {
    const ctx = baseContext(workspace, 'Fix the refunds rounding bug in src/refunds.ts');
    const result = await triage(ctx);
    expect(result.status).toBe('SUCCEEDED');
    const findings = result.artifacts.find((artifact) => artifact.kind === 'FINDINGS');
    expect(findings).toBeDefined();
    const files = result.artifacts.flatMap((artifact) =>
      artifact.content.split('\n').filter((line) => line.startsWith('- `')),
    );
    expect(files.length).toBeGreaterThanOrEqual(2);
    expect(files.length).toBeLessThanOrEqual(4);
    expect(findings!.content).toMatch(/Complexity: \*\*(low|medium|high)\*\*/);
  });

  describe('spec validation', () => {
    function writePythonCli(): void {
      writeFileSync(
        join(workspace, 'factory.config.json'),
        JSON.stringify({ testCommand: 'python3 -m pytest -q' }),
      );
      mkdirSync(join(workspace, 'src/pm_pilot_todo'), { recursive: true });
      writeFileSync(
        join(workspace, 'src/pm_pilot_todo/cli.py'),
        'import argparse\n\n\ndef main():\n    parser = argparse.ArgumentParser()\n    parser.add_argument("--version")\n',
      );
      mkdirSync(join(workspace, 'tests'), { recursive: true });
      writeFileSync(
        join(workspace, 'tests/test_cli.py'),
        'def test_version():\n    assert True\n',
      );
      commitAll(workspace, 'python cli');
    }

    function specContent(result: { artifacts: { kind: string; content: string }[] }): string {
      return result.artifacts.find((artifact) => artifact.kind === 'SPEC')!.content;
    }

    it('names the configured command and the Python CLI source and test files', async () => {
      writePythonCli();
      const result = await spec(
        baseContext(workspace, 'Add a --version flag to the CLI', { stage: 'SPEC' }),
      );

      expect(result.status).toBe('SUCCEEDED');
      expect(result.error).toBeUndefined();
      expect(result.pullRequest).toBeUndefined();
      expect(result.commitSha).toBeUndefined();
      expect(existsSync(join(workspace, 'docs/factory'))).toBe(false);
      const content = specContent(result);
      expect(content).toContain('`python3 -m pytest -q` passes.');
      expect(content).toContain('src/pm_pilot_todo/cli.py');
      expect(content).toContain('tests/test_cli.py');
    });

    it('opens a spec PR only when specPullRequest is explicitly enabled', async () => {
      writePythonCli();
      writeFileSync(
        join(workspace, 'factory.config.json'),
        JSON.stringify({
          testCommand: 'python3 -m pytest -q',
          specPullRequest: true,
        }),
      );
      commitAll(workspace, 'enable spec pull requests');

      const result = await spec(
        baseContext(workspace, 'Add a --version flag to the CLI', { stage: 'SPEC' }),
      );

      expect(result.status).toBe('SUCCEEDED');
      expect(result.pullRequest).toBeDefined();
      expect(result.commitSha).toMatch(/^[0-9a-f]{40}$/);
      expect(existsSync(join(workspace, 'docs/factory'))).toBe(true);
    });

    it('is BLOCKED and states no test command is configured', async () => {
      writePythonCli();
      writeFileSync(
        join(workspace, 'factory.config.json'),
        JSON.stringify({ testCommand: '  ', specPullRequest: true }),
      );
      commitAll(workspace, 'blank test command');

      const result = await spec(
        baseContext(workspace, 'Add a --version flag to the CLI', { stage: 'SPEC' }),
      );

      expect(result.status).toBe('BLOCKED');
      expect(result.error).toMatch(/No test command is configured/);
      expect(result.pullRequest).toBeUndefined();
      expect(result.commitSha).toBeUndefined();
      expect(existsSync(join(workspace, 'docs/factory'))).toBe(false);
      const content = specContent(result);
      expect(content).not.toContain('The configured test command passes');
      expect(content).toContain('No test command is configured');
    });

    it('is BLOCKED when the workspace has no matching code files', async () => {
      git(workspace, 'rm', 'README.md', 'src/refunds.ts');
      commitAll(workspace, 'docs and config only');

      const result = await spec(
        baseContext(workspace, 'Document the refunds workflow', { stage: 'SPEC' }),
      );

      expect(result.status).toBe('BLOCKED');
      expect(result.error).toMatch(/No matching code files/);
      expect(result.pullRequest).toBeUndefined();
      expect(specContent(result)).toContain('None — no matching code file');
    });

    it('is BLOCKED when a CLI prompt only matches docs and config', async () => {
      git(workspace, 'rm', 'src/refunds.ts');
      writeFileSync(join(workspace, 'README.md'), '# Payments CLI\n\nRun the CLI commands.\n');
      commitAll(workspace, 'cli docs only');

      const result = await spec(
        baseContext(workspace, 'Improve the CLI commands in the README', { stage: 'SPEC' }),
      );

      expect(result.status).toBe('BLOCKED');
      expect(result.error).toMatch(/CLI source or test file/);
      expect(result.error).toMatch(/cannot be determined/);
      expect(result.pullRequest).toBeUndefined();
      expect(specContent(result)).toContain('cannot be determined');
    });

    it('does not treat a feature flag as a CLI change', async () => {
      const result = await spec(
        baseContext(workspace, 'Add a feature flag to the refunds flow', { stage: 'SPEC' }),
      );

      expect(result.status).toBe('SUCCEEDED');
      expect(result.error).toBeUndefined();
      expect(specContent(result)).toContain('src/refunds.ts');
    });
  });

  it('implement commits a change and returns a commit sha', async () => {
    const ctx = baseContext(workspace, 'Fix the refunds rounding bug');
    const result = await implement(ctx);
    expect(result.status).toBe('SUCCEEDED');
    expect(result.commitSha).toMatch(/^[0-9a-f]{40}$/);
    expect(result.branch).toBeTruthy();
  });

  it('C3: implement is read-only and reports the limitation when commands are disabled', async () => {
    const before = git(workspace, 'rev-parse', 'HEAD').trim();
    const ctx = baseContext(workspace, 'Fix the refunds rounding bug', {
      overrides: { allowCommands: false },
    });
    const result = await implement(ctx);
    expect(result.status).toBe('BLOCKED');
    expect(git(workspace, 'rev-parse', 'HEAD').trim()).toBe(before);
    expect(git(workspace, 'status', '--porcelain').trim()).toBe('');
    expect(`${result.summary} ${result.error ?? ''}`.toLowerCase()).toMatch(
      /read-only|disabled|limitation/,
    );
  });

  it('C6: the bug plan targets a code file and writes a non-tautological regression test', async () => {
    const ctx = baseContext(workspace, 'Fix bug');
    const result = await implement(ctx);
    expect(result.status).toBe('SUCCEEDED');

    const changed = git(workspace, 'diff', '--name-only', 'main')
      .trim()
      .split('\n')
      .filter(Boolean);
    const codePattern = /\.(ts|tsx|js|jsx|mjs|cjs)$/;
    expect(changed.some((path) => codePattern.test(path) && !path.startsWith('tests/'))).toBe(true);
    expect(changed).not.toContain('README.md');

    const testFile = changed.find((path) => path.startsWith('tests/') && path.endsWith('.test.ts'));
    expect(testFile).toBeDefined();
    const content = readFileSync(join(workspace, testFile!), 'utf8');
    expect(content).not.toContain('expect(true).toBe(true)');
    expect(content).toMatch(/expect\(.+\)\.toContain\(/);
  });

  /**
   * The fixture repos run `node --test`, so a generated vitest test fails on an
   * unresolvable import. The generated test must use the runner the repo's own
   * test command uses.
   */
  it('writes a node:test regression when the repo test command is node --test', async () => {
    writeFileSync(
      join(workspace, 'factory.config.json'),
      JSON.stringify({ testCommand: 'node --test' }),
    );
    execFileSync('git', ['add', '-A'], { cwd: workspace });
    execFileSync(
      'git',
      ['-c', 'user.name=T', '-c', 'user.email=t@t', 'commit', '-m', 'use node --test'],
      { cwd: workspace },
    );

    const ctx = baseContext(workspace, 'Fix the refunds rounding bug');
    const result = await implement(ctx);
    expect(result.status).toBe('SUCCEEDED');

    const testFile = git(workspace, 'diff', '--name-only', 'main')
      .trim()
      .split('\n')
      .find((path) => path.startsWith('tests/') && path.endsWith('.test.ts'));
    expect(testFile).toBeDefined();
    const content = readFileSync(join(workspace, testFile!), 'utf8');
    expect(content).toContain("from 'node:test'");
    expect(content).not.toContain('vitest');

    // The generated test actually passes under the repo's runner.
    const run = execFileSync('node', ['--test'], { cwd: workspace, encoding: 'utf8' });
    expect(run).toContain('fail 0');
  });

  it('review blocks a source change with no test change', async () => {
    // A source-only change with no test file is blocking.
    writeFileSync(join(workspace, 'src/refunds.ts'), 'export const refund = () => 42;\n');
    execFileSync('git', ['add', '-A'], { cwd: workspace });
    execFileSync(
      'git',
      ['-c', 'user.name=T', '-c', 'user.email=t@t', 'commit', '-m', 'source only'],
      { cwd: workspace },
    );
    const ctx = baseContext(workspace, 'Fix the refunds rounding bug');
    const result = await review(ctx);
    expect(result.status).toBe('BLOCKED');
  });

  it('review is advisory when a test accompanies the change', async () => {
    writeFileSync(join(workspace, 'src/refunds.ts'), 'export const refund = () => 42;\n');
    mkdirSync(join(workspace, 'tests'), { recursive: true });
    writeFileSync(join(workspace, 'tests/refunds.test.ts'), 'export {};\n');
    execFileSync('git', ['add', '-A'], { cwd: workspace });
    execFileSync(
      'git',
      ['-c', 'user.name=T', '-c', 'user.email=t@t', 'commit', '-m', 'source and test'],
      { cwd: workspace },
    );
    const ctx = baseContext(workspace, 'Fix the refunds rounding bug');
    const result = await review(ctx);
    expect(result.status).toBe('SUCCEEDED');
  });

  it('C5: review reports the real new-file line number from the diff hunk', async () => {
    writeFileSync(
      join(workspace, 'src/refunds.ts'),
      'export const refund = () => {};\n// TODO: fix rounding\n',
    );
    mkdirSync(join(workspace, 'tests'), { recursive: true });
    writeFileSync(join(workspace, 'tests/refunds.test.ts'), 'export {};\n');
    execFileSync('git', ['add', '-A'], { cwd: workspace });
    execFileSync(
      'git',
      ['-c', 'user.name=T', '-c', 'user.email=t@t', 'commit', '-m', 'todo line'],
      { cwd: workspace },
    );
    const events: HarnessEvent[] = [];
    const ctx = baseContext(workspace, 'Fix the refunds rounding bug', { events });
    await review(ctx);
    const reviewEvent = events.find((event) => event.type === 'review');
    expect(reviewEvent).toBeDefined();
    const findings = (reviewEvent!.payload!.findings ?? []) as Finding[];
    const todo = findings.find((finding) => finding.message.includes('Unresolved marker'));
    expect(todo).toBeDefined();
    expect(todo!.line).toBe(2);
  });

  it('review is BLOCKED with a blocking finding when no test command is configured', async () => {
    execFileSync('git', ['rm', 'factory.config.json'], { cwd: repo });
    commitAll(repo, 'no base test command');
    writeFileSync(join(workspace, 'src/refunds.ts'), 'export const refund = () => 42;\n');
    mkdirSync(join(workspace, 'tests'), { recursive: true });
    writeFileSync(join(workspace, 'tests/refunds.test.ts'), 'export {};\n');
    commitAll(workspace, 'no test command');

    const events: HarnessEvent[] = [];
    const ctx = baseContext(workspace, 'Fix the refunds rounding bug', { events });
    const result = await review(ctx);

    expect(result.status).toBe('BLOCKED');
    expect(result.error).toBe('blocking review findings');
    const findings = (events.find((event) => event.type === 'review')!.payload!
      .findings ?? []) as Finding[];
    expect(findings).toContainEqual(
      expect.objectContaining({
        severity: 'blocking',
        message: expect.stringContaining('Verification was not possible'),
      }),
    );
    const report = result.artifacts.find((artifact) => artifact.kind === 'REVIEW')!;
    expect(report.content).toContain('Verification was not possible');
    expect(report.content).not.toContain('- None.');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT')!;
    expect(testOutput.content).toContain('No test command configured.');
  });

  it('review runs the configured test command and retains the command and output', async () => {
    const testCommand = 'node -e "console.log(\'REVIEW-TESTS-OK\')"';
    commitBaseConfig(repo, { testCommand });
    writeFileSync(join(workspace, 'src/refunds.ts'), 'export const refund = () => 42;\n');
    mkdirSync(join(workspace, 'tests'), { recursive: true });
    writeFileSync(join(workspace, 'tests/refunds.test.ts'), 'export {};\n');
    commitAll(workspace, 'configured passing test command');

    const result = await review(baseContext(workspace, 'Fix the refunds rounding bug'));
    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT')!;
    expect(testOutput.content).toContain(`$ ${testCommand}`);
    expect(testOutput.content).toContain('REVIEW-TESTS-OK');
  });

  it('review is BLOCKED when the configured test command fails', async () => {
    const testCommand = 'node -e "console.error(\'REVIEW-TESTS-BOOM\'); process.exit(1)"';
    commitBaseConfig(repo, { testCommand });
    writeFileSync(join(workspace, 'src/refunds.ts'), 'export const refund = () => 42;\n');
    mkdirSync(join(workspace, 'tests'), { recursive: true });
    writeFileSync(join(workspace, 'tests/refunds.test.ts'), 'export {};\n');
    commitAll(workspace, 'configured failing test command');

    const events: HarnessEvent[] = [];
    const result = await review(
      baseContext(workspace, 'Fix the refunds rounding bug', { events }),
    );
    expect(result.status).toBe('BLOCKED');
    const findings = (events.find((event) => event.type === 'review')!.payload!
      .findings ?? []) as Finding[];
    expect(findings).toContainEqual(
      expect.objectContaining({
        severity: 'blocking',
        message: 'The configured test command failed.',
      }),
    );
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT')!;
    expect(testOutput.content).toContain(`$ ${testCommand}`);
    expect(testOutput.content).toContain('REVIEW-TESTS-BOOM');
  });

  it('review is BLOCKED and runs nothing when commands are disallowed', async () => {
    const testCommand = 'node -e "require(\'fs\').writeFileSync(\'ran.txt\', \'1\')"';
    commitBaseConfig(repo, { testCommand });
    writeFileSync(join(workspace, 'src/refunds.ts'), 'export const refund = () => 42;\n');
    mkdirSync(join(workspace, 'tests'), { recursive: true });
    writeFileSync(join(workspace, 'tests/refunds.test.ts'), 'export {};\n');
    commitAll(workspace, 'commands disallowed');

    const ctx = baseContext(workspace, 'Fix the refunds rounding bug', {
      overrides: { allowCommands: false },
    });
    const result = await review(ctx);
    expect(result.status).toBe('BLOCKED');
    expect(result.summary).toContain('blocking');
    expect(existsSync(join(workspace, 'ran.txt'))).toBe(false);
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT')!;
    expect(testOutput.content).toContain('Verification not run');
    expect(testOutput.content).toContain(testCommand);
  });

  it('review treats a Python source change without a Python test change as blocking', async () => {
    writeFileSync(join(workspace, 'app.py'), 'def refund():\n    return 42\n');
    commitAll(workspace, 'python source only');

    const events: HarnessEvent[] = [];
    const result = await review(baseContext(workspace, 'Fix the refund bug', { events }));
    expect(result.status).toBe('BLOCKED');
    const findings = (events.find((event) => event.type === 'review')!.payload!
      .findings ?? []) as Finding[];
    expect(findings).toContainEqual(
      expect.objectContaining({
        path: 'app.py',
        severity: 'blocking',
        message: 'Source file changed without a corresponding test change.',
      }),
    );
  });

  it.each([
    ['tests/test_app.py', 'tests/**/*.py'],
    ['pkg/test_app.py', 'test_*.py'],
    ['pkg/app_test.py', '*_test.py'],
  ])('review accepts %s as a Python test change (%s)', async (testPath) => {
    writeFileSync(join(workspace, 'app.py'), 'def refund():\n    return 42\n');
    mkdirSync(dirname(join(workspace, testPath)), { recursive: true });
    writeFileSync(join(workspace, testPath), 'def test_refund():\n    assert True\n');
    commitAll(workspace, `python source and ${testPath}`);

    const result = await review(baseContext(workspace, 'Fix the refund bug'));
    expect(result.status).toBe('SUCCEEDED');
  });

  it('review reads the test command from the base ref, not the branch', async () => {
    commitBaseConfig(repo, {
      testCommand: 'node -e "console.log(\'BASE-REVIEW-MARKER\')"',
    });

    writeFileSync(
      join(workspace, 'factory.config.json'),
      JSON.stringify({ testCommand: 'node -e "console.log(\'BRANCH-REVIEW-MARKER\')"' }),
    );
    writeFileSync(join(workspace, 'src/refunds.ts'), 'export const refund = () => 42;\n');
    mkdirSync(join(workspace, 'tests'), { recursive: true });
    writeFileSync(join(workspace, 'tests/refunds.test.ts'), 'export {};\n');
    commitAll(workspace, 'branch changes the test command');

    const result = await review(baseContext(workspace, 'Fix the refunds rounding bug'));
    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT')!;
    expect(testOutput.content).toContain('BASE-REVIEW-MARKER');
    expect(testOutput.content).not.toContain('BRANCH-REVIEW-MARKER');
  });

  it('review is BLOCKED when the branch adds a test command the base does not have', async () => {
    execFileSync('git', ['rm', 'factory.config.json'], { cwd: repo });
    commitAll(repo, 'remove base test command');

    writeFileSync(
      join(workspace, 'factory.config.json'),
      JSON.stringify({ testCommand: 'node -e "console.log(\'BRANCH-REVIEW-MARKER\')"' }),
    );
    writeFileSync(join(workspace, 'src/refunds.ts'), 'export const refund = () => 42;\n');
    mkdirSync(join(workspace, 'tests'), { recursive: true });
    writeFileSync(join(workspace, 'tests/refunds.test.ts'), 'export {};\n');
    commitAll(workspace, 'branch adds a test command');

    const result = await review(baseContext(workspace, 'Fix the refunds rounding bug'));
    expect(result.status).toBe('BLOCKED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT')!;
    expect(testOutput.content).toContain('No test command configured.');
    expect(testOutput.content).not.toContain('BRANCH-REVIEW-MARKER');
    const report = result.artifacts.find((artifact) => artifact.kind === 'REVIEW')!;
    expect(report.content).toContain('Verification was not possible');
  });

  it('review is BLOCKED when the branch changes the configured test entrypoint', async () => {
    writeFileSync(
      join(repo, 'package.json'),
      JSON.stringify({ scripts: { test: 'node -e "console.log(\'BASE-ENTRY\')"' } }),
    );
    commitBaseConfig(repo, { testCommand: 'npm test' });

    writeFileSync(
      join(workspace, 'package.json'),
      JSON.stringify({ scripts: { test: 'node -e "console.log(\'BRANCH-ENTRY\')"' } }),
    );
    writeFileSync(join(workspace, 'src/refunds.ts'), 'export const refund = () => 42;\n');
    mkdirSync(join(workspace, 'tests'), { recursive: true });
    writeFileSync(join(workspace, 'tests/refunds.test.ts'), 'export {};\n');
    commitAll(workspace, 'branch changes the test entrypoint');

    const events: HarnessEvent[] = [];
    const result = await review(
      baseContext(workspace, 'Fix the refunds rounding bug', { events }),
    );
    expect(result.status).toBe('BLOCKED');
    const findings = (events.find((event) => event.type === 'review')!.payload!
      .findings ?? []) as Finding[];
    expect(findings).toContainEqual(
      expect.objectContaining({
        path: 'package.json',
        severity: 'blocking',
        message: expect.stringContaining('test entrypoint'),
      }),
    );
    const report = result.artifacts.find((artifact) => artifact.kind === 'REVIEW')!;
    expect(report.content).toContain('test entrypoint');
  });

  it('does not treat package.json as an entrypoint for a non-npm test command', async () => {
    writeFileSync(join(workspace, 'package.json'), JSON.stringify({ scripts: { test: 'true' } }));
    writeFileSync(join(workspace, 'src/refunds.ts'), 'export const refund = () => 42;\n');
    mkdirSync(join(workspace, 'tests'), { recursive: true });
    writeFileSync(join(workspace, 'tests/refunds.test.ts'), 'export {};\n');
    commitAll(workspace, 'branch changes package.json only');

    const result = await review(baseContext(workspace, 'Fix the refunds rounding bug'));
    expect(result.status).toBe('SUCCEEDED');
  });

  it('readBaseFactoryConfig reports an absent base config as missing', () => {
    execFileSync('git', ['rm', 'factory.config.json'], { cwd: repo });
    commitAll(repo, 'remove the base config');
    expect(readBaseFactoryConfig(workspace, 'main')).toEqual({ kind: 'missing' });
  });

  it('readBaseFactoryConfig reports a bad base ref as a git read failure', () => {
    expect(readBaseFactoryConfig(workspace, 'no-such-ref').kind).toBe('error');
  });

  it('readBaseFactoryConfig reports a buffer overflow as a git read failure', () => {
    // A buffer smaller than the config body makes the bounded read fail.
    expect(readBaseFactoryConfig(workspace, 'main', { maxBuffer: 16 }).kind).toBe('error');
  });

  it('readBaseFactoryConfig returns the parsed base config when the file exists', () => {
    expect(readBaseFactoryConfig(workspace, 'main')).toEqual({
      kind: 'ok',
      config: { testCommand: 'node -e "process.exit(0)"' },
    });
  });

  it('review reports a git read failure as a verification failure, not a missing config', async () => {
    // The base config exceeds the bounded `git show` buffer, so the read fails.
    writeFileSync(
      join(repo, 'factory.config.json'),
      JSON.stringify({
        testCommand: 'node -e "process.exit(0)"',
        padding: 'x'.repeat(2 * 1024 * 1024),
      }),
    );
    commitAll(repo, 'oversized base config');
    writeFileSync(join(workspace, 'src/refunds.ts'), 'export const refund = () => 42;\n');
    mkdirSync(join(workspace, 'tests'), { recursive: true });
    writeFileSync(join(workspace, 'tests/refunds.test.ts'), 'export {};\n');
    commitAll(workspace, 'branch change over an unreadable base config');

    const events: HarnessEvent[] = [];
    const result = await review(
      baseContext(workspace, 'Fix the refunds rounding bug', { events }),
    );

    expect(result.status).toBe('BLOCKED');
    const findings = (events.find((event) => event.type === 'review')!.payload!
      .findings ?? []) as Finding[];
    expect(findings).toContainEqual(
      expect.objectContaining({
        path: '(tests)',
        severity: 'blocking',
        message: expect.stringContaining('could not read the base'),
      }),
    );
    const report = result.artifacts.find((artifact) => artifact.kind === 'REVIEW')!;
    expect(report.content).toContain('could not be read');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT')!;
    expect(testOutput.content).toContain('could not read');
    expect(testOutput.content).not.toContain('No test command configured.');
  });

  it('review passes a branch that edits only test files and states the limit', async () => {
    // Only test files change: REVIEW runs the branch's own tests, so it cannot
    // tell an honest test from a weakened one, and the report must say so.
    mkdirSync(join(workspace, 'tests'), { recursive: true });
    writeFileSync(join(workspace, 'tests/refunds.test.ts'), 'export const x = 1;\n');
    commitAll(workspace, 'tests only');

    const result = await review(baseContext(workspace, 'Fix the refunds rounding bug'));

    expect(result.status).toBe('SUCCEEDED');
    const report = result.artifacts.find((artifact) => artifact.kind === 'REVIEW')!;
    expect(report.content).toContain('branch-controlled');
    expect(report.content).toContain('not that the tests are trustworthy');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT')!;
    expect(testOutput.content).toContain('$ node -e "process.exit(0)"');
  });

  it('verify reports BLOCKED when no start command is documented, never a pass', async () => {
    const ctx = baseContext(workspace, 'Add visual acceptance criteria');
    const result = await verify(ctx);
    // Either Chromium is missing or the start command is missing; both are BLOCKED.
    expect(result.status).toBe('BLOCKED');
    expect(result.error).toBe('verification unavailable');
  });

  it('C2: verify reports BLOCKED when no real Playwright drive can run', async () => {
    const port = await freePort();
    writeFileSync(
      join(workspace, 'factory.config.json'),
      JSON.stringify({
        testCommand: 'node -e "process.exit(0)"',
        startCommand: 'true',
        appUrl: `http://127.0.0.1:${port}/`,
        appStartTimeoutMs: 500,
      }),
    );
    const ctx = baseContext(workspace, 'Add visual acceptance criteria');
    const result = await verify(ctx);
    expect(result.status).toBe('BLOCKED');
    expect(result.error).toBe('verification unavailable');
  });

  const browserReady = chromiumAvailable().available;
  it.runIf(browserReady)(
    'C2: verify reports SUCCEEDED only after a real Playwright drive',
    async () => {
      const port = await freePort();
      writeFileSync(
        join(workspace, 'factory.config.json'),
        JSON.stringify({
          testCommand: 'node -e "process.exit(0)"',
          startCommand: `node -e "require('http').createServer((_q,s)=>{s.writeHead(200,{'content-type':'text/html'});s.end('<h1 id=ok>ok</h1>')}).listen(${port},'127.0.0.1')"`,
          appUrl: `http://127.0.0.1:${port}/`,
          verifySelector: '#ok',
          appStartTimeoutMs: 15000,
        }),
      );
      const ctx = baseContext(workspace, 'Add visual acceptance criteria');
      const result = await verify(ctx);
      expect(result.status).toBe('SUCCEEDED');
      expect(result.artifacts.some((artifact) => artifact.kind === 'SCREENSHOT')).toBe(true);
    },
    // The harness applies appStartTimeoutMs to the app boot, the navigation, and
    // the selector wait in turn, so the worst case is roughly three times that
    // plus a cold browser launch. The test budget has to cover the sum, or a
    // slow runner fails on the budget instead of on the behaviour.
    60_000,
  );
});
