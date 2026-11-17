import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { createDb } from '../../src/db/client';
import { migrate } from '../../src/db/migrate';
import {
  artifacts,
  attentionItems,
  pullRequests,
  runEvents,
  specReviews,
} from '../../src/db/schema';
import { createWorkItem } from '../../src/core/work-items';
import { enqueueRun } from '../../src/core/runs';
import { runOnce, type WorkerDeps } from '../../src/core/orchestrator/worker';
import { EventBus } from '../../src/server/events';
import type { Db } from '../../src/db/client';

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
  };
  return { sqlite, db, events, deps, dataDir, repoDir };
}

describe('orchestrator worker', () => {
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
    const item = makeItem('Refactor the architecture across multiple services in a large migration');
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
    enqueueRun(f.db, f.events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_spec_1',
      stage: 'SPEC',
      title: 'Spec',
      prompt: item.prompt,
    });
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
  });

  it('does not dispatch IMPLEMENT while a spec approval is pending', async () => {
    const item = makeItem('Refactor the architecture across multiple services in a large migration');
    enqueueRun(f.db, f.events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_triage_1',
      stage: 'TRIAGE',
      title: 'Triage',
      prompt: item.prompt,
    });
    await runOnce(f.deps);
    enqueueRun(f.db, f.events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_spec_1',
      stage: 'SPEC',
      title: 'Spec',
      prompt: item.prompt,
    });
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
    const item = makeItem('Refactor the architecture across multiple services in a large migration');
    enqueueRun(f.db, f.events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_triage_1',
      stage: 'TRIAGE',
      title: 'Triage',
      prompt: item.prompt,
    });
    await runOnce(f.deps);
    enqueueRun(f.db, f.events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_spec_1',
      stage: 'SPEC',
      title: 'Spec',
      prompt: item.prompt,
    });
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
});
