import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { decideForeman } from '../../src/core/harness/demo/foreman';
import { implement } from '../../src/core/harness/demo/implement';
import { review } from '../../src/core/harness/demo/review';
import { triage } from '../../src/core/harness/demo/triage';
import { verify } from '../../src/core/harness/demo/verify';
import { getHarness } from '../../src/core/harness/registry';
import type { HarnessContext } from '../../src/core/harness/types';
import { createWorktree } from '../../src/core/git';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

function baseContext(workspace: string, prompt: string): HarnessContext {
  const now = new Date().toISOString();
  return {
    run: {
      id: 'run_1',
      uid: 'run-1',
      factoryId: 'fac_1',
      workItemId: 'wi_1',
      parentRunId: null,
      agentId: 'agt_1',
      title: 't',
      prompt,
      stage: 'IMPLEMENT',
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
    demoSpeed: 0,
    signal: new AbortController().signal,
    emit: async () => {},
  };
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
    const openai = getHarness('openai');
    const availability = await openai.isAvailable();
    expect(availability.available).toBe(false);
    expect(availability.reason).toBeTruthy();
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

  it('implement commits a change and returns a commit sha', async () => {
    const ctx = baseContext(workspace, 'Fix the refunds rounding bug');
    const result = await implement(ctx);
    expect(result.status).toBe('SUCCEEDED');
    expect(result.commitSha).toMatch(/^[0-9a-f]{40}$/);
    expect(result.branch).toBeTruthy();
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

  it('verify reports BLOCKED when no start command is documented, never a pass', async () => {
    const ctx = baseContext(workspace, 'Add visual acceptance criteria');
    const result = await verify(ctx);
    // Either Chromium is missing or the start command is missing; both are BLOCKED.
    expect(result.status).toBe('BLOCKED');
    expect(result.error).toBe('verification unavailable');
  });
});
