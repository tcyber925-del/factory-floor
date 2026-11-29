import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  computeMetrics,
  computeMetricsSeries,
  type MetricsRunBreakdown,
} from '../../src/core/metrics';
import {
  emptyBreakdown,
  readDailyMetrics,
  rebuildDailyMetrics,
  upsertDailyMetrics,
} from '../../src/core/metrics-cache';
import { enqueueRun, finishRun, onRunFinished } from '../../src/core/runs';
import { createDb } from '../../src/db/client';
import { migrate } from '../../src/db/migrate';
import { auditLog, metricsDaily, runs as runsTable, workItems } from '../../src/db/schema';
import { EventBus } from '../../src/server/events';

const START = '2026-01-01T00:00:00.000Z';
const JANUARY = { factoryId: 'fac_1', from: '2026-01-01', to: '2026-01-31' };

function fixture() {
  const { sqlite, db } = createDb(':memory:');
  migrate(sqlite);
  sqlite.exec(`
    insert into teams (id,name,slug,created_at) values ('team_demo','Acme','acme','${START}');
    insert into users (id,name,email,password_hash,avatar_color,created_at)
      values ('usr_1','Ada','ada@acme.dev','x','#000','${START}');
    insert into factories (id,uid,team_id,name,alias,created_at,updated_at) values
      ('fac_1','factory-1','team_demo','Payments','payments','${START}','${START}');
    insert into repositories (id,factory_id,owner,name,code_forge,default_branch,is_primary,created_at)
      values ('repo_1','fac_1','acme','payments','GITHUB','main',1,'${START}');
    insert into agents (id,uid,factory_id,name,display_name,agent_type,created_at,updated_at) values
      ('agt_impl','${randomUUID()}','fac_1','implement','Implement','IMPLEMENT','${START}','${START}');
  `);

  function addWorkItem(id: string): string {
    sqlite
      .prepare(
        `insert into work_items (id,uid,factory_id,title,prompt,created_at,updated_at)
         values (?,?,?,?,?,?,?)`,
      )
      .run(id, randomUUID(), 'fac_1', id, id, START, START);
    return id;
  }

  function addRun(input: {
    id: string;
    workItemId: string;
    queuedAt: string;
    status?: string;
    stage?: string;
  }): void {
    sqlite
      .prepare(
        `insert into runs (id,uid,factory_id,work_item_id,agent_id,title,prompt,stage,
           status,source,harness,model,cost_cents,queued_at,created_at,updated_at,metadata)
         values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        input.id,
        randomUUID(),
        'fac_1',
        input.workItemId,
        'agt_impl',
        input.id,
        input.id,
        input.stage ?? 'IMPLEMENT',
        input.status ?? 'SUCCEEDED',
        'MANUAL',
        'demo',
        'gpt-5',
        100,
        input.queuedAt,
        input.queuedAt,
        input.queuedAt,
        '{}',
      );
  }

  function addPr(input: {
    id: string;
    workItemId: string;
    createdAt: string;
    mergedAt?: string | null;
  }): void {
    sqlite
      .prepare(
        `insert into pull_requests (id,uid,factory_id,work_item_id,repository_id,number,title,
           branch,base_branch,status,human_push_count,created_at,merged_at)
         values (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        input.id,
        randomUUID(),
        'fac_1',
        input.workItemId,
        'repo_1',
        1,
        input.id,
        `factory/${input.id}`,
        'main',
        input.mergedAt ? 'MERGED' : 'OPEN',
        0,
        input.createdAt,
        input.mergedAt ?? null,
      );
  }

  return { sqlite, db, addWorkItem, addRun, addPr, events: new EventBus() };
}

function cacheRows(db: ReturnType<typeof fixture>['db']) {
  return db.select().from(metricsDaily).all().sort((a, b) => a.date.localeCompare(b.date));
}

function cacheAudit(db: ReturnType<typeof fixture>['db']) {
  return db
    .select()
    .from(auditLog)
    .where(eq(auditLog.action, 'metrics.cache_updated'))
    .all();
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('rebuildDailyMetrics', () => {
  it('writes one row per day with activity and records the rebuild once', () => {
    const { sqlite, db, addWorkItem, addRun } = fixture();
    const item = addWorkItem('wi_1');
    addRun({ id: 'run_a', workItemId: item, queuedAt: '2026-01-02T09:00:00.000Z' });
    addRun({ id: 'run_b', workItemId: item, queuedAt: '2026-01-03T09:00:00.000Z', status: 'FAILED' });
    addRun({ id: 'run_c', workItemId: item, queuedAt: '2026-01-03T11:00:00.000Z', stage: 'REVIEW' });

    const written = rebuildDailyMetrics(db, 'fac_1', 7, {
      now: new Date('2026-01-05T12:00:00.000Z'),
    });
    expect(written).toBe(2);

    const rows = cacheRows(db);
    expect(rows.map((row) => row.date)).toEqual(['2026-01-02', '2026-01-03']);
    expect(rows.map((row) => row.runs)).toEqual([1, 2]);
    const breakdown = JSON.parse(rows[1]?.runBreakdown ?? '{}') as MetricsRunBreakdown;
    expect(breakdown.byStatus).toEqual({ FAILED: 1, SUCCEEDED: 1 });
    expect(breakdown.byAgentType).toEqual({ IMPLEMENT: 2 });

    const audits = cacheAudit(db);
    expect(audits).toHaveLength(1);
    expect(JSON.parse(audits[0]?.detail ?? '{}')).toMatchObject({
      projection: 'metrics_daily',
      range: { from: '2025-12-30', to: '2026-01-05' },
      trigger: 'rebuild',
      rows: 2,
    });
    expect(audits[0]?.subjectId).toBe('fac_1');
    sqlite.close();
  });

  it('is idempotent and updates an existing day instead of duplicating it', () => {
    const { sqlite, db, addWorkItem, addRun } = fixture();
    const item = addWorkItem('wi_1');
    addRun({ id: 'run_a', workItemId: item, queuedAt: '2026-01-02T09:00:00.000Z' });

    rebuildDailyMetrics(db, 'fac_1', 3, { now: new Date('2026-01-03T12:00:00.000Z') });
    rebuildDailyMetrics(db, 'fac_1', 3, { now: new Date('2026-01-03T12:00:00.000Z') });
    expect(cacheRows(db)).toHaveLength(1);
    expect(cacheRows(db)[0]?.runs).toBe(1);

    addRun({ id: 'run_b', workItemId: item, queuedAt: '2026-01-02T10:00:00.000Z' });
    rebuildDailyMetrics(db, 'fac_1', 3, { now: new Date('2026-01-03T12:00:00.000Z') });
    const rows = cacheRows(db);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.runs).toBe(2);
    sqlite.close();
  });

  it('deletes a cached row when the day loses all activity', () => {
    const { sqlite, db, addWorkItem, addRun } = fixture();
    const item = addWorkItem('wi_1');
    addRun({ id: 'run_a', workItemId: item, queuedAt: '2026-01-02T09:00:00.000Z' });

    rebuildDailyMetrics(db, 'fac_1', 3, { now: new Date('2026-01-03T12:00:00.000Z') });
    expect(cacheRows(db).map((row) => row.date)).toEqual(['2026-01-02']);

    db.delete(runsTable).run();
    rebuildDailyMetrics(db, 'fac_1', 3, { now: new Date('2026-01-03T12:00:00.000Z') });
    expect(cacheRows(db)).toHaveLength(0);
    sqlite.close();
  });

  it('rejects a non-integer day count', () => {
    const { sqlite, db } = fixture();
    expect(() => rebuildDailyMetrics(db, 'fac_1', 2.7)).toThrow(/positive integer/);
    expect(() => rebuildDailyMetrics(db, 'fac_1', 0)).toThrow(/positive integer/);
    sqlite.close();
  });
});

describe('upsertDailyMetrics', () => {
  it('audits one row with the projection, range, and trigger', () => {
    const { sqlite, db, addWorkItem, addRun } = fixture();
    const item = addWorkItem('wi_1');
    addRun({ id: 'run_a', workItemId: item, queuedAt: '2026-01-02T09:00:00.000Z' });

    upsertDailyMetrics(db, 'fac_1', '2026-01-02', { trigger: 'run_finished' });
    expect(cacheRows(db)).toHaveLength(1);

    const audits = cacheAudit(db);
    expect(audits).toHaveLength(1);
    expect(JSON.parse(audits[0]?.detail ?? '{}')).toMatchObject({
      projection: 'metrics_daily',
      range: { from: '2026-01-02', to: '2026-01-02' },
      trigger: 'run_finished',
      rows: 1,
    });
    sqlite.close();
  });
});

describe('computeMetricsSeries', () => {
  it('matches computeMetrics for each day on the same data', () => {
    const { sqlite, db, addWorkItem, addRun, addPr } = fixture();
    const item = addWorkItem('wi_1');
    addRun({ id: 'run_a', workItemId: item, queuedAt: '2026-01-02T09:00:00.000Z' });
    addRun({ id: 'run_b', workItemId: item, queuedAt: '2026-01-03T09:00:00.000Z' });
    addPr({
      id: 'pr_a',
      workItemId: item,
      createdAt: '2026-01-04T09:00:00.000Z',
      mergedAt: '2026-01-06T09:00:00.000Z',
    });

    const days = [
      '2026-01-01',
      '2026-01-02',
      '2026-01-03',
      '2026-01-04',
      '2026-01-05',
      '2026-01-06',
    ];
    expect(computeMetricsSeries(db, 'fac_1', days)).toEqual(
      days.map((day) => computeMetrics(db, { factoryId: 'fac_1', from: day, to: day })),
    );
    sqlite.close();
  });
});

describe('readDailyMetrics', () => {
  it('merges a legacy empty run_breakdown over the full shape', () => {
    const { sqlite, db } = fixture();
    db.insert(metricsDaily)
      .values({
        id: 'md_legacy',
        factoryId: 'fac_1',
        date: '2026-01-02',
        runs: 1,
        runBreakdown: '{}',
        prsOpened: 0,
        prsMerged: 0,
        autonomyMerged: 0,
        autonomyTotal: 0,
        medianCycleMinutes: null,
        medianCostCents: null,
        updatedAt: START,
      })
      .run();

    const rows = readDailyMetrics(db, 'fac_1', '2026-01-02', '2026-01-02');
    expect(rows[0]?.runBreakdown).toEqual(emptyBreakdown());
    sqlite.close();
  });
});

describe('stale cache safety', () => {
  it('never lets a cached row change a headline metric', () => {
    const { sqlite, db, addWorkItem, addRun, addPr } = fixture();
    const item = addWorkItem('wi_1');
    addRun({ id: 'run_a', workItemId: item, queuedAt: '2026-01-02T09:00:00.000Z' });
    addRun({ id: 'run_b', workItemId: item, queuedAt: '2026-01-03T09:00:00.000Z' });
    addPr({
      id: 'pr_a',
      workItemId: item,
      createdAt: '2026-01-04T09:00:00.000Z',
      mergedAt: '2026-01-06T09:00:00.000Z',
    });

    const baseline = computeMetrics(db, JANUARY);
    expect(baseline.totalRuns).toBe(2);
    expect(baseline.prsOpened).toBe(1);
    expect(baseline.prsMerged).toBe(1);

    // A deliberately wrong cache row must be invisible to every headline number.
    db.insert(metricsDaily)
      .values({
        id: 'md_poison',
        factoryId: 'fac_1',
        date: '2026-01-02',
        runs: 9999,
        runBreakdown: '{"byStatus":{"POISON":9999}}',
        prsOpened: 9999,
        prsMerged: 9999,
        autonomyMerged: 9999,
        autonomyTotal: 9999,
        medianCycleMinutes: 9999,
        medianCostCents: 9999,
        updatedAt: START,
      })
      .run();

    expect(computeMetrics(db, JANUARY)).toEqual(baseline);

    db.delete(metricsDaily).run();
    expect(computeMetrics(db, JANUARY)).toEqual(baseline);
    sqlite.close();
  });
});

describe('onRunFinished isolation', () => {
  it('logs and swallows a throwing listener without failing the completed run', () => {
    const { sqlite, db, events, addWorkItem } = fixture();
    const item = addWorkItem('wi_1');
    sqlite.prepare("update work_items set stage='IMPLEMENT', status='ACTIVE' where id=?").run(item);
    const run = enqueueRun(db, events, {
      factoryId: 'fac_1',
      workItemId: item,
      agentId: 'agt_impl',
      stage: 'IMPLEMENT',
      title: 'Implement',
      prompt: 'do it',
    });

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const detach = onRunFinished(() => {
      throw new Error('listener boom');
    });
    try {
      const finished = finishRun(db, events, run.id, {
        status: 'SUCCEEDED',
        advanceTo: 'REVIEW',
      });
      expect(finished.status).toBe('SUCCEEDED');

      // The listener ran before the transition; its exception was swallowed, so
      // the transition still committed.
      const moved = db.select().from(workItems).where(eq(workItems.id, item)).get();
      expect(moved?.stage).toBe('REVIEW');
      expect(db.select().from(metricsDaily).all()).toHaveLength(0);
      expect(errorSpy).toHaveBeenCalled();
    } finally {
      detach();
    }
    sqlite.close();
  });

  it('fires the listener before a post-commit side effect throws', () => {
    const { sqlite, db, events, addWorkItem } = fixture();
    const item = addWorkItem('wi_1');
    sqlite.prepare("update work_items set stage='IMPLEMENT', status='ACTIVE' where id=?").run(item);
    const run = enqueueRun(db, events, {
      factoryId: 'fac_1',
      workItemId: item,
      agentId: 'agt_impl',
      stage: 'IMPLEMENT',
      title: 'Implement',
      prompt: 'do it',
    });

    const seen: string[] = [];
    const detach = onRunFinished((finished) => {
      seen.push(finished.status);
    });
    try {
      // IMPLEMENT -> TRIAGE is an illegal stage edge, so the work-item side
      // effect throws after the run update has committed.
      expect(() =>
        finishRun(db, events, run.id, { status: 'SUCCEEDED', advanceTo: 'TRIAGE' }),
      ).toThrow();

      expect(seen).toEqual(['SUCCEEDED']);
      const persisted = db.select().from(runsTable).where(eq(runsTable.id, run.id)).get();
      expect(persisted?.status).toBe('SUCCEEDED');
    } finally {
      detach();
    }
    sqlite.close();
  });
});
