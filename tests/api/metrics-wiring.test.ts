import { eq } from 'drizzle-orm';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { enqueueRun, finishRun } from '../../src/core/runs';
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
});
