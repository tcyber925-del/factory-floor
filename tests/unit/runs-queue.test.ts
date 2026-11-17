import { describe, expect, it } from 'vitest';
import {
  claimNextRun,
  enqueueRun,
  recoverStaleRuns,
  recordRunEvent,
} from '../../src/core/runs';
import { createWorkItem } from '../../src/core/work-items';
import { createDb } from '../../src/db/client';
import { migrate } from '../../src/db/migrate';
import { attentionItems, runEvents } from '../../src/db/schema';
import { EventBus } from '../../src/server/events';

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
  for (const [id, factory, type] of [
    ['agt_impl_1', 'fac_1', 'IMPLEMENT'],
    ['agt_impl_2', 'fac_2', 'IMPLEMENT'],
    ['agt_verify_1', 'fac_1', 'VERIFY'],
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
});
