import { eq } from 'drizzle-orm';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { enqueueRun, finishRun, recoverStaleRuns } from '../../src/core/runs';
import { createDb } from '../../src/db/client';
import { migrate } from '../../src/db/migrate';
import { auditLog, metricsDaily } from '../../src/db/schema';
import { buildApp } from '../../src/server/app';
import { EventBus } from '../../src/server/events';
import { testConfig } from './helpers';

function fixture() {
  const { sqlite, db } = createDb(':memory:');
  migrate(sqlite);
  const dataDir = mkdtempSync(join(tmpdir(), 'wf-metrics-wiring-'));
  const config = testConfig(dataDir);
  const now = new Date().toISOString();
  sqlite.exec(`
    insert into teams (id,name,slug,created_at) values ('team_wiring','Wiring','wiring','${now}');
    insert into factories (id,uid,team_id,name,alias,created_at,updated_at)
      values ('fac_wiring','factory-wiring','team_wiring','Wiring','wiring','${now}','${now}');
    insert into agents (id,uid,factory_id,name,display_name,agent_type,created_at,updated_at)
      values ('agt_wiring','${randomUUID()}','fac_wiring','implement','Implement','IMPLEMENT','${now}','${now}');
    insert into work_items (id,uid,factory_id,title,prompt,created_at,updated_at)
      values ('wi_wiring','${randomUUID()}','fac_wiring','Wiring item','do it','${now}','${now}');
  `);
  return { sqlite, db, config, dataDir, events: new EventBus() };
}

describe('metrics cache app wiring', () => {
  it('updates the cache on finishRun and detaches when the app closes', async () => {
    const { sqlite, db, config, dataDir, events } = fixture();
    const app = await buildApp({ db, sqlite, config, events });
    let closed = false;

    try {
      const run1 = enqueueRun(db, events, {
        factoryId: 'fac_wiring',
        workItemId: 'wi_wiring',
        agentId: 'agt_wiring',
        stage: 'IMPLEMENT',
        title: 'Implement',
        prompt: 'do it',
      });
      const finished = finishRun(db, events, run1.id, { status: 'SUCCEEDED' });
      expect(finished.status).toBe('SUCCEEDED');

      const rows = db.select().from(metricsDaily).all();
      expect(rows).toHaveLength(1);
      expect(rows[0]?.date).toBe(finished.finishedAt?.slice(0, 10));
      expect(rows[0]?.runs).toBe(1);

      const cacheAudits = () =>
        db
          .select()
          .from(auditLog)
          .where(eq(auditLog.action, 'metrics.cache_updated'))
          .all();
      expect(cacheAudits()).toHaveLength(1);

      await app.close();
      closed = true;

      // The app's listener is gone: a second completion must not touch the cache.
      const run2 = enqueueRun(db, events, {
        factoryId: 'fac_wiring',
        workItemId: 'wi_wiring',
        agentId: 'agt_wiring',
        stage: 'IMPLEMENT',
        title: 'Implement again',
        prompt: 'do it again',
      });
      finishRun(db, events, run2.id, { status: 'SUCCEEDED' });

      expect(db.select().from(metricsDaily).all()).toHaveLength(1);
      expect(cacheAudits()).toHaveLength(1);
    } finally {
      if (!closed) await app.close();
      sqlite.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('writes one audit row and deletes an inactive finish day', async () => {
    const { sqlite, db, config, dataDir, events } = fixture();
    const app = await buildApp({ db, sqlite, config, events });
    try {
      const run = enqueueRun(db, events, {
        factoryId: 'fac_wiring',
        workItemId: 'wi_wiring',
        agentId: 'agt_wiring',
        stage: 'IMPLEMENT',
        title: 'Cross-day run',
        prompt: 'do it',
      });
      const queuedAt = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
      sqlite
        .prepare('update runs set queued_at=?, created_at=?, updated_at=? where id=?')
        .run(queuedAt, queuedAt, queuedAt, run.id);
      const queuedDay = queuedAt.slice(0, 10);
      const finishDay = new Date().toISOString().slice(0, 10);
      db.insert(metricsDaily)
        .values({
          id: 'md_finish_day',
          factoryId: 'fac_wiring',
          date: finishDay,
          runs: 0,
          runBreakdown: '{}',
          prsOpened: 0,
          prsMerged: 0,
          autonomyMerged: 0,
          autonomyTotal: 0,
          medianCycleMinutes: null,
          medianCostCents: null,
          updatedAt: new Date().toISOString(),
        })
        .run();

      finishRun(db, events, run.id, { status: 'SUCCEEDED' });

      const rows = db.select().from(metricsDaily).all();
      expect(rows).toHaveLength(1);
      expect(rows[0]?.date).toBe(queuedDay);
      expect(rows[0]?.runs).toBe(1);

      const audits = db
        .select()
        .from(auditLog)
        .where(eq(auditLog.action, 'metrics.cache_updated'))
        .all();
      expect(audits).toHaveLength(1);
      expect(JSON.parse(audits[0]?.detail ?? '{}')).toMatchObject({
        range: { from: queuedDay, to: finishDay },
        trigger: 'run_finished',
        days: 2,
        rows: 1,
        deleted: 1,
      });
    } finally {
      await app.close();
      sqlite.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('refreshes the cache when recoverStaleRuns fails a run', async () => {
    const { sqlite, db, config, dataDir, events } = fixture();
    const app = await buildApp({ db, sqlite, config, events });
    try {
      const run = enqueueRun(db, events, {
        factoryId: 'fac_wiring',
        workItemId: 'wi_wiring',
        agentId: 'agt_wiring',
        stage: 'IMPLEMENT',
        title: 'Stale run',
        prompt: 'do it',
      });
      sqlite
        .prepare(
          "update runs set status='INPROGRESS', started_at='2020-01-01T00:00:00.000Z' where id=?",
        )
        .run(run.id);

      const recovered = recoverStaleRuns(db, events, {
        timeoutMs: 1_000,
        now: new Date(),
      });
      expect(recovered).toHaveLength(1);

      const rows = db.select().from(metricsDaily).all();
      expect(rows).toHaveLength(1);
      expect(rows[0]?.date).toBe(run.queuedAt.slice(0, 10));
      expect(
        db
          .select()
          .from(auditLog)
          .where(eq(auditLog.action, 'metrics.cache_updated'))
          .all(),
      ).toHaveLength(1);
    } finally {
      await app.close();
      sqlite.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
