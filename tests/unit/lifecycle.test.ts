import { describe, expect, it } from 'vitest';
import {
  bumpRevision,
  createWorkItem,
  transitionWorkItem,
  updateWorkItem,
} from '../../src/core/work-items';
import { createDb } from '../../src/db/client';
import { migrate } from '../../src/db/migrate';
import { isBenchmarkWorkItem, nextDispatchFor } from '../../src/core/orchestrator/lifecycle';
import { createSpecReview } from '../../src/core/orchestrator/gates';
import { auditLog, workItems } from '../../src/db/schema';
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
  const item = createWorkItem(db, {
    factoryId: 'fac_1',
    requesterUserId: 'usr_1',
    title: 'Ship it',
    prompt: 'Ship the thing',
  });
  const events = new EventBus();
  const seen: string[] = [];
  events.subscribe((event) => seen.push(event.type));
  return { sqlite, db, item, events, seen };
}

describe('work-item transition core', () => {
  it('applies a legal transition and writes one audit row and one event', () => {
    const { sqlite, db, item, events, seen } = fixture();
    const updated = transitionWorkItem(db, events, {
      workItemId: item.id,
      actorUserId: 'usr_1',
      toStage: 'SPEC',
      toCheckpoint: 'SPEC_APPROVAL',
      reason: 'spec ready for review',
    });
    expect(updated.stage).toBe('SPEC');
    expect(updated.status).toBe('WAITING_ON_HUMAN');
    expect(updated.checkpoint).toBe('SPEC_APPROVAL');
    const audits = db.select().from(auditLog).all().filter((r) => r.action === 'work_item.transitioned');
    expect(audits).toHaveLength(1);
    expect(seen.filter((t) => t === 'work_item.updated')).toHaveLength(1);
    sqlite.close();
  });

  it('rejects an illegal stage transition and mutates nothing', () => {
    const { sqlite, db, item, events } = fixture();
    transitionWorkItem(db, events, {
      workItemId: item.id,
      actorUserId: 'usr_1',
      toStage: 'COMPLETE',
      reason: 'done',
    });
    expect(() =>
      transitionWorkItem(db, events, {
        workItemId: item.id,
        actorUserId: 'usr_1',
        toStage: 'TRIAGE',
        reason: 'reopen',
      }),
    ).toThrowError(/Illegal stage transition/);
    expect(db.select().from(auditLog).all().filter((r) => r.action === 'work_item.transitioned')).toHaveLength(1);
    sqlite.close();
  });

  it('forces WAITING_ON_HUMAN for a checkpoint and restores ACTIVE when cleared', () => {
    const { sqlite, db, item, events } = fixture();
    transitionWorkItem(db, events, {
      workItemId: item.id,
      actorUserId: 'usr_1',
      toStage: 'SPEC',
      toCheckpoint: 'SPEC_APPROVAL',
      reason: 'await approval',
    });
    const cleared = transitionWorkItem(db, events, {
      workItemId: item.id,
      actorUserId: 'usr_1',
      toCheckpoint: 'NONE',
      reason: 'approved',
    });
    expect(cleared.checkpoint).toBe('NONE');
    expect(cleared.status).toBe('ACTIVE');
    sqlite.close();
  });

  it('sets completed_at on the first terminal transition and is idempotent', () => {
    const { sqlite, db, item, events } = fixture();
    const done = transitionWorkItem(db, events, {
      workItemId: item.id,
      actorUserId: 'usr_1',
      toStage: 'COMPLETE',
      reason: 'merged',
    });
    expect(done.status).toBe('COMPLETE');
    expect(done.completedAt).not.toBeNull();
    const again = transitionWorkItem(db, events, {
      workItemId: item.id,
      actorUserId: 'usr_1',
      toStage: 'COMPLETE',
      reason: 'merged again',
    });
    expect(again.completedAt).toBe(done.completedAt);
    sqlite.close();
  });

  it('lets a FAILED status through and keeps a blocked stage', () => {
    const { sqlite, db, item, events } = fixture();
    const blocked = transitionWorkItem(db, events, {
      workItemId: item.id,
      actorUserId: 'usr_1',
      toStatus: 'BLOCKED',
      reason: 'needs a decision',
    });
    expect(blocked.status).toBe('BLOCKED');
    expect(blocked.stage).toBe('TRIAGE');
    sqlite.close();
  });

  it('records cancelled_at and keeps the stage on a cancellation', () => {
    const { sqlite, db, item, events } = fixture();
    const cancelled = transitionWorkItem(db, events, {
      workItemId: item.id,
      actorUserId: 'usr_1',
      toStage: 'CANCELLED',
      reason: 'no longer needed',
    });
    expect(cancelled.status).toBe('CANCELLED');
    const row = db.select().from(workItems).all().find((r) => r.id === item.id)!;
    expect(row.cancelledAt).not.toBeNull();
    expect(row.completedAt).toBeNull();
    sqlite.close();
  });

  it('refuses a fourth revision', () => {
    const { sqlite, db, item } = fixture();
    bumpRevision(db, item.id, 'usr_1');
    bumpRevision(db, item.id, 'usr_1');
    bumpRevision(db, item.id, 'usr_1');
    expect(() => bumpRevision(db, item.id, 'usr_1')).toThrowError(/Maximum revisions/);
    sqlite.close();
  });

  it('keeps the original cancelled_at on a repeat CANCELLED transition', () => {
    const { sqlite, db, item, events } = fixture();
    transitionWorkItem(db, events, {
      workItemId: item.id,
      actorUserId: 'usr_1',
      toStage: 'CANCELLED',
      reason: 'no longer needed',
    });
    const first = db.select().from(workItems).all().find((r) => r.id === item.id)!;
    expect(first.cancelledAt).not.toBeNull();
    transitionWorkItem(db, events, {
      workItemId: item.id,
      actorUserId: 'usr_1',
      toStage: 'CANCELLED',
      reason: 'still cancelled',
    });
    const second = db.select().from(workItems).all().find((r) => r.id === item.id)!;
    expect(second.cancelledAt).toBe(first.cancelledAt);
    sqlite.close();
  });

  it('keeps a non-NONE checkpoint with WAITING_ON_HUMAN on a stage-only transition', () => {
    const { sqlite, db, item, events } = fixture();
    transitionWorkItem(db, events, {
      workItemId: item.id,
      actorUserId: 'usr_1',
      toStage: 'SPEC',
      toCheckpoint: 'SPEC_APPROVAL',
      reason: 'await approval',
    });
    // No toCheckpoint on this hop: the resolved checkpoint must drive the status.
    const moved = transitionWorkItem(db, events, {
      workItemId: item.id,
      actorUserId: 'usr_1',
      toStage: 'IMPLEMENT',
      reason: 'approved',
    });
    expect(moved.checkpoint).toBe('SPEC_APPROVAL');
    expect(moved.status).toBe('WAITING_ON_HUMAN');
    sqlite.close();
  });

  it('does not audit or publish a repeat identical terminal transition', () => {
    const { sqlite, db, item, events, seen } = fixture();
    transitionWorkItem(db, events, {
      workItemId: item.id,
      actorUserId: 'usr_1',
      toStage: 'COMPLETE',
      reason: 'merged',
    });
    const auditsAfterFirst = db.select().from(auditLog).all().filter((r) => r.action === 'work_item.transitioned');
    const eventsAfterFirst = seen.filter((t) => t === 'work_item.updated');
    expect(auditsAfterFirst).toHaveLength(1);
    expect(eventsAfterFirst).toHaveLength(1);

    const again = transitionWorkItem(db, events, {
      workItemId: item.id,
      actorUserId: 'usr_1',
      toStage: 'COMPLETE',
      reason: 'merged again',
    });
    expect(again.stage).toBe('COMPLETE');
    const auditsAfterSecond = db.select().from(auditLog).all().filter((r) => r.action === 'work_item.transitioned');
    expect(auditsAfterSecond).toHaveLength(1);
    expect(seen.filter((t) => t === 'work_item.updated')).toHaveLength(1);
    sqlite.close();
  });

  it('derives completed_at from an explicit terminal toStatus with no toStage', () => {
    const { sqlite, db, item, events } = fixture();
    const done = transitionWorkItem(db, events, {
      workItemId: item.id,
      actorUserId: 'usr_1',
      toStatus: 'COMPLETE',
      reason: 'done',
    });
    expect(done.status).toBe('COMPLETE');
    const row = db.select().from(workItems).all().find((r) => r.id === item.id)!;
    expect(row.completedAt).not.toBeNull();
    expect(row.cancelledAt).toBeNull();
    sqlite.close();
  });

  it('derives cancelled_at from an explicit terminal toStatus with no toStage', () => {
    const { sqlite, db, item, events } = fixture();
    transitionWorkItem(db, events, {
      workItemId: item.id,
      actorUserId: 'usr_1',
      toStatus: 'CANCELLED',
      reason: 'stop',
    });
    const row = db.select().from(workItems).all().find((r) => r.id === item.id)!;
    expect(row.cancelledAt).not.toBeNull();
    expect(row.completedAt).toBeNull();
    sqlite.close();
  });

  it('rejects a patch that tries to write stage, status, or checkpoint', () => {
    const { sqlite, db, item } = fixture();
    expect(() =>
      updateWorkItem(db, item.uid, 'usr_1', { stage: 'SPEC' } as never),
    ).toThrowError(/stage|status|checkpoint/i);
    expect(() =>
      updateWorkItem(db, item.uid, 'usr_1', { status: 'ACTIVE' } as never),
    ).toThrowError(/stage|status|checkpoint/i);
    expect(() =>
      updateWorkItem(db, item.uid, 'usr_1', { checkpoint: 'NONE' } as never),
    ).toThrowError(/stage|status|checkpoint/i);
    sqlite.close();
  });
});

describe('benchmark trial dispatch guard', () => {
  function withImplementAgent() {
    const fixtureResult = fixture();
    fixtureResult.sqlite
      .prepare(
        `insert into agents (id,uid,factory_id,name,display_name,agent_type,enabled,created_at,updated_at)
         values ('agt_1','a1b2c3d4-0001-4000-8000-000000000001','fac_1','implementer','Implementer','IMPLEMENT',1,'2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z')`,
      )
      .run();
    return fixtureResult;
  }

  it('reads the benchmark ids from the source ref, not the label', () => {
    expect(isBenchmarkWorkItem('{"benchmarkRunId":"bmr_1","trialId":"bmtl_1"}')).toBe(true);
    expect(isBenchmarkWorkItem('{"trialId":"bmtl_1"}')).toBe(false);
    expect(isBenchmarkWorkItem('{"benchmarkRunId":""}')).toBe(false);
    expect(isBenchmarkWorkItem('{"benchmarkRunId":42}')).toBe(false);
    // A hand-added label must not make an ordinary item non-dispatchable.
    expect(isBenchmarkWorkItem('["benchmark"]')).toBe(false);
    expect(isBenchmarkWorkItem('[]')).toBe(false);
    expect(isBenchmarkWorkItem('null')).toBe(false);
    expect(isBenchmarkWorkItem('not json')).toBe(false);
    expect(isBenchmarkWorkItem('')).toBe(false);
    expect(isBenchmarkWorkItem(null)).toBe(false);
    expect(isBenchmarkWorkItem(undefined)).toBe(false);
  });

  it('dispatches an ordinary IMPLEMENT item but never a benchmark trial', () => {
    const { sqlite, db, item } = withImplementAgent();
    createSpecReview(db, { workItemId: item.id, status: 'APPROVED', requestedBy: 'usr_1' });
    const ordinary = nextDispatchFor(db, {
      factoryId: 'fac_1',
      workItemId: item.id,
      stage: 'IMPLEMENT',
      checkpoint: 'NONE',
      status: 'ACTIVE',
      isBenchmark: false,
    });
    expect(ordinary?.stage).toBe('IMPLEMENT');

    const trial = nextDispatchFor(db, {
      factoryId: 'fac_1',
      workItemId: item.id,
      stage: 'IMPLEMENT',
      checkpoint: 'NONE',
      status: 'ACTIVE',
      isBenchmark: true,
    });
    expect(trial).toBeNull();
    sqlite.close();
  });

  it('refuses an IMPLEMENT dispatch until the spec is approved', () => {
    const { sqlite, db, item } = withImplementAgent();
    const input = {
      factoryId: 'fac_1',
      workItemId: item.id,
      stage: 'IMPLEMENT' as const,
      checkpoint: 'NONE' as const,
      status: 'ACTIVE',
      isBenchmark: false,
    };
    expect(nextDispatchFor(db, input)).toBeNull();
    createSpecReview(db, { workItemId: item.id, status: 'APPROVED', requestedBy: 'usr_1' });
    expect(nextDispatchFor(db, input)?.stage).toBe('IMPLEMENT');
    sqlite.close();
  });
});
