import { describe, expect, it } from 'vitest';
import {
  claimNextRun,
  enqueueRun,
  finishRun,
  hasActiveStageAdvancingRun,
  isStageAdvancing,
  recoverStaleRuns,
  recordRunEvent,
  retryBlockReason,
  retryRun,
  startRun,
} from '../../src/core/runs';
import { openLocalPr } from '../../src/core/pull-requests';
import { createSpecReview, dispatchGateFor } from '../../src/core/orchestrator/gates';
import { nextDispatchFor } from '../../src/core/orchestrator/lifecycle';
import { createWorkItem } from '../../src/core/work-items';
import { createDb } from '../../src/db/client';
import { migrate } from '../../src/db/migrate';
import { agents, attentionItems, auditLog, runEvents, runs as runsTable, workItems } from '../../src/db/schema';
import { AppError } from '../../src/shared/errors';
import { EventBus } from '../../src/server/events';
import { eq } from 'drizzle-orm';

function fixture() {
  const { sqlite, db } = createDb(':memory:');
  migrate(sqlite);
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
      `insert into factories (id,uid,team_id,name,alias,created_at,updated_at)
       values ('fac_1','factory-1','team_demo','Payments','payments','2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z')`,
    )
    .run();
  sqlite
    .prepare(
      `insert into factories (id,uid,team_id,name,alias,created_at,updated_at)
       values ('fac_2','factory-2','team_demo','Docs','docs','2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z')`,
    )
    .run();
  sqlite
    .prepare(
      `insert into repositories (id,factory_id,owner,name,code_forge,default_branch,is_primary,created_at)
       values ('repo_1','fac_1','acme','payments','GITHUB','main',1,'2026-01-01T00:00:00.000Z')`,
    )
    .run();
  for (const [id, factory, type] of [
    ['agt_impl_1', 'fac_1', 'IMPLEMENT'],
    ['agt_impl_2', 'fac_2', 'IMPLEMENT'],
    ['agt_verify_1', 'fac_1', 'VERIFY'],
    ['agt_foreman_1', 'fac_1', 'FOREMAN'],
  ] as const) {
    sqlite
      .prepare(
        `insert into agents (id,uid,factory_id,name,display_name,agent_type,created_at,updated_at)
         values ('${id}','uid_${id}','${factory}','${id}','${id}','${type}','2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z')`,
      )
      .run();
  }
  const events = new EventBus();
  return { sqlite, db, events };
}

function makeItem(db: ReturnType<typeof fixture>['db'], factoryId = 'fac_1') {
  return createWorkItem(db, {
    factoryId,
    requesterUserId: 'usr_1',
    title: 't',
    prompt: 'p',
  });
}

describe('run queue', () => {
  it('enqueues a QUEUED run and refuses a second stage-advancing run', () => {
    const { sqlite, db, events } = fixture();
    const item = makeItem(db);
    const run = enqueueRun(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_impl_1',
      stage: 'IMPLEMENT',
      title: 'Implement',
      prompt: 'do it',
    });
    expect(run.status).toBe('QUEUED');
    expect(run.queuedAt).toBeTruthy();
    expect(() =>
      enqueueRun(db, events, {
        factoryId: 'fac_1',
        workItemId: item.id,
        agentId: 'agt_impl_1',
        stage: 'IMPLEMENT',
        title: 'Implement again',
        prompt: 'do it again',
      }),
    ).toThrowError(/active run/i);
    sqlite.close();
  });

  it('allows a VERIFY child run alongside a stage-advancing run', () => {
    const { sqlite, db, events } = fixture();
    const item = makeItem(db);
    enqueueRun(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_impl_1',
      stage: 'IMPLEMENT',
      title: 'Implement',
      prompt: 'do it',
    });
    const verify = enqueueRun(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_verify_1',
      stage: 'VERIFY',
      title: 'Verify',
      prompt: 'verify it',
      source: 'VERIFY',
    });
    expect(verify.stage).toBe('VERIFY');
    sqlite.close();
  });

  it('claims the oldest run and never the same row twice', () => {
    const { sqlite, db, events } = fixture();
    const item = makeItem(db);
    enqueueRun(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_impl_1',
      stage: 'IMPLEMENT',
      title: 'first',
      prompt: 'p',
    });
    enqueueRun(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_verify_1',
      stage: 'VERIFY',
      title: 'second',
      prompt: 'p',
      source: 'VERIFY',
    });
    const claimed1 = claimNextRun(db);
    expect(claimed1).not.toBeNull();
    const claimed2 = claimNextRun(db);
    expect(claimed2).not.toBeNull();
    expect(claimed2!.id).not.toBe(claimed1!.id);
    expect(claimNextRun(db)).toBeNull();
    sqlite.close();
  });

  it('respects the global cap of three', () => {
    const { sqlite, db, events } = fixture();
    for (let i = 0; i < 4; i += 1) {
      const item = makeItem(db, i % 2 === 0 ? 'fac_1' : 'fac_2');
      enqueueRun(db, events, {
        factoryId: item.factoryId,
        workItemId: item.id,
        agentId: item.factoryId === 'fac_1' ? 'agt_impl_1' : 'agt_impl_2',
        stage: 'IMPLEMENT',
        title: `r${i}`,
        prompt: 'p',
      });
    }
    expect(claimNextRun(db)).not.toBeNull();
    expect(claimNextRun(db)).not.toBeNull();
    expect(claimNextRun(db)).not.toBeNull();
    expect(claimNextRun(db)).toBeNull();
    sqlite.close();
  });

  it('skips a factory at its per-factory cap but claims another factory', () => {
    const { sqlite, db, events } = fixture();
    // Two active runs for fac_1 fill its cap.
    for (let i = 0; i < 2; i += 1) {
      const item = makeItem(db, 'fac_1');
      enqueueRun(db, events, {
        factoryId: 'fac_1',
        workItemId: item.id,
        agentId: 'agt_impl_1',
        stage: 'IMPLEMENT',
        title: `f1-${i}`,
        prompt: 'p',
      });
    }
    const other = makeItem(db, 'fac_2');
    const otherRun = enqueueRun(db, events, {
      factoryId: 'fac_2',
      workItemId: other.id,
      agentId: 'agt_impl_2',
      stage: 'IMPLEMENT',
      title: 'f2',
      prompt: 'p',
    });
    claimNextRun(db);
    claimNextRun(db);
    // fac_1 is at its cap, so the next claim must be fac_2's run.
    const claimed = claimNextRun(db);
    expect(claimed?.id).toBe(otherRun.id);
    sqlite.close();
  });

  it('assigns monotonic run-event sequence numbers and rejects duplicates', () => {
    const { sqlite, db, events } = fixture();
    const item = makeItem(db);
    const run = enqueueRun(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_impl_1',
      stage: 'IMPLEMENT',
      title: 'r',
      prompt: 'p',
    });
    const e1 = recordRunEvent(db, run.id, { type: 'log', title: 'one' });
    const e2 = recordRunEvent(db, run.id, { type: 'log', title: 'two' });
    // enqueueRun already wrote a `created` event at seq 1.
    expect(e1.seq).toBe(2);
    expect(e2.seq).toBe(3);
    expect(() =>
      sqlite
        .prepare(
          "insert into run_events (id,run_id,seq,type,title,detail,payload,created_at) values ('dup',?1,3,'log','dup','','{}','now')",
        )
        .run(run.id),
    ).toThrow();
    sqlite.close();
  });

  it('recovers a stale INPROGRESS run with a recovery event and a FAILED attention item', () => {
    const { sqlite, db, events } = fixture();
    const item = makeItem(db);
    const run = enqueueRun(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_impl_1',
      stage: 'IMPLEMENT',
      title: 'r',
      prompt: 'p',
    });
    claimNextRun(db);
    // Age the run past the timeout.
    sqlite
      .prepare("update runs set started_at='2020-01-01T00:00:00.000Z' where id=?")
      .run(run.id);
    const recovered = recoverStaleRuns(db, events, { timeoutMs: 15 * 60 * 1000 });
    expect(recovered).toHaveLength(1);
    const row = db.select().from(runEvents).all().filter((e) => e.runId === run.id);
    expect(row.some((e) => e.type === 'recovery')).toBe(true);
    const attention = db.select().from(attentionItems).all();
    expect(attention.some((a) => a.kind === 'FAILED')).toBe(true);
    sqlite.close();
  });

  it('treats a VERIFY child run and a foreman parent run as non-stage-advancing', () => {
    expect(isStageAdvancing({ source: 'VERIFY' })).toBe(false);
    expect(isStageAdvancing({ source: 'FOREMAN' })).toBe(false);
    expect(isStageAdvancing({ source: 'MANUAL', parentRunId: null, agentType: 'FOREMAN' })).toBe(
      false,
    );
    expect(isStageAdvancing({ source: 'MANUAL', parentRunId: null, agentType: 'IMPLEMENT' })).toBe(
      true,
    );
  });

  it('allows a stage child run alongside a foreman parent run for one work item', () => {
    const { sqlite, db, events } = fixture();
    const item = makeItem(db);
    // The foreman parent run is the initial decision dispatch.
    db.insert(runsTable)
      .values({
        id: 'run_foreman',
        uid: 'uid_run_foreman',
        factoryId: 'fac_1',
        workItemId: item.id,
        parentRunId: null,
        agentId: 'agt_foreman_1',
        title: 'Foreman',
        prompt: 'decide',
        stage: 'TRIAGE',
        status: 'INPROGRESS',
        source: 'FOREMAN',
        harness: 'demo',
        queuedAt: '2026-01-01T00:00:00.000Z',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      })
      .run();
    const child = enqueueRun(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_impl_1',
      stage: 'IMPLEMENT',
      title: 'Implement',
      prompt: 'do it',
    });
    expect(child.status).toBe('QUEUED');
    sqlite.close();
  });

  it('writes a run.claimed audit row in the same transaction as the claim', () => {
    const { sqlite, db, events } = fixture();
    const item = makeItem(db);
    const run = enqueueRun(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_impl_1',
      stage: 'IMPLEMENT',
      title: 'r',
      prompt: 'p',
    });
    claimNextRun(db);
    const claimed = db
      .select()
      .from(auditLog)
      .all()
      .filter((row) => row.action === 'run.claimed' && row.subjectId === run.id);
    expect(claimed).toHaveLength(1);
    sqlite.close();
  });

  it('writes a run.started audit row when a run starts', () => {
    const { sqlite, db, events } = fixture();
    const item = makeItem(db);
    const run = enqueueRun(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_impl_1',
      stage: 'IMPLEMENT',
      title: 'r',
      prompt: 'p',
    });
    startRun(db, run.id);
    const started = db
      .select()
      .from(auditLog)
      .all()
      .filter((row) => row.action === 'run.started' && row.subjectId === run.id);
    expect(started).toHaveLength(1);
    sqlite.close();
  });

  it('persists the harness result fields and audits run.finished', () => {
    const { sqlite, db, events } = fixture();
    const item = makeItem(db);
    sqlite.prepare("update work_items set stage='IMPLEMENT' where id=?").run(item.id);
    const run = enqueueRun(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_impl_1',
      stage: 'IMPLEMENT',
      title: 'r',
      prompt: 'p',
    });
    const pr = openLocalPr(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      runId: null,
      repositoryId: 'repo_1',
      title: 'Add refunds',
      branch: 'factory/abc-implement',
      baseBranch: 'main',
    });
    const finished = finishRun(db, events, run.id, {
      status: 'SUCCEEDED',
      advanceTo: 'REVIEW',
      branch: 'factory/abc-implement',
      baseBranch: 'main',
      commitSha: 'a'.repeat(40),
      pullRequestId: pr.id,
      inputTokens: 120,
      outputTokens: 40,
      costCents: 7,
    });
    expect(finished.branch).toBe('factory/abc-implement');
    expect(finished.commitSha).toBe('a'.repeat(40));
    expect(finished.pullRequestId).toBe(pr.id);
    expect(finished.inputTokens).toBe(120);
    expect(finished.outputTokens).toBe(40);
    expect(finished.costCents).toBe(7);
    const audited = db
      .select()
      .from(auditLog)
      .all()
      .filter((row) => row.action === 'run.finished' && row.subjectId === run.id);
    expect(audited).toHaveLength(1);
    sqlite.close();
  });

  it('moves the work item to FAILED when a run fails', () => {
    const { sqlite, db, events } = fixture();
    const item = makeItem(db);
    sqlite.prepare("update work_items set stage='IMPLEMENT' where id=?").run(item.id);
    const run = enqueueRun(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_impl_1',
      stage: 'IMPLEMENT',
      title: 'r',
      prompt: 'p',
    });
    finishRun(db, events, run.id, { status: 'FAILED', error: 'boom' });
    const row = db.select().from(workItems).where(eq(workItems.id, item.id)).get()!;
    expect(row.status).toBe('FAILED');
    sqlite.close();
  });

  it('does not clobber a work item already advanced to a terminal stage on failure', () => {
    const { sqlite, db, events } = fixture();
    const item = makeItem(db);
    sqlite
      .prepare("update work_items set stage='COMPLETE', status='COMPLETE' where id=?")
      .run(item.id);
    const run = enqueueRun(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_impl_1',
      stage: 'IMPLEMENT',
      title: 'r',
      prompt: 'p',
    });
    finishRun(db, events, run.id, { status: 'FAILED', error: 'late failure' });
    const row = db.select().from(workItems).where(eq(workItems.id, item.id)).get()!;
    expect(row.stage).toBe('COMPLETE');
    expect(row.status).toBe('COMPLETE');
    sqlite.close();
  });

  it('writes a run.recovered audit row when a stale run is recovered', () => {
    const { sqlite, db, events } = fixture();
    const item = makeItem(db);
    const run = enqueueRun(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_impl_1',
      stage: 'IMPLEMENT',
      title: 'r',
      prompt: 'p',
    });
    claimNextRun(db);
    sqlite
      .prepare("update runs set started_at='2020-01-01T00:00:00.000Z' where id=?")
      .run(run.id);
    recoverStaleRuns(db, events, { timeoutMs: 15 * 60 * 1000 });
    const recovered = db
      .select()
      .from(auditLog)
      .all()
      .filter((row) => row.action === 'run.recovered' && row.subjectId === run.id);
    expect(recovered).toHaveLength(1);
    sqlite.close();
  });
});

describe('run retry', () => {
  function failedRun(
    db: ReturnType<typeof fixture>['db'],
    events: ReturnType<typeof fixture>['events'],
    overrides: {
      source?: 'MANUAL' | 'VERIFY' | 'FOREMAN';
      stage?: 'IMPLEMENT' | 'VERIFY';
      agentId?: string;
      specApproved?: boolean;
      branch?: string;
    } = {},
  ) {
    const item = makeItem(db);
    db.update(workItems)
      .set({ stage: overrides.stage === 'VERIFY' ? 'REVIEW' : 'IMPLEMENT' })
      .where(eq(workItems.id, item.id))
      .run();
    // A retry of IMPLEMENT passes the same §8.4 gate as a fresh dispatch.
    if ((overrides.stage ?? 'IMPLEMENT') === 'IMPLEMENT' && overrides.specApproved !== false) {
      createSpecReview(db, { workItemId: item.id, status: 'APPROVED', requestedBy: 'usr_1' });
    }
    const run = enqueueRun(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: overrides.agentId ?? 'agt_impl_1',
      stage: overrides.stage ?? 'IMPLEMENT',
      title: 'Implement',
      prompt: 'do it',
      source: overrides.source,
      harness: 'openai',
      branch: overrides.branch,
      baseBranch: 'develop',
    });
    const failed = finishRun(db, events, run.id, {
      status: 'FAILED',
      error: 'workspace setup failed',
    });
    return { item, run, failed };
  }

  it('re-dispatches a failed run with its original title, prompt and configuration', () => {
    const { sqlite, db, events } = fixture();
    const { item, run, failed } = failedRun(db, events);

    const retry = retryRun(db, events, { run: failed, actorUserId: 'usr_1' });

    expect(retry.status).toBe('QUEUED');
    expect(retry.source).toBe('RETRY');
    expect(retry.parentRunId).toBe(run.id);
    expect(retry.title).toBe('Implement');
    expect(retry.prompt).toBe('do it');
    expect(retry.harness).toBe('openai');
    expect(retry.baseBranch).toBe('develop');
    expect(retry.createdByUserId).toBe('usr_1');
    expect(retry.metadata.retryOf).toBe(run.uid);
    // The work item keeps the title it was created with.
    const stored = db.select().from(workItems).where(eq(workItems.id, item.id)).get()!;
    expect(stored.title).toBe('t');
    expect(stored.stage).toBe('IMPLEMENT');
    expect(stored.status).toBe('FAILED');
    sqlite.close();
  });

  it('keeps the failed run branch instead of recomputing it', () => {
    const { sqlite, db, events } = fixture();
    const { failed } = failedRun(db, events, { branch: 'factory/keep-this-branch' });
    expect(failed.branch).toBe('factory/keep-this-branch');

    const retry = retryRun(db, events, { run: failed, actorUserId: 'usr_1' });

    expect(retry.branch).toBe('factory/keep-this-branch');
    sqlite.close();
  });

  it('refuses a retry whose agent is disabled', () => {
    const { sqlite, db, events } = fixture();
    const { failed } = failedRun(db, events);
    db.update(agents).set({ enabled: false }).where(eq(agents.id, 'agt_impl_1')).run();

    expect(retryBlockReason(db, failed)).toMatch(/Agent is disabled; enable it before retrying/);
    expect(() => retryRun(db, events, { run: failed, actorUserId: 'usr_1' })).toThrowError(
      /Agent is disabled/,
    );
    sqlite.close();
  });

  it('refuses a retry whose agent no longer exists', () => {
    const { sqlite, db, events } = fixture();
    const { failed } = failedRun(db, events);
    const orphaned = { ...failed, agentId: 'agt_missing' };

    expect(retryBlockReason(db, orphaned)).toMatch(/Agent not found/);
    expect(() => retryRun(db, events, { run: orphaned, actorUserId: 'usr_1' })).toThrowError(
      /Agent not found/,
    );
    sqlite.close();
  });

  it('records the retry on both timelines and audits the new run as RETRY', () => {
    const { sqlite, db, events } = fixture();
    const { run, failed } = failedRun(db, events);

    const retry = retryRun(db, events, { run: failed, actorUserId: 'usr_1' });

    const originalEvents = db
      .select()
      .from(runEvents)
      .all()
      .filter((row) => row.runId === run.id);
    expect(originalEvents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'retry',
          payload: JSON.stringify({ runUid: retry.uid }),
        }),
      ]),
    );
    const retryEvents = db
      .select()
      .from(runEvents)
      .all()
      .filter((row) => row.runId === retry.id);
    expect(retryEvents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'retry',
          payload: JSON.stringify({ parentRunUid: run.uid }),
        }),
      ]),
    );
    const audited = db
      .select()
      .from(auditLog)
      .all()
      .filter((row) => row.action === 'run.created' && row.subjectId === retry.id);
    expect(audited).toHaveLength(1);
    expect(audited[0]?.actorUserId).toBe('usr_1');
    expect(JSON.parse(audited[0]?.detail ?? '{}')).toMatchObject({
      stage: 'IMPLEMENT',
      source: 'RETRY',
    });
    sqlite.close();
  });

  it('allows a retry of a failed retry without changing the title', () => {
    const { sqlite, db, events } = fixture();
    const { run, failed } = failedRun(db, events);
    const first = retryRun(db, events, { run: failed, actorUserId: 'usr_1' });
    const failedFirst = finishRun(db, events, first.id, {
      status: 'FAILED',
      error: 'workspace setup failed',
    });

    const second = retryRun(db, events, { run: failedFirst, actorUserId: 'usr_1' });

    expect(second.source).toBe('RETRY');
    expect(second.parentRunId).toBe(first.id);
    expect(second.title).toBe('Implement');
    expect(retryBlockReason(db, failedFirst)).toBeNull();
    expect(run.title).toBe('Implement');
    sqlite.close();
  });

  it('refuses to retry a run that has not failed', () => {
    const { sqlite, db, events } = fixture();
    const item = makeItem(db);
    db.update(workItems).set({ stage: 'IMPLEMENT' }).where(eq(workItems.id, item.id)).run();
    const queued = enqueueRun(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_impl_1',
      stage: 'IMPLEMENT',
      title: 'Implement',
      prompt: 'do it',
    });

    expect(retryBlockReason(db, queued)).toMatch(/only a FAILED run can be retried/);
    expect(() => retryRun(db, events, { run: queued, actorUserId: 'usr_1' })).toThrowError(
      /only a FAILED run can be retried/,
    );
    sqlite.close();
  });

  it('refuses to retry a VERIFY run because it does not advance the stage', () => {
    const { sqlite, db, events } = fixture();
    const { failed } = failedRun(db, events, {
      source: 'VERIFY',
      stage: 'VERIFY',
      agentId: 'agt_verify_1',
    });

    expect(retryBlockReason(db, failed)).toMatch(/VERIFY run is a review sub-run/);
    expect(() => retryRun(db, events, { run: failed, actorUserId: 'usr_1' })).toThrowError(
      /VERIFY run is a review sub-run/,
    );
    sqlite.close();
  });

  it('refuses a retry once the work item has moved on or finished', () => {
    const { sqlite, db, events } = fixture();
    const { item, failed } = failedRun(db, events);

    db.update(workItems).set({ stage: 'REVIEW' }).where(eq(workItems.id, item.id)).run();
    expect(retryBlockReason(db, failed)).toMatch(/moved to REVIEW/);

    db.update(workItems)
      .set({ stage: 'COMPLETE', status: 'COMPLETE' })
      .where(eq(workItems.id, item.id))
      .run();
    expect(retryBlockReason(db, failed)).toMatch(/already COMPLETE/);
    sqlite.close();
  });

  it('refuses to retry a benchmark trial run', () => {
    const { sqlite, db, events } = fixture();
    const item = createWorkItem(db, {
      factoryId: 'fac_1',
      requesterUserId: 'usr_1',
      title: 'Trial',
      prompt: 'p',
      sourceRef: { benchmarkRunId: 'br_1' },
    });
    db.update(workItems).set({ stage: 'IMPLEMENT' }).where(eq(workItems.id, item.id)).run();
    const run = enqueueRun(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_impl_1',
      stage: 'IMPLEMENT',
      title: 'Trial run',
      prompt: 'p',
    });
    const failed = finishRun(db, events, run.id, { status: 'FAILED', error: 'boom' });

    expect(retryBlockReason(db, failed)).toMatch(/Benchmark trial runs cannot be retried/);
    sqlite.close();
  });

  it('refuses to retry a seeded demo run', () => {
    const { sqlite, db, events } = fixture();
    const item = makeItem(db);
    db.update(workItems).set({ stage: 'IMPLEMENT' }).where(eq(workItems.id, item.id)).run();
    createSpecReview(db, { workItemId: item.id, status: 'APPROVED', requestedBy: 'usr_1' });
    const run = enqueueRun(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_impl_1',
      stage: 'IMPLEMENT',
      title: 'Implement',
      prompt: 'do it',
      metadata: { seeded: true },
    });
    const failed = finishRun(db, events, run.id, { status: 'FAILED', error: 'boom' });

    expect(retryBlockReason(db, failed)).toMatch(/Seeded demo runs cannot be retried/);
    expect(() => retryRun(db, events, { run: failed, actorUserId: 'usr_1' })).toThrowError(
      /Seeded demo runs cannot be retried/,
    );
    sqlite.close();
  });

  it('refuses a retry while a human checkpoint is open', () => {
    const { sqlite, db, events } = fixture();
    const { item, failed } = failedRun(db, events);
    db.update(workItems)
      .set({ status: 'WAITING_ON_HUMAN', checkpoint: 'SPEC_APPROVAL' })
      .where(eq(workItems.id, item.id))
      .run();

    expect(retryBlockReason(db, failed)).toMatch(/waiting on a human checkpoint/);
    expect(() => retryRun(db, events, { run: failed, actorUserId: 'usr_1' })).toThrowError(
      /waiting on a human checkpoint/,
    );
    sqlite.close();
  });

  it('refuses an IMPLEMENT retry without an approved spec', () => {
    const { sqlite, db, events } = fixture();
    const { failed } = failedRun(db, events, { specApproved: false });

    expect(retryBlockReason(db, failed)).toMatch(/no approved spec/);
    expect(() => retryRun(db, events, { run: failed, actorUserId: 'usr_1' })).toThrowError(
      /no approved spec/,
    );
    sqlite.close();
  });

  it('reports a missing work item as a 404, not a conflict', () => {
    const { sqlite, db, events } = fixture();
    const { failed } = failedRun(db, events);
    const orphaned = { ...failed, workItemId: 'wi_missing' };

    let caught: unknown;
    try {
      retryBlockReason(db, orphaned);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(AppError);
    expect(caught).toMatchObject({ code: 'resource_not_found', statusCode: 404 });
    expect(() => retryRun(db, events, { run: orphaned, actorUserId: 'usr_1' })).toThrowError(
      'Work item not found',
    );
    sqlite.close();
  });

  it('reports the status-only message for a seeded run that has not failed', () => {
    const { sqlite, db, events } = fixture();
    const item = makeItem(db);
    db.update(workItems).set({ stage: 'IMPLEMENT' }).where(eq(workItems.id, item.id)).run();
    createSpecReview(db, { workItemId: item.id, status: 'APPROVED', requestedBy: 'usr_1' });
    const queued = enqueueRun(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_impl_1',
      stage: 'IMPLEMENT',
      title: 'Seeded',
      prompt: 'p',
      metadata: { seeded: true },
    });

    expect(retryBlockReason(db, queued)).toBe('Run is QUEUED; only a FAILED run can be retried');
    sqlite.close();
  });

  it('classifies a retry by the run it replaces', () => {
    const foreman = { source: 'FOREMAN' as const, parentRunId: null, agentType: 'FOREMAN' };
    expect(
      isStageAdvancing({
        source: 'RETRY',
        parentRunId: 'run_parent',
        agentType: 'FOREMAN',
        parent: foreman,
      }),
    ).toBe(false);
    const implement = { source: 'MANUAL' as const, parentRunId: null, agentType: 'IMPLEMENT' };
    expect(
      isStageAdvancing({
        source: 'RETRY',
        parentRunId: 'run_parent',
        agentType: 'IMPLEMENT',
        parent: implement,
      }),
    ).toBe(true);
  });

  it('keeps a retried foreman intake run out of the stage-advancing set', () => {
    const { sqlite, db, events } = fixture();
    const item = makeItem(db);
    const intake = enqueueRun(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_foreman_1',
      stage: 'TRIAGE',
      title: 'Foreman decision',
      prompt: 'p',
      source: 'FOREMAN',
    });
    const failed = finishRun(db, events, intake.id, { status: 'FAILED', error: 'intake failed' });

    const retry = retryRun(db, events, { run: failed, actorUserId: 'usr_1' });

    expect(retry.status).toBe('QUEUED');
    expect(hasActiveStageAdvancingRun(db, item.id)).toBe(false);
    // The retried intake run must not block a stage-advancing run, just as the
    // foreman run it replaced did not.
    const spec = enqueueRun(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_impl_1',
      stage: 'IMPLEMENT',
      title: 'Implement',
      prompt: 'p',
    });
    expect(spec.status).toBe('QUEUED');
    sqlite.close();
  });

  it('keeps a retried stage run stage-advancing', () => {
    const { sqlite, db, events } = fixture();
    const { failed } = failedRun(db, events);

    const retry = retryRun(db, events, { run: failed, actorUserId: 'usr_1' });

    expect(retry.status).toBe('QUEUED');
    expect(hasActiveStageAdvancingRun(db, failed.workItemId)).toBe(true);
    sqlite.close();
  });

  it('leaves no retry run behind when a retry event cannot be written', () => {
    const { sqlite, db, events } = fixture();
    const { failed } = failedRun(db, events);
    // A parent row that is not in the database makes the parent's retry event
    // fail its foreign key after the retry row is inserted, so the retry and
    // both events must roll back together.
    const ghost = { ...failed, id: 'run_ghost', uid: 'uid_run_ghost' };

    expect(() => retryRun(db, events, { run: ghost, actorUserId: 'usr_1' })).toThrowError(
      /FOREIGN KEY/,
    );
    expect(
      db
        .select()
        .from(runsTable)
        .all()
        .filter((row) => row.source === 'RETRY'),
    ).toHaveLength(0);
    expect(
      db
        .select()
        .from(runEvents)
        .all()
        .filter((row) => row.type === 'retry'),
    ).toHaveLength(0);
    const created = db
      .select()
      .from(auditLog)
      .all()
      .filter((row) => row.action === 'run.created');
    expect(created).toHaveLength(1);
    sqlite.close();
  });

  it('refuses a retry for the same gate the dispatcher enforces', () => {
    const { sqlite, db, events } = fixture();
    const { item, failed } = failedRun(db, events);
    db.update(workItems)
      .set({ status: 'WAITING_ON_HUMAN', checkpoint: 'SPEC_APPROVAL' })
      .where(eq(workItems.id, item.id))
      .run();

    const gateInput = {
      workItemId: item.id,
      stage: 'IMPLEMENT' as const,
      checkpoint: 'SPEC_APPROVAL' as const,
      status: 'WAITING_ON_HUMAN',
      isBenchmark: false,
    };
    expect(dispatchGateFor(db, gateInput)).toBe('human_checkpoint');
    expect(retryBlockReason(db, failed)).toMatch(/waiting on a human checkpoint/);
    expect(nextDispatchFor(db, { factoryId: 'fac_1', ...gateInput })).toBeNull();
    sqlite.close();
  });
});

describe('run queue review regressions', () => {
  it('rejects a work item that belongs to another factory', () => {
    const { sqlite, db, events } = fixture();
    const otherItem = makeItem(db, 'fac_2');
    expect(() =>
      enqueueRun(db, events, {
        factoryId: 'fac_1',
        workItemId: otherItem.id,
        agentId: 'agt_impl_1',
        stage: 'IMPLEMENT',
        title: 'cross factory',
        prompt: 'p',
      }),
    ).toThrowError(/does not belong to this factory/i);
    sqlite.close();
  });

  it('lets the foreman make the initial TRIAGE decision', () => {
    const { sqlite, db, events } = fixture();
    const item = makeItem(db);
    const run = enqueueRun(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_foreman_1',
      stage: 'TRIAGE',
      title: 'Foreman decision',
      prompt: 'p',
      source: 'FOREMAN',
    });
    expect(run.status).toBe('QUEUED');
    expect(run.source).toBe('FOREMAN');
    sqlite.close();
  });

  it('still rejects a foreman run for a stage other than TRIAGE', () => {
    const { sqlite, db, events } = fixture();
    const item = makeItem(db);
    expect(() =>
      enqueueRun(db, events, {
        factoryId: 'fac_1',
        workItemId: item.id,
        agentId: 'agt_foreman_1',
        stage: 'IMPLEMENT',
        title: 'foreman implements',
        prompt: 'p',
      }),
    ).toThrowError(/cannot run a IMPLEMENT stage/i);
    sqlite.close();
  });

  it('lets the foreman intake run advance the item out of TRIAGE', () => {
    const { sqlite, db, events } = fixture();
    const item = makeItem(db);
    const run = enqueueRun(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_foreman_1',
      stage: 'TRIAGE',
      title: 'Foreman decision',
      prompt: 'p',
      source: 'FOREMAN',
    });
    claimNextRun(db);
    finishRun(db, events, run.id, { status: 'SUCCEEDED', advanceTo: 'SPEC' });
    const row = db.select().from(workItems).where(eq(workItems.id, item.id)).get()!;
    expect(row.stage).toBe('SPEC');
    sqlite.close();
  });

  it('does not let a VERIFY child run advance the work item', () => {
    const { sqlite, db, events } = fixture();
    const item = makeItem(db);
    sqlite.prepare("update work_items set stage='REVIEW' where id=?").run(item.id);
    const run = enqueueRun(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_verify_1',
      stage: 'VERIFY',
      title: 'verify',
      prompt: 'p',
      source: 'VERIFY',
    });
    finishRun(db, events, run.id, { status: 'SUCCEEDED', advanceTo: 'COMPLETE' });
    const row = db.select().from(workItems).where(eq(workItems.id, item.id)).get()!;
    expect(row.stage).toBe('REVIEW');
    sqlite.close();
  });

  it('does not advance an item another run already moved on', () => {
    const { sqlite, db, events } = fixture();
    const item = makeItem(db);
    sqlite.prepare("update work_items set stage='SPEC' where id=?").run(item.id);
    const run = enqueueRun(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_impl_1',
      stage: 'IMPLEMENT',
      title: 'stale implement',
      prompt: 'p',
    });
    // The item is in SPEC, not the run's IMPLEMENT stage: a late completion must
    // not drag it backwards or forwards.
    finishRun(db, events, run.id, { status: 'SUCCEEDED', advanceTo: 'REVIEW' });
    const row = db.select().from(workItems).where(eq(workItems.id, item.id)).get()!;
    expect(row.stage).toBe('SPEC');
    sqlite.close();
  });

  it('ignores a second finish so side effects are applied once', () => {
    const { sqlite, db, events } = fixture();
    const item = makeItem(db);
    sqlite.prepare("update work_items set stage='IMPLEMENT' where id=?").run(item.id);
    const run = enqueueRun(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_impl_1',
      stage: 'IMPLEMENT',
      title: 'r',
      prompt: 'p',
    });
    finishRun(db, events, run.id, { status: 'FAILED', error: 'first' });
    finishRun(db, events, run.id, { status: 'FAILED', error: 'second' });
    const attention = db.select().from(attentionItems).all();
    expect(attention).toHaveLength(1);
    const audited = db
      .select()
      .from(auditLog)
      .all()
      .filter((row) => row.action === 'run.finished' && row.subjectId === run.id);
    expect(audited).toHaveLength(1);
    const row = db.select().from(runsTable).where(eq(runsTable.id, run.id)).get()!;
    expect(row.error).toBe('first');
    sqlite.close();
  });

  it('hands the work item back to a human when its run is cancelled or interrupted', () => {
    // Nothing claims a run that is not QUEUED, so an item left ACTIVE with a
    // stopped run can never progress. §9.4 reserves CANCELLED for a human
    // cancelling the work item itself, so a stopped run parks the item at
    // WAITING_ON_HUMAN/QUESTION with a QUESTION attention for the human to
    // steer it, and never invents a CANCELLED item or a BLOCKED defect.
    for (const status of ['CANCELLED', 'INTERRUPTED'] as const) {
      const { sqlite, db, events } = fixture();
      const item = makeItem(db);
      sqlite.prepare("update work_items set stage='IMPLEMENT' where id=?").run(item.id);
      const run = enqueueRun(db, events, {
        factoryId: 'fac_1',
        workItemId: item.id,
        agentId: 'agt_impl_1',
        stage: 'IMPLEMENT',
        title: 'r',
        prompt: 'p',
      });
      claimNextRun(db);
      finishRun(db, events, run.id, { status });
      const row = db.select().from(workItems).where(eq(workItems.id, item.id)).get()!;
      expect(row.status).toBe('WAITING_ON_HUMAN');
      expect(row.checkpoint).toBe('QUESTION');
      expect(row.stage).toBe('IMPLEMENT');
      const kinds = db
        .select()
        .from(attentionItems)
        .where(eq(attentionItems.workItemId, item.id))
        .all()
        .map((attention) => attention.kind);
      expect(kinds).toEqual(['QUESTION']);
      sqlite.close();
    }
  });

  it('does not resurrect a terminal run when started again', () => {
    const { sqlite, db, events } = fixture();
    const item = makeItem(db);
    const run = enqueueRun(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_impl_1',
      stage: 'IMPLEMENT',
      title: 'r',
      prompt: 'p',
    });
    finishRun(db, events, run.id, { status: 'CANCELLED' });
    const restarted = startRun(db, run.id);
    expect(restarted!.status).toBe('CANCELLED');
    sqlite.close();
  });

  it('fails the work item when stale-run recovery reclaims its run', () => {
    const { sqlite, db, events } = fixture();
    const item = makeItem(db);
    sqlite.prepare("update work_items set stage='IMPLEMENT' where id=?").run(item.id);
    const run = enqueueRun(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_impl_1',
      stage: 'IMPLEMENT',
      title: 'r',
      prompt: 'p',
    });
    claimNextRun(db);
    sqlite
      .prepare("update runs set started_at='2020-01-01T00:00:00.000Z' where id=?")
      .run(run.id);
    recoverStaleRuns(db, events, { timeoutMs: 15 * 60 * 1000 });
    const row = db.select().from(workItems).where(eq(workItems.id, item.id)).get()!;
    expect(row.status).toBe('FAILED');
    sqlite.close();
  });

  it('marks the work item failed for a failed VERIFY run', () => {
    const { sqlite, db, events } = fixture();
    const item = makeItem(db);
    sqlite.prepare("update work_items set stage='REVIEW' where id=?").run(item.id);
    const run = enqueueRun(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_verify_1',
      stage: 'VERIFY',
      title: 'verify',
      prompt: 'p',
      source: 'VERIFY',
    });
    finishRun(db, events, run.id, { status: 'FAILED', error: 'tests failed' });
    const row = db.select().from(workItems).where(eq(workItems.id, item.id)).get()!;
    expect(row.status).toBe('FAILED');
    sqlite.close();
  });

  it('stamps a timeout on the run when it starts', () => {
    const { sqlite, db, events } = fixture();
    const item = makeItem(db);
    const run = enqueueRun(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_impl_1',
      stage: 'IMPLEMENT',
      title: 'r',
      prompt: 'p',
    });
    const started = startRun(db, run.id, { timeoutMs: 60_000 });
    expect(started!.timeoutAt).toBeTruthy();
    expect(new Date(started!.timeoutAt!).getTime()).toBeGreaterThan(Date.now() - 1000);
    sqlite.close();
  });
});
