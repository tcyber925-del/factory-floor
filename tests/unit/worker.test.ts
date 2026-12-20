import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { createDb } from '../../src/db/client';
import { migrate } from '../../src/db/migrate';
import {
  artifacts,
  attentionItems,
  auditLog,
  pullRequests,
  runEvents,
  runs,
  specReviews,
} from '../../src/db/schema';
import { createWorkItem, transitionWorkItem } from '../../src/core/work-items';
import { enqueueRun } from '../../src/core/runs';
import {
  abortRun,
  dispatchNextRun,
  getWorkerStatus,
  runOnce,
  startWorker,
  stopWorker,
  whenWorkerIdle,
  type WorkerDeps,
} from '../../src/core/orchestrator/worker';
import { commitAll, createWorktree, removeWorktree } from '../../src/core/git';

import { branchNameFor, workspacePathFor } from '../../src/core/workspaces';
import { createArtifact } from '../../src/core/artifacts';
import { createSecret, revealSecret } from '../../src/core/secrets';
import { deriveKey } from '../../src/core/crypto';
import { createAttention, resolveAttention, undoAttention } from '../../src/core/attention';
import {
  answerQuestion,
  createQuestion,
  createSpecReview,
  hasApprovedSpec,
  resolveSpecReview,
} from '../../src/core/orchestrator/gates';
import { EventBus } from '../../src/server/events';
import { loadConfig } from '../../src/shared/config';
import type { Db } from '../../src/db/client';
import type { HarnessContext } from '../../src/core/harness/types';

// A live harness can return a PR for SPEC even when the factory has not opted
// in. Delegate to the real demo harness, then inject that PR so the worker's
// opt-in guard is exercised without a network call.
vi.mock('../../src/core/harness/registry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/core/harness/registry')>();
  return {
    ...actual,
    getHarness: (
      id: string | null | undefined,
      options?: Parameters<typeof actual.getHarness>[1],
    ) => {
      const real = actual.getHarness(id, options);
      if ((id ?? 'demo') !== 'demo') return real;
      return {
        id: real.id,
        label: real.label,
        isAvailable: () => real.isAvailable(),
        run: async (ctx: HarnessContext) => {
          const result = await real.run(ctx);
          if (ctx.run.stage === 'SPEC' && result.status === 'SUCCEEDED' && !result.pullRequest) {
            return {
              ...result,
              pullRequest: {
                title: 'Injected spec PR',
                body: 'Injected',
                branch: ctx.run.branch ?? 'factory/injected',
                baseBranch: ctx.run.baseBranch ?? 'main',
              },
            };
          }
          return result;
        },
      };
    },
  };
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

interface Fixture {
  sqlite: ReturnType<typeof createDb>['sqlite'];
  db: Db;
  events: EventBus;
  deps: WorkerDeps;
  dataDir: string;
  repoDir: string;
}

function fixture(): Fixture {
  const { sqlite, db } = createDb(':memory:');
  migrate(sqlite);
  const dataDir = mkdtempSync(join(tmpdir(), 'worker-'));
  const repoDir = join(dataDir, 'repos', 'payments');
  mkdirSync(repoDir, { recursive: true });
  git(repoDir, 'init', '-b', 'main');
  git(repoDir, 'config', 'user.email', 'test@example.com');
  git(repoDir, 'config', 'user.name', 'Test');
  writeFileSync(
    join(repoDir, 'factory.config.json'),
    JSON.stringify({ testCommand: 'node -e "process.exit(0)"' }),
  );
  writeFileSync(join(repoDir, 'README.md'), '# Payments\n\nRefund handling.\n');
  mkdirSync(join(repoDir, 'src'), { recursive: true });
  writeFileSync(join(repoDir, 'src/refunds.ts'), 'export const refund = () => {};\n');
  git(repoDir, 'add', '-A');
  git(repoDir, 'commit', '-m', 'init');

  sqlite
    .prepare(
      "insert into teams (id,name,slug,created_at) values ('team_demo','Acme','acme','2026-01-01T00:00:00.000Z')",
    )
    .run();
  sqlite
    .prepare(
      "insert into users (id,name,email,password_hash,avatar_color,created_at) values ('usr_1','Ada','ada@acme.dev','x','#000','2026-01-01T00:00:00.000Z')",
    )
    .run();
  sqlite
    .prepare(
      `insert into factories (id,uid,team_id,name,alias,settings,created_at,updated_at)
       values ('fac_1','factory-1','team_demo','Payments','payments','{"specApproval":"required"}','2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z')`,
    )
    .run();
  sqlite
    .prepare(
      `insert into repositories (id,factory_id,owner,name,code_forge,default_branch,local_path,is_primary,created_at)
       values ('repo_1','fac_1','acme','payments','GITHUB','main','${repoDir}',1,'2026-01-01T00:00:00.000Z')`,
    )
    .run();
  for (const [id, type] of [
    ['agt_triage_1', 'TRIAGE'],
    ['agt_spec_1', 'SPEC'],
    ['agt_impl_1', 'IMPLEMENT'],
    ['agt_review_1', 'REVIEW'],
    ['agt_verify_1', 'VERIFY'],
  ] as const) {
    sqlite
      .prepare(
        `insert into agents (id,uid,factory_id,name,display_name,agent_type,harness,created_at,updated_at)
         values ('${id}','uid_${id}','fac_1','${id}','${id}','${type}','demo','2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z')`,
      )
      .run();
  }
  const events = new EventBus();
  const deps: WorkerDeps = {
    db,
    events,
    dataDir,
    secretKey: 'x',
    allowCommands: true,
    demoSpeed: 0,
    keepWorkspaces: false,
    runTimeoutMs: 15 * 60_000,
    liveMode: false,
  };
  return { sqlite, db, events, deps, dataDir, repoDir };
}

describe('orchestrator worker', () => {
  let f: Fixture;
  beforeEach(() => {
    f = fixture();
  });
  afterEach(async () => {
    stopWorker();
    await whenWorkerIdle();
    f.sqlite.close();
    rmSync(f.dataDir, { recursive: true, force: true });
  });

  function makeItem(prompt = 'Fix the refunds rounding bug in src/refunds.ts') {
    return createWorkItem(f.db, {
      factoryId: 'fac_1',
      requesterUserId: 'usr_1',
      title: 'Refund rounding',
      prompt,
    });
  }

  it('runs a queued TRIAGE run and advances the work item to SPEC', async () => {
    const item = makeItem();
    enqueueRun(f.db, f.events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_triage_1',
      stage: 'TRIAGE',
      title: 'Triage',
      prompt: item.prompt,
    });
    const finished = await runOnce(f.deps);
    expect(finished).not.toBeNull();
    expect(finished!.status).toBe('SUCCEEDED');
    const events = f.db.select().from(runEvents).all().filter((row) => row.runId === finished!.id);
    const types = events.map((row) => row.type);
    expect(types[0]).toBe('created');
    expect(types).toContain('run.started');
    expect(types).toContain('run.finished');
    const updated = f.db.select().from(artifacts).all();
    expect(updated.some((row) => row.kind === 'FINDINGS')).toBe(true);
  });

  it('stops a SPEC run at SPEC_APPROVAL when approval is required', async () => {
    const item = makeItem('Refactor the architecture across multiple services in src/refunds.ts');
    // Move to SPEC via a triage run first.
    enqueueRun(f.db, f.events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_triage_1',
      stage: 'TRIAGE',
      title: 'Triage',
      prompt: item.prompt,
    });
    await runOnce(f.deps);
    // The worker chains the SPEC run; the next tick executes it.
    const specRun = await runOnce(f.deps);
    expect(specRun!.status).toBe('SUCCEEDED');
    const row = f.sqlite
      .prepare('select stage, status, checkpoint from work_items where id=?')
      .get(item.id) as { stage: string; status: string; checkpoint: string };
    expect(row.stage).toBe('SPEC');
    expect(row.checkpoint).toBe('SPEC_APPROVAL');
    expect(row.status).toBe('WAITING_ON_HUMAN');
    const reviews = f.db.select().from(specReviews).all();
    expect(reviews).toHaveLength(1);
    expect(reviews[0]!.status).toBe('PENDING');
    const attention = f.db.select().from(attentionItems).all();
    expect(attention.some((row) => row.kind === 'SPEC_REVIEW')).toBe(true);
    expect(git(f.repoDir, 'branch', '--list', 'factory/*').trim()).toBe('');
  });

  it('ignores a live SPEC PR when specPullRequest is false', async () => {
    const item = makeItem('Refactor the architecture across multiple services in src/refunds.ts');
    enqueueRun(f.db, f.events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_triage_1',
      stage: 'TRIAGE',
      title: 'Triage',
      prompt: item.prompt,
    });
    await runOnce(f.deps);
    const specRun = await runOnce(f.deps);

    expect(specRun!.status).toBe('SUCCEEDED');
    expect(f.db.select().from(pullRequests).all()).toHaveLength(0);
    expect(git(f.repoDir, 'branch', '--list', 'factory/*').trim()).toBe('');
  });

  it('deletes an artifact-only spec branch even when the workspace is kept', async () => {
    f.deps.keepWorkspaces = true;
    const item = makeItem('Refactor the architecture across multiple services in src/refunds.ts');
    enqueueRun(f.db, f.events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_triage_1',
      stage: 'TRIAGE',
      title: 'Triage',
      prompt: item.prompt,
    });
    await runOnce(f.deps);
    const specRun = await runOnce(f.deps);

    expect(specRun!.status).toBe('SUCCEEDED');
    expect(git(f.repoDir, 'branch', '--list', 'factory/*').trim()).toBe('');
    expect(existsSync(workspacePathFor(f.deps.dataDir, specRun!.id))).toBe(true);
  });

  it('detaches a kept IMPLEMENT worktree so REVIEW can check out its branch', async () => {
    f.deps.keepWorkspaces = true;
    const item = makeItem();
    f.sqlite.prepare("update work_items set stage='IMPLEMENT' where id=?").run(item.id);
    enqueueRun(f.db, f.events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_impl_1',
      stage: 'IMPLEMENT',
      title: 'Implement',
      prompt: item.prompt,
    });
    const implementRun = await runOnce(f.deps);
    expect(implementRun!.status).toBe('SUCCEEDED');

    const implementWorkspace = workspacePathFor(f.deps.dataDir, implementRun!.id);
    expect(existsSync(implementWorkspace)).toBe(true);
    expect(git(implementWorkspace, 'rev-parse', '--abbrev-ref', 'HEAD').trim()).toBe('HEAD');

    const reviewRun = await runOnce(f.deps);
    expect(reviewRun!.stage).toBe('REVIEW');
    expect(reviewRun!.status).toBe('SUCCEEDED');
  });

  it('copies an untracked factory config into a new worktree', async () => {
    f.deps.keepWorkspaces = true;
    // The real factory keeps its config untracked (hidden with
    // .git/info/exclude), so a fresh worktree does not contain it.
    git(f.repoDir, 'rm', '--cached', 'factory.config.json');
    git(f.repoDir, 'commit', '-m', 'untrack factory config');
    writeFileSync(join(f.repoDir, '.git/info/exclude'), 'factory.config.json\n', { flag: 'a' });
    writeFileSync(
      join(f.repoDir, 'factory.config.json'),
      JSON.stringify({ testCommand: 'node -e "process.exit(0)"' }),
    );

    const item = makeItem();
    f.sqlite.prepare("update work_items set stage='IMPLEMENT' where id=?").run(item.id);
    enqueueRun(f.db, f.events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_impl_1',
      stage: 'IMPLEMENT',
      title: 'Implement',
      prompt: item.prompt,
    });
    const run = await runOnce(f.deps);
    expect(run!.status).toBe('SUCCEEDED');
    const workspace = workspacePathFor(f.deps.dataDir, run!.id);
    expect(existsSync(join(workspace, 'factory.config.json'))).toBe(true);
  });

  it('keeps the run alive when the factory config cannot be copied', async () => {
    f.deps.keepWorkspaces = true;
    git(f.repoDir, 'rm', '--cached', 'factory.config.json');
    git(f.repoDir, 'commit', '-m', 'untrack factory config');
    writeFileSync(join(f.repoDir, '.git/info/exclude'), 'factory.config.json\n', { flag: 'a' });
    // A directory at the source path makes copyFileSync throw EISDIR after the
    // worktree exists. That must not be reported as a workspace setup failure.
    rmSync(join(f.repoDir, 'factory.config.json'));
    mkdirSync(join(f.repoDir, 'factory.config.json'));

    const item = makeItem();
    f.sqlite.prepare("update work_items set stage='IMPLEMENT' where id=?").run(item.id);
    enqueueRun(f.db, f.events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_impl_1',
      stage: 'IMPLEMENT',
      title: 'Implement',
      prompt: item.prompt,
    });
    const run = await runOnce(f.deps);
    expect(run!.status).toBe('SUCCEEDED');
    const events = f.sqlite
      .prepare('select title from run_events where run_id = ?')
      .all(run!.id) as Array<{ title: string }>;
    expect(events.some((event) => event.title === 'Factory config not copied')).toBe(true);
    const workspace = workspacePathFor(f.deps.dataDir, run!.id);
    expect(existsSync(workspace)).toBe(true);
  });

  it('keeps the spec branch and opens a draft PR when specPullRequest is enabled', async () => {
    writeFileSync(
      join(f.repoDir, 'factory.config.json'),
      JSON.stringify({
        testCommand: 'node -e "process.exit(0)"',
        specPullRequest: true,
      }),
    );
    git(f.repoDir, 'add', '-A');
    git(
      f.repoDir,
      '-c',
      'user.name=T',
      '-c',
      'user.email=t@t',
      'commit',
      '-m',
      'enable spec PR',
    );
    const item = makeItem('Refactor the architecture across multiple services in src/refunds.ts');
    enqueueRun(f.db, f.events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_triage_1',
      stage: 'TRIAGE',
      title: 'Triage',
      prompt: item.prompt,
    });
    await runOnce(f.deps);
    const specRun = await runOnce(f.deps);

    expect(specRun!.status).toBe('SUCCEEDED');
    expect(git(f.repoDir, 'branch', '--list', 'factory/*').trim()).not.toBe('');
    const prs = f.db.select().from(pullRequests).all();
    expect(prs).toHaveLength(1);
    expect(prs[0]!.status).toBe('DRAFT');
  });

  it('blocks an incomplete SPEC without creating a spec review', async () => {
    writeFileSync(join(f.repoDir, 'src/cli.py'), 'def main():\n    return 0\n');
    writeFileSync(
      join(f.repoDir, 'factory.config.json'),
      JSON.stringify({ testCommand: '  ', specPullRequest: true }),
    );
    git(f.repoDir, 'add', '-A');
    git(
      f.repoDir,
      '-c',
      'user.name=T',
      '-c',
      'user.email=t@t',
      'commit',
      '-m',
      'no test command, spec PR enabled',
    );

    const item = makeItem('Refactor the architecture across multiple services in src/cli.py');
    enqueueRun(f.db, f.events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_triage_1',
      stage: 'TRIAGE',
      title: 'Triage',
      prompt: item.prompt,
    });
    await runOnce(f.deps);
    const specRun = await runOnce(f.deps);

    expect(specRun!.stage).toBe('SPEC');
    expect(specRun!.status).toBe('BLOCKED');
    expect(specRun!.error).toMatch(/No test command is configured/);
    expect(f.db.select().from(specReviews).all()).toHaveLength(0);
    const row = f.sqlite
      .prepare('select stage, status, checkpoint from work_items where id=?')
      .get(item.id) as { stage: string; status: string; checkpoint: string };
    expect(row.stage).toBe('SPEC');
    expect(row.status).toBe('BLOCKED');
    expect(row.checkpoint).not.toBe('SPEC_APPROVAL');
    const attention = f.db.select().from(attentionItems).all();
    expect(attention.some((entry) => entry.kind === 'SPEC_REVIEW')).toBe(false);
    expect(git(f.repoDir, 'branch', '--list', 'factory/*').trim()).toBe('');
  });

  it('does not dispatch IMPLEMENT while a spec approval is pending', async () => {
    const item = makeItem('Refactor the architecture across multiple services in src/refunds.ts');
    enqueueRun(f.db, f.events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_triage_1',
      stage: 'TRIAGE',
      title: 'Triage',
      prompt: item.prompt,
    });
    await runOnce(f.deps);
    await runOnce(f.deps);
    const { dispatchNextRun } = await import('../../src/core/orchestrator/worker');
    const dispatched = dispatchNextRun(f.deps, {
      factoryId: 'fac_1',
      workItemId: item.id,
      title: item.title,
      prompt: item.prompt,
      requesterUserId: 'usr_1',
    });
    expect(dispatched).toBeNull();
  });

  it('dispatches IMPLEMENT after the spec is approved', async () => {
    const item = makeItem('Refactor the architecture across multiple services in src/refunds.ts');
    enqueueRun(f.db, f.events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_triage_1',
      stage: 'TRIAGE',
      title: 'Triage',
      prompt: item.prompt,
    });
    await runOnce(f.deps);
    // The worker chains the SPEC run; the next tick executes it.
    await runOnce(f.deps);
    const review = f.db.select().from(specReviews).all()[0]!;
    f.db
      .update(specReviews)
      .set({ status: 'APPROVED' })
      .where(eq(specReviews.id, review.id))
      .run();
    // The approve route advances the work item to IMPLEMENT and clears the gate.
    f.sqlite
      .prepare("update work_items set stage='IMPLEMENT', status='ACTIVE', checkpoint='NONE' where id=?")
      .run(item.id);
    const { dispatchNextRun } = await import('../../src/core/orchestrator/worker');
    const dispatched = dispatchNextRun(f.deps, {
      factoryId: 'fac_1',
      workItemId: item.id,
      title: item.title,
      prompt: item.prompt,
      requesterUserId: 'usr_1',
    });
    expect(dispatched?.stage).toBe('IMPLEMENT');
  });

  it('an IMPLEMENT run creates a commit, a diff artifact, a test artifact, and a PR', async () => {
    const item = makeItem();
    // Advance to IMPLEMENT directly.
    f.sqlite.prepare("update work_items set stage='IMPLEMENT' where id=?").run(item.id);
    enqueueRun(f.db, f.events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_impl_1',
      stage: 'IMPLEMENT',
      title: 'Implement',
      prompt: item.prompt,
    });
    const run = await runOnce(f.deps);
    expect(run!.status).toBe('SUCCEEDED');
    expect(run!.commitSha).toMatch(/^[0-9a-f]{40}$/);
    const arts = f.db.select().from(artifacts).all().filter((row) => row.runId === run!.id);
    expect(arts.some((row) => row.kind === 'DIFF')).toBe(true);
    expect(arts.some((row) => row.kind === 'TEST_OUTPUT' || row.kind === 'LOG')).toBe(true);
    const prs = f.db.select().from(pullRequests).all();
    expect(prs).toHaveLength(1);
    expect(prs[0]!.workItemId).toBe(item.id);
  });

  it('a harness failure marks the run FAILED and the work item FAILED with an attention item', async () => {
    const item = makeItem();
    f.sqlite.prepare("update work_items set stage='IMPLEMENT' where id=?").run(item.id);
    // An unknown harness is reported unavailable, so the run fails.
    enqueueRun(f.db, f.events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_impl_1',
      stage: 'IMPLEMENT',
      title: 'Implement',
      prompt: item.prompt,
      harness: 'openai',
    });
    const run = await runOnce(f.deps);
    expect(run!.status).toBe('FAILED');
    const attention = f.db.select().from(attentionItems).all();
    expect(attention.some((row) => row.kind === 'FAILED')).toBe(true);
    const row = f.sqlite
      .prepare('select status from work_items where id=?')
      .get(item.id) as { status: string };
    expect(row.status).toBe('FAILED');
  });

  it('fails with an actionable error when the repository cache is missing', async () => {
    rmSync(f.repoDir, { recursive: true, force: true });
    const item = makeItem();
    f.sqlite.prepare("update work_items set stage='IMPLEMENT' where id=?").run(item.id);
    enqueueRun(f.db, f.events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_impl_1',
      stage: 'IMPLEMENT',
      title: 'Implement',
      prompt: item.prompt,
    });
    const run = await runOnce(f.deps);
    expect(run!.status).toBe('FAILED');
    expect(run!.error).toContain(`repository not cloned at ${f.repoDir}`);
    expect(run!.error).toContain('git clone');
    expect(run!.error).not.toContain('ENOENT');
    const error = f.db
      .select()
      .from(runEvents)
      .all()
      .find((row) => row.runId === run!.id && row.type === 'error');
    expect(error?.title).toBe('Repository not cloned');
    expect(error?.detail).toContain(f.repoDir);
  });

  it('an unavailable live harness fails with an error event instead of throwing out of the worker', async () => {
    const item = makeItem();
    f.sqlite.prepare("update work_items set stage='IMPLEMENT' where id=?").run(item.id);
    enqueueRun(f.db, f.events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_impl_1',
      stage: 'IMPLEMENT',
      title: 'Implement',
      prompt: item.prompt,
      harness: 'openai',
    });
    // A rejection here would escape `runOnce` and leave the run INPROGRESS.
    const run = await runOnce(f.deps);
    expect(run!.status).toBe('FAILED');
    const error = f.db
      .select()
      .from(runEvents)
      .all()
      .find((row) => row.runId === run!.id && row.type === 'error');
    expect(error?.title).toBe('Harness unavailable');
    expect(run!.error).toBeTruthy();
  });

  it('fails a run when a real live harness lacks its credential', async () => {
    const item = makeItem();
    f.sqlite.prepare("update work_items set stage='IMPLEMENT' where id=?").run(item.id);
    enqueueRun(f.db, f.events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_impl_1',
      stage: 'IMPLEMENT',
      title: 'Implement',
      prompt: item.prompt,
      harness: 'openai',
    });
    // Live mode on but no OPENAI_API_KEY: this is the real harness's probe
    // reporting unavailable, not the 501 stub.
    const run = await runOnce({
      ...f.deps,
      liveMode: true,
      config: loadConfig({ LIVE_MODE: 'true', DATABASE_URL: `file:${join(f.dataDir, 'config.db')}` }),
    });
    expect(run!.status).toBe('FAILED');
    const error = f.db
      .select()
      .from(runEvents)
      .all()
      .find((row) => row.runId === run!.id && row.type === 'error');
    expect(error?.title).toBe('Harness unavailable');
    expect(error?.detail).toContain('OPENAI_API_KEY');
  });

  it('cancels a run that was cancelled before it started', async () => {
    const item = makeItem();
    const run = enqueueRun(f.db, f.events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_triage_1',
      stage: 'TRIAGE',
      title: 'Triage',
      prompt: item.prompt,
    });
    f.sqlite.prepare('update runs set cancel_requested=1 where id=?').run(run.id);
    const finished = await runOnce(f.deps);
    expect(finished!.status).toBe('CANCELLED');
    const row = f.sqlite
      .prepare('select stage from work_items where id=?')
      .get(item.id) as { stage: string };
    expect(row.stage).toBe('TRIAGE');
  });

  // --- Batch D fixes -------------------------------------------------------

  function itemRow(id: string): {
    stage: string;
    status: string;
    checkpoint: string;
    revision_count: number;
  } {
    return f.sqlite
      .prepare('select stage, status, checkpoint, revision_count from work_items where id=?')
      .get(id) as { stage: string; status: string; checkpoint: string; revision_count: number };
  }

  function runRow(id: string): { status: string; error: string | null } {
    return f.sqlite.prepare('select status, error from runs where id=?').get(id) as {
      status: string;
      error: string | null;
    };
  }

  function audits(action: string, subjectId?: string): number {
    return f.db
      .select()
      .from(auditLog)
      .all()
      .filter((row) => row.action === action && (subjectId === undefined || row.subjectId === subjectId))
      .length;
  }

  async function waitFor(predicate: () => boolean, timeoutMs = 5000): Promise<void> {
    const start = Date.now();
    while (!predicate()) {
      if (Date.now() - start > timeoutMs) throw new Error('waitFor timed out');
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  function branchOf(item: { uid: string; title: string }): string {
    const slug = item.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40);
    return branchNameFor(item.uid, slug || 'work');
  }

  /** Commits a source-only change on the work item's branch (no test change). */
  function seedImplementCommit(item: { uid: string; title: string }): void {
    const branch = branchOf(item);
    const setup = join(f.dataDir, 'workspaces', 'seed-implement');
    createWorktree(f.repoDir, setup, branch, 'main');
    writeFileSync(join(setup, 'src/refunds.ts'), 'export const refund = () => 1;\n');
    commitAll(setup, 'change without a test');
    removeWorktree(f.repoDir, setup);
  }

  it('reports stopped, idle, and running worker states', async () => {
    expect(getWorkerStatus()).toBe('stopped');

    startWorker(f.deps, 60_000);
    expect(getWorkerStatus()).toBe('idle');
    stopWorker();
    expect(getWorkerStatus()).toBe('stopped');

    const item = makeItem();
    const run = enqueueRun(f.db, f.events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_triage_1',
      stage: 'TRIAGE',
      title: 'Triage',
      prompt: item.prompt,
    });
    startWorker({ ...f.deps, demoSpeed: 40 }, 10);
    await waitFor(() => runRow(run.id).status === 'INPROGRESS');
    expect(getWorkerStatus()).toBe('running');

    stopWorker();
    expect(getWorkerStatus()).toBe('stopping');
    await waitFor(() => runRow(run.id).status === 'INTERRUPTED');
    await whenWorkerIdle();
    expect(getWorkerStatus()).toBe('stopped');
  });

  it('keeps the run guard while an aborted run unwinds, so a restart cannot overlap', async () => {
    const first = makeItem();
    const firstRun = enqueueRun(f.db, f.events, {
      factoryId: 'fac_1',
      workItemId: first.id,
      agentId: 'agt_triage_1',
      stage: 'TRIAGE',
      title: 'Triage',
      prompt: first.prompt,
    });

    vi.useFakeTimers();
    try {
      startWorker({ ...f.deps, demoSpeed: 40 }, 10);
      await vi.advanceTimersByTimeAsync(10);
      expect(runRow(firstRun.id).status).toBe('INPROGRESS');

      const second = makeItem('Second queued run');
      const secondRun = enqueueRun(f.db, f.events, {
        factoryId: 'fac_1',
        workItemId: second.id,
        agentId: 'agt_triage_1',
        stage: 'TRIAGE',
        title: 'Triage',
        prompt: second.prompt,
      });

      // Same macrotask: the aborted run has not unwound, so its guard must still
      // block the restarted interval from claiming the second run.
      stopWorker();
      startWorker({ ...f.deps, demoSpeed: 40 }, 10);
      vi.advanceTimersByTime(10);
      expect(runRow(secondRun.id).status).toBe('QUEUED');
    } finally {
      stopWorker();
      vi.useRealTimers();
    }

    await waitFor(() => runRow(firstRun.id).status === 'INTERRUPTED');
  });

  it('D1: stopWorker aborts an in-flight run as INTERRUPTED and cleans up its worktree', async () => {
    const item = makeItem();
    transitionWorkItem(f.db, f.events, {
      workItemId: item.id,
      actorUserId: null,
      toStage: 'IMPLEMENT',
      reason: 'test setup',
    });
    const run = enqueueRun(f.db, f.events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_impl_1',
      stage: 'IMPLEMENT',
      title: 'Implement',
      prompt: item.prompt,
    });
    const slowDeps: WorkerDeps = { ...f.deps, demoSpeed: 40 };
    startWorker(slowDeps, 10);
    const workspace = workspacePathFor(f.dataDir, run.id);
    await waitFor(() => runRow(run.id).status === 'INPROGRESS');
    await waitFor(() => existsSync(workspace));
    stopWorker();
    await waitFor(() => runRow(run.id).status === 'INTERRUPTED');
    expect(runRow(run.id).status).toBe('INTERRUPTED');
    expect(existsSync(workspace)).toBe(false);
    // The poll loop is stopped: a newly queued run is not claimed.
    const second = enqueueRun(f.db, f.events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_triage_1',
      stage: 'TRIAGE',
      title: 'Triage',
      prompt: item.prompt,
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(runRow(second.id).status).toBe('QUEUED');
  });

  it('finishes INTERRUPTED when the abort was requested as an interrupt', async () => {
    // The interrupt route aborts with reason `interrupted`. Without the reason
    // the abort branch falls through to its generic INTERRUPTED path, so this
    // pins that the run is not reported as CANCELLED and the item is parked.
    const item = makeItem();
    transitionWorkItem(f.db, f.events, {
      workItemId: item.id,
      actorUserId: null,
      toStage: 'IMPLEMENT',
      reason: 'test setup',
    });
    const run = enqueueRun(f.db, f.events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_impl_1',
      stage: 'IMPLEMENT',
      title: 'Implement',
      prompt: item.prompt,
    });
    startWorker({ ...f.deps, demoSpeed: 40 }, 10);
    await waitFor(() => runRow(run.id).status === 'INPROGRESS');
    expect(abortRun(run.id, 'interrupted')).toBe(true);
    await waitFor(() => runRow(run.id).status === 'INTERRUPTED');
    expect(runRow(run.id).error).toBe('interrupted by request');
    // §9.4: a stopped run hands the item to a human instead of cancelling it.
    expect(itemRow(item.id).status).toBe('WAITING_ON_HUMAN');
    expect(itemRow(item.id).checkpoint).toBe('QUESTION');
    expect(
      f.db.select().from(attentionItems).all().filter((row) => row.workItemId === item.id),
    ).toHaveLength(1);
    stopWorker();
  });

  it('D2: a blocking REVIEW run returns the item to IMPLEMENT and bumps the revision', async () => {
    const item = makeItem();
    transitionWorkItem(f.db, f.events, {
      workItemId: item.id,
      actorUserId: null,
      toStage: 'IMPLEMENT',
      reason: 'test setup',
    });
    transitionWorkItem(f.db, f.events, {
      workItemId: item.id,
      actorUserId: null,
      toStage: 'REVIEW',
      reason: 'test setup',
    });
    seedImplementCommit(item);
    createSpecReview(f.db, { workItemId: item.id, status: 'APPROVED', requestedBy: 'usr_1' });
    enqueueRun(f.db, f.events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_review_1',
      stage: 'REVIEW',
      title: 'Review',
      prompt: item.prompt,
    });
    const run = await runOnce(f.deps);
    expect(run!.status).toBe('BLOCKED');
    const row = itemRow(item.id);
    expect(row.stage).toBe('IMPLEMENT');
    expect(row.revision_count).toBe(1);
    expect(audits('work_item.revised', item.id)).toBe(1);
    // The item moved back to IMPLEMENT, so the revision run must be queued or
    // the item strands with nothing left to pick it up.
    const revision = f.db
      .select()
      .from(runs)
      .all()
      .filter((candidate) => candidate.stage === 'IMPLEMENT');
    expect(revision).toHaveLength(1);
    expect(revision[0]!.status).toBe('QUEUED');
  });

  it('D3: dispatchNextRun refuses IMPLEMENT without an approved spec row', () => {
    const item = makeItem();
    transitionWorkItem(f.db, f.events, {
      workItemId: item.id,
      actorUserId: null,
      toStage: 'IMPLEMENT',
      reason: 'test setup',
    });
    // Stage IMPLEMENT, checkpoint NONE, and no approved spec review: the gate
    // must refuse the dispatch even though the checkpoint does not block it.
    expect(
      dispatchNextRun(f.deps, {
        factoryId: 'fac_1',
        workItemId: item.id,
        title: item.title,
        prompt: item.prompt,
        requesterUserId: 'usr_1',
      }),
    ).toBeNull();
    createSpecReview(f.db, { workItemId: item.id, status: 'APPROVED', requestedBy: 'usr_1' });
    const dispatched = dispatchNextRun(f.deps, {
      factoryId: 'fac_1',
      workItemId: item.id,
      title: item.title,
      prompt: item.prompt,
      requesterUserId: 'usr_1',
    });
    expect(dispatched?.stage).toBe('IMPLEMENT');
  });

  it('D4: a blocking review at the revision cap still finishes without a runaway bump', async () => {
    const item = makeItem();
    transitionWorkItem(f.db, f.events, {
      workItemId: item.id,
      actorUserId: null,
      toStage: 'IMPLEMENT',
      reason: 'test setup',
    });
    transitionWorkItem(f.db, f.events, {
      workItemId: item.id,
      actorUserId: null,
      toStage: 'REVIEW',
      reason: 'test setup',
    });
    f.sqlite.prepare('update work_items set revision_count=3 where id=?').run(item.id);
    seedImplementCommit(item);
    enqueueRun(f.db, f.events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_review_1',
      stage: 'REVIEW',
      title: 'Review',
      prompt: item.prompt,
    });
    const run = await runOnce(f.deps);
    expect(run!.status).toBe('BLOCKED');
    expect(itemRow(item.id).revision_count).toBe(3);
    expect(audits('work_item.revised', item.id)).toBe(0);
    // At the cap the item stays BLOCKED at REVIEW for a human, so nothing may be
    // re-queued; doing so would review the same unchanged branch forever.
    const queued = f.db.select().from(runs).all().filter((candidate) => candidate.status === 'QUEUED');
    expect(queued).toHaveLength(0);
  });

  it('D6: an oversized artifact cannot be written outside its artifact directory', () => {
    const item = makeItem();
    // Over INLINE_LIMIT so the artifact is spilled to disk rather than stored.
    const content = 'x'.repeat(300_000);
    const stored = createArtifact(f.db, {
      workItemId: item.id,
      kind: 'LOG',
      name: '../../escaped.txt',
      content,
      dataDir: f.dataDir,
    });
    // The traversal segment is dropped, so the file lands inside the artifact
    // directory and never beside it.
    expect(existsSync(join(f.dataDir, 'escaped.txt'))).toBe(false);
    expect(stored.path).not.toBeNull();
    const artifactsDir = join(f.dataDir, 'artifacts');
    expect(stored.path!.startsWith(artifactsDir)).toBe(true);
    expect(existsSync(stored.path!)).toBe(true);
  });

  it('names an artifact with no usable filename instead of failing the run', () => {
    const item = makeItem();
    const content = 'x'.repeat(300_000);
    const stored = createArtifact(f.db, {
      workItemId: item.id,
      kind: 'LOG',
      name: '',
      content,
      dataDir: f.dataDir,
    });
    expect(stored.name).toBe('artifact');
    expect(stored.path).not.toBeNull();
    expect(existsSync(stored.path!)).toBe(true);
  });

  it('D5: artifacts, attention and gate mutations each write one audit row', () => {
    const item = makeItem();
    const artifact = createArtifact(f.db, {
      workItemId: item.id,
      kind: 'LOG',
      name: 'note.txt',
      content: 'hello',
      dataDir: f.dataDir,
    });
    expect(audits('artifact.created', artifact.id)).toBe(1);

    const attention = createAttention(f.db, f.events, {
      userId: 'usr_1',
      workItemId: item.id,
      kind: 'QUESTION',
    });
    expect(audits('attention.created', attention.id)).toBe(1);
    resolveAttention(f.db, f.events, attention.id);
    expect(audits('attention.resolved', attention.id)).toBe(1);
    undoAttention(f.db, f.events, attention.id);
    expect(audits('attention.reopened', attention.id)).toBe(1);

    const review = createSpecReview(f.db, { workItemId: item.id, requestedBy: 'usr_1' });
    expect(audits('spec_review.created', review.id)).toBe(1);
    resolveSpecReview(f.db, review.id, 'APPROVED', 'usr_1');
    expect(audits('spec_review.resolved', review.id)).toBe(1);

    const question = createQuestion(f.db, { workItemId: item.id, question: 'Why?' });
    expect(audits('question.created', question.id)).toBe(1);
    answerQuestion(f.db, question.id, 'Because', 'usr_1');
    expect(audits('question.answered', question.id)).toBe(1);
  });

  it('never leaks secret plaintext into run events, artifacts, audit rows, or SSE', async () => {
    const plaintext = 'sk-live-DO-NOT-LEAK-0123456789';
    const key = 'a'.repeat(64);
    // The fixture's placeholder key does not decode, so `loadSecrets` would
    // swallow the failure and hand the harness `{}` — a vacuous test.
    f.deps.secretKey = key;
    const secret = createSecret(f.db, {
      teamId: 'team_demo',
      factoryId: 'fac_1',
      name: 'OPENAI_API_KEY',
      value: plaintext,
      key: deriveKey(key),
      actorUserId: 'usr_1',
    });
    f.sqlite
      .prepare("update agents set auth_secret_id=? where id='agt_impl_1'")
      .run(secret.id);
    // Same call the worker makes, so the harness really receives the plaintext.
    expect(revealSecret(f.db, secret.id, deriveKey(key), null)).toBe(plaintext);

    const sse: string[] = [];
    f.events.subscribe((event) => {
      sse.push(JSON.stringify(event));
    });

    const item = makeItem();
    transitionWorkItem(f.db, f.events, {
      workItemId: item.id,
      actorUserId: null,
      toStage: 'IMPLEMENT',
      reason: 'test setup',
    });
    enqueueRun(f.db, f.events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_impl_1',
      stage: 'IMPLEMENT',
      title: 'Implement',
      prompt: item.prompt,
    });
    const run = await runOnce(f.deps);
    expect(run!.status).toBe('SUCCEEDED');

    // The harness receives the decrypted value, so this proves the plumbing
    // works and the assertions below are not vacuous.
    const eventText = JSON.stringify(f.db.select().from(runEvents).all());
    const artifactText = JSON.stringify(f.db.select().from(artifacts).all());
    const auditText = JSON.stringify(f.db.select().from(auditLog).all());
    expect(`${eventText}${artifactText}${auditText}${sse.join('')}`).not.toContain(plaintext);
    // The ciphertext must not surface either.
    const row = f.sqlite
      .prepare('select ciphertext from secrets where id=?')
      .get(secret.id) as { ciphertext: string };
    expect(eventText).not.toContain(row.ciphertext);
    expect(artifactText).not.toContain(row.ciphertext);
  });

  it('D6: a REVIEW run sees the implement commit as a non-empty diff', async () => {
    const item = makeItem();
    transitionWorkItem(f.db, f.events, {
      workItemId: item.id,
      actorUserId: null,
      toStage: 'IMPLEMENT',
      reason: 'test setup',
    });
    enqueueRun(f.db, f.events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_impl_1',
      stage: 'IMPLEMENT',
      title: 'Implement',
      prompt: item.prompt,
    });
    const implementRun = await runOnce(f.deps);
    expect(implementRun!.status).toBe('SUCCEEDED');
    // The implement run advanced the item to REVIEW and chained the review run.
    const reviewRun = await runOnce(f.deps);
    expect(reviewRun!.stage).toBe('REVIEW');
    expect(reviewRun).not.toBeNull();
    const diffArtifacts = f.db
      .select()
      .from(artifacts)
      .all()
      .filter((row) => row.runId === reviewRun!.id && row.kind === 'DIFF');
    expect(diffArtifacts).toHaveLength(1);
    expect((diffArtifacts[0]!.content ?? '').length).toBeGreaterThan(0);
  });

  it('chains the next stage run after a TRIAGE run advances the item', async () => {
    // A created work item starts at TRIAGE; the initial run is queued by the
    // create route. Once triage advances to SPEC, the worker must queue the SPEC
    // run itself, or the item stalls at SPEC forever with no gate to release it.
    const item = makeItem('Refactor the architecture across multiple services in src/refunds.ts');
    enqueueRun(f.db, f.events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_triage_1',
      stage: 'TRIAGE',
      title: 'Triage',
      prompt: item.prompt,
    });
    await runOnce(f.deps);

    const queued = f.db
      .select()
      .from(runs)
      .all()
      .filter((row) => row.workItemId === item.id && row.status === 'QUEUED');
    expect(queued.map((row) => row.stage)).toEqual(['SPEC']);

    // The chained run is real work: executing it reaches the human gate.
    const specRun = await runOnce(f.deps);
    expect(specRun!.stage).toBe('SPEC');
    const row = f.sqlite
      .prepare('select stage, checkpoint from work_items where id=?')
      .get(item.id) as { stage: string; checkpoint: string };
    expect(row.stage).toBe('SPEC');
    expect(row.checkpoint).toBe('SPEC_APPROVAL');
  });

  it('does not chain a run while the item sits at a human gate', async () => {
    const item = makeItem('Refactor the architecture across multiple services in src/refunds.ts');
    enqueueRun(f.db, f.events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_triage_1',
      stage: 'TRIAGE',
      title: 'Triage',
      prompt: item.prompt,
    });
    await runOnce(f.deps);
    await runOnce(f.deps); // SPEC run → SPEC_APPROVAL

    const queued = f.db
      .select()
      .from(runs)
      .all()
      .filter((row) => row.workItemId === item.id && row.status === 'QUEUED');
    expect(queued).toHaveLength(0);
  });
});

describe('worker review regressions', () => {
  let f: Fixture;
  beforeEach(() => {
    f = fixture();
  });
  afterEach(() => {
    f.sqlite.close();
    rmSync(f.dataDir, { recursive: true, force: true });
  });

  function makeItem(prompt = 'Fix the refunds rounding bug in src/refunds.ts') {
    return createWorkItem(f.db, {
      factoryId: 'fac_1',
      requesterUserId: 'usr_1',
      title: 'Refund rounding',
      prompt,
    });
  }

  it('honours a cancellation requested while the run is executing', async () => {
    const item = makeItem();
    const run = enqueueRun(f.db, f.events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_triage_1',
      stage: 'TRIAGE',
      title: 'Triage',
      prompt: item.prompt,
    });
    f.sqlite.prepare('update runs set cancel_requested=1 where id=?').run(run.id);
    const finished = await runOnce({ ...f.deps, demoSpeed: 3, cancelPollMs: 5 });
    expect(finished!.status).toBe('CANCELLED');
    const events = f.db.select().from(runEvents).all().filter((row) => row.runId === run.id);
    expect(events.some((row) => row.type === 'cancelled')).toBe(true);
  });

  it('routes a TRIAGE run straight to IMPLEMENT when the foreman skips spec', async () => {
    f.sqlite.prepare("update factories set settings='{\"specApproval\":\"auto\"}' where id='fac_1'").run();
    const item = makeItem('Fix the typo in README.md');
    enqueueRun(f.db, f.events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_triage_1',
      stage: 'TRIAGE',
      title: 'Triage',
      prompt: item.prompt,
    });
    const finished = await runOnce(f.deps);
    expect(finished!.status).toBe('SUCCEEDED');
    const row = f.sqlite
      .prepare('select stage from work_items where id=?')
      .get(item.id) as { stage: string };
    expect(row.stage).toBe('IMPLEMENT');
    // The skip is recorded as an approval so the IMPLEMENT gate is not stranded.
    const reviews = f.db.select().from(specReviews).all();
    expect(reviews.some((r) => r.status === 'APPROVED')).toBe(true);
  });

  it('treats a later CHANGES_REQUESTED as superseding an earlier approval', () => {
    const item = makeItem();
    transitionWorkItem(f.db, f.events, {
      workItemId: item.id,
      actorUserId: null,
      toStage: 'IMPLEMENT',
      reason: 'test setup',
    });
    createSpecReview(f.db, { workItemId: item.id, status: 'APPROVED', requestedBy: 'usr_1' });
    expect(hasApprovedSpec(f.db, item.id)).toBe(true);
    // A newer review that requests changes must close the IMPLEMENT gate again.
    f.sqlite
      .prepare("update spec_reviews set created_at='2020-01-01T00:00:00.000Z' where work_item_id=?")
      .run(item.id);
    createSpecReview(f.db, { workItemId: item.id, status: 'CHANGES_REQUESTED', requestedBy: 'usr_1' });
    expect(hasApprovedSpec(f.db, item.id)).toBe(false);
    expect(
      dispatchNextRun(f.deps, {
        factoryId: 'fac_1',
        workItemId: item.id,
        title: item.title,
        prompt: item.prompt,
        requesterUserId: 'usr_1',
      }),
    ).toBeNull();
  });

  it('keeps the on-disk artifact inside the run directory for a traversal name', () => {
    const item = makeItem();
    const stored = createArtifact(f.db, {
      runId: null,
      workItemId: item.id,
      kind: 'LOG',
      name: '../../escaped.txt',
      content: 'x'.repeat(300 * 1024),
      dataDir: f.dataDir,
    });
    expect(stored.path).toBeTruthy();
    expect(stored.path!).toContain(join(f.dataDir, 'artifacts', 'unscoped'));
    expect(stored.path!.endsWith(join('unscoped', 'escaped.txt'))).toBe(true);
    expect(existsSync(join(f.dataDir, 'escaped.txt'))).toBe(false);
  });
});
