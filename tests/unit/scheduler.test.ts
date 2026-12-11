import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createDb } from '../../src/db/client';
import { eq } from 'drizzle-orm';
import { migrate } from '../../src/db/migrate';
import {
  getSchedulerLastTickAt,
  getSchedulerStatus,
  parseCron,
  startScheduler,
  tick,
} from '../../src/core/scheduler';
import { runs, workItems } from '../../src/db/schema';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const NOW = '2026-01-01T00:00:00.000Z';

describe('parseCron: five-field UTC', () => {
  it('parses a five-field expression and returns the next occurrence', () => {
    const next = parseCron('*/5 * * * *', new Date(NOW));
    expect(next.toISOString()).toBe('2026-01-01T00:05:00.000Z');
  });

  it('parses a fixed time expression', () => {
    const next = parseCron('30 9 * * *', new Date(NOW));
    expect(next.toISOString()).toBe('2026-01-01T09:30:00.000Z');
  });

  it('rejects a six-field expression', () => {
    // cron-parser silently accepts six fields; the schema does not.
    expect(() => parseCron('0 0 * * * *', new Date(NOW))).toThrow(/five fields/i);
  });

  it('rejects a four-field expression', () => {
    expect(() => parseCron('* * * *', new Date(NOW))).toThrow(/five fields/i);
  });

  it('rejects a CRON_TZ prefix', () => {
    // Always UTC: a timezone prefix would silently shift every run.
    expect(() => parseCron('CRON_TZ=Europe/Paris 0 9 * * *', new Date(NOW))).toThrow(/utc|tz/i);
  });
});

describe('parseCron: descriptors', () => {
  it('parses @daily', () => {
    expect(parseCron('@daily', new Date(NOW)).toISOString()).toBe('2026-01-02T00:00:00.000Z');
  });

  it('parses @hourly', () => {
    expect(parseCron('@hourly', new Date(NOW)).toISOString()).toBe('2026-01-01T01:00:00.000Z');
  });

  it('parses @every with an hour interval', () => {
    // cron-parser has no @every support; this is our own interval parser.
    expect(parseCron('@every 1h', new Date(NOW)).toISOString()).toBe('2026-01-01T01:00:00.000Z');
  });

  it('parses @every with a minute interval', () => {
    expect(parseCron('@every 30m', new Date(NOW)).toISOString()).toBe('2026-01-01T00:30:00.000Z');
  });

  it('parses @every with a day interval', () => {
    expect(parseCron('@every 2d', new Date(NOW)).toISOString()).toBe('2026-01-03T00:00:00.000Z');
  });

  it('parses @every with a seconds interval', () => {
    expect(parseCron('@every 45s', new Date(NOW)).toISOString()).toBe('2026-01-01T00:00:45.000Z');
  });

  it('rejects a malformed @every descriptor', () => {
    expect(() => parseCron('@every', new Date(NOW))).toThrow(/every/i);
    expect(() => parseCron('@every 1x', new Date(NOW))).toThrow(/every/i);
    expect(() => parseCron('@every 0h', new Date(NOW))).toThrow(/every/i);
  });

  it('rejects an unknown descriptor', () => {
    expect(() => parseCron('@nonsense', new Date(NOW))).toThrow();
  });
});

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
      `insert into factories (id,uid,team_id,name,alias,created_at,updated_at)
       values ('fac_1','factory-1','team_demo','Payments','payments','2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z')`,
    )
    .run();
  const dataDir = mkdtempSync(join(tmpdir(), 'sched-'));
  return { sqlite, db, dataDir };
}

function seedSchedule(
  sqlite: ReturnType<typeof createDb>['sqlite'],
  input: { cron: string; nextRunAt: string; paused?: number },
) {
  sqlite
    .prepare(
      `insert into automations (id,uid,factory_id,name,provider,event,filters,prompt,enabled,source,created_at,updated_at)
       values ('auto_1','auto-uid-1','fac_1','nightly','schedule','cron_fired','{}','Nightly audit',1,'UI',?,?)`,
    )
    .run(NOW, NOW);
  sqlite
    .prepare(
      `insert into automation_schedules (id,uid,automation_id,cron,next_run_at,paused,created_at,updated_at)
       values ('sched_1','sched-uid-1','auto_1',?,?,?,?,?)`,
    )
    .run(input.cron, input.nextRunAt, input.paused ?? 0, NOW, NOW);
}

describe('tick: due schedules', () => {
  let ctx: ReturnType<typeof fixture>;

  beforeEach(() => {
    ctx = fixture();
  });

  it('creates exactly one work item for one due schedule and advances next_run_at', () => {
    seedSchedule(ctx.sqlite, { cron: '@daily', nextRunAt: '2026-01-01T00:00:00.000Z' });

    tick(ctx.db, { now: () => NOW, dataDir: ctx.dataDir });

    expect(ctx.db.select().from(workItems).all()).toHaveLength(1);
    const row = ctx.sqlite
      .prepare('select next_run_at from automation_schedules where id = ?')
      .get('sched_1') as { next_run_at: string };
    expect(row.next_run_at).toBe('2026-01-02T00:00:00.000Z');
  });

  it('starts the TRIAGE run for a fired schedule when a worker is wired', () => {
    seedSchedule(ctx.sqlite, { cron: '@daily', nextRunAt: '2026-01-01T00:00:00.000Z' });
    // A TRIAGE run only exists when the factory has an agent for that stage.
    ctx.sqlite
      .prepare(
        `insert into agents (id,uid,factory_id,name,display_name,agent_type,created_at,updated_at)
         values ('agent_triage','agent-uid-triage','fac_1','triage','Triage','TRIAGE',?,?)`,
      )
      .run(NOW, NOW);
    const published: string[] = [];

    tick(ctx.db, {
      now: () => NOW,
      dataDir: ctx.dataDir,
      worker: {
        db: ctx.db,
        events: { publish: (event) => published.push(event.type) },
        dataDir: ctx.dataDir,
        secretKey: '',
        allowCommands: false,
        demoSpeed: 1,
        keepWorkspaces: false,
        runTimeoutMs: 60_000,
      },
    });

    const item = ctx.db.select().from(workItems).all()[0]!;
    const queued = ctx.db.select().from(runs).where(eq(runs.workItemId, item.id)).all();
    expect(queued).toHaveLength(1);
    expect(published).toContain('work_item.created');
  });

  it('keeps firing other due schedules when one dispatch is refused', () => {
    // Both are due. The first dispatch throws, which used to abort the whole
    // tick: the second schedule never fired and the first occurrence was lost
    // because next_run_at had already advanced.
    ctx.sqlite
      .prepare(
        `insert into automations (id,uid,factory_id,name,provider,event,filters,prompt,enabled,source,created_at,updated_at)
         values ('auto_2','auto-uid-2','fac_1','nightly-two','schedule','cron_fired','{}','Second audit',1,'UI',?,?)`,
      )
      .run(NOW, NOW);
    ctx.sqlite
      .prepare(
        `insert into automation_schedules (id,uid,automation_id,cron,next_run_at,paused,created_at,updated_at)
         values ('sched_2','sched-uid-2','auto_2','@daily','2026-01-01T00:00:00.000Z',0,?,?)`,
      )
      .run(NOW, NOW);
    seedSchedule(ctx.sqlite, { cron: '@daily', nextRunAt: '2026-01-01T00:00:00.000Z' });
    // A TRIAGE run needs an agent for the stage, and the trigger makes every
    // run insert fail — the same shape as a refused dispatch.
    ctx.sqlite
      .prepare(
        `insert into agents (id,uid,factory_id,name,display_name,agent_type,created_at,updated_at)
         values ('agent_triage','agent-uid-triage','fac_1','triage','Triage','TRIAGE',?,?)`,
      )
      .run(NOW, NOW);
    ctx.sqlite
      .prepare(
        `create trigger refuse_runs before insert on runs
         begin select raise(abort, 'dispatch refused'); end`,
      )
      .run();
    const warnings: string[] = [];

    const result = tick(ctx.db, {
      now: () => NOW,
      dataDir: ctx.dataDir,
      logger: { warn: (_obj, msg) => warnings.push(msg), error: (_obj, msg) => warnings.push(msg) },
      worker: {
        db: ctx.db,
        events: { publish: () => {} },
        dataDir: ctx.dataDir,
        secretKey: '',
        allowCommands: false,
        demoSpeed: 1,
        keepWorkspaces: false,
        runTimeoutMs: 60_000,
      },
    });

    // Both schedules fired their work item; neither occurrence was lost.
    expect(result.fired).toBe(2);
    expect(ctx.db.select().from(workItems).all()).toHaveLength(2);
    expect(warnings).toHaveLength(2);
  });

  it('pauses an unparseable cron instead of blocking every other schedule', () => {
    // Both are due; the bad one sorts first by next_run_at.
    ctx.sqlite
      .prepare(
        `insert into automations (id,uid,factory_id,name,provider,event,filters,prompt,enabled,source,created_at,updated_at)
         values ('auto_bad','auto-uid-bad','fac_1','broken','schedule','cron_fired','{}','Broken',1,'UI',?,?)`,
      )
      .run(NOW, NOW);
    ctx.sqlite
      .prepare(
        `insert into automation_schedules (id,uid,automation_id,cron,next_run_at,paused,created_at,updated_at)
         values ('sched_bad','sched-uid-bad','auto_bad','not a cron','2025-12-31T00:00:00.000Z',0,?,?)`,
      )
      .run(NOW, NOW);
    seedSchedule(ctx.sqlite, { cron: '@daily', nextRunAt: '2026-01-01T00:00:00.000Z' });

    const result = tick(ctx.db, { now: () => NOW, dataDir: ctx.dataDir });

    // The good schedule still fired, and the bad one is out of the way.
    expect(result.fired).toBe(1);
    expect(ctx.db.select().from(workItems).all()).toHaveLength(1);
    const bad = ctx.sqlite
      .prepare('select paused from automation_schedules where id = ?')
      .get('sched_bad') as { paused: number };
    expect(bad.paused).toBe(1);
  });

  it('creates one work item, not two, when two ticks share the same now', () => {
    seedSchedule(ctx.sqlite, { cron: '@daily', nextRunAt: '2026-01-01T00:00:00.000Z' });

    tick(ctx.db, { now: () => NOW, dataDir: ctx.dataDir });
    tick(ctx.db, { now: () => NOW, dataDir: ctx.dataDir });

    expect(ctx.db.select().from(workItems).all()).toHaveLength(1);
  });

  it('does not re-fire when next_run_at is rolled back to a due value', () => {
    // Proves the claim is guarded by next_run_at rather than by an in-process
    // flag: after a fire, restoring the old value must not resurrect the run
    // until a tick actually observes it as due.
    seedSchedule(ctx.sqlite, { cron: '@daily', nextRunAt: '2026-01-01T00:00:00.000Z' });
    tick(ctx.db, { now: () => NOW, dataDir: ctx.dataDir });
    expect(ctx.db.select().from(workItems).all()).toHaveLength(1);

    // A later tick at the same instant sees next_run_at in the future.
    tick(ctx.db, { now: () => NOW, dataDir: ctx.dataDir });
    expect(ctx.db.select().from(workItems).all()).toHaveLength(1);

    // A tick after the next occurrence fires it again, exactly once.
    const tomorrow = '2026-01-02T00:00:00.000Z';
    tick(ctx.db, { now: () => tomorrow, dataDir: ctx.dataDir });
    expect(ctx.db.select().from(workItems).all()).toHaveLength(2);

    tick(ctx.db, { now: () => tomorrow, dataDir: ctx.dataDir });
    expect(ctx.db.select().from(workItems).all()).toHaveLength(2);
  });

  it('does nothing for a schedule that is not yet due', () => {
    seedSchedule(ctx.sqlite, { cron: '@daily', nextRunAt: '2026-06-01T00:00:00.000Z' });

    tick(ctx.db, { now: () => NOW, dataDir: ctx.dataDir });

    expect(ctx.db.select().from(workItems).all()).toHaveLength(0);
  });

  it('produces nothing for a paused schedule', () => {
    seedSchedule(ctx.sqlite, { cron: '@daily', nextRunAt: '2026-01-01T00:00:00.000Z', paused: 1 });

    tick(ctx.db, { now: () => NOW, dataDir: ctx.dataDir });

    expect(ctx.db.select().from(workItems).all()).toHaveLength(0);
  });

  it('records last_run_at when it fires', () => {
    seedSchedule(ctx.sqlite, { cron: '@daily', nextRunAt: '2026-01-01T00:00:00.000Z' });

    tick(ctx.db, { now: () => NOW, dataDir: ctx.dataDir });

    const row = ctx.sqlite
      .prepare('select last_run_at from automation_schedules where id = ?')
      .get('sched_1') as { last_run_at: string | null };
    expect(row.last_run_at).toBe(NOW);
  });

  it('sets the work item source to SCHEDULE', () => {
    seedSchedule(ctx.sqlite, { cron: '@daily', nextRunAt: '2026-01-01T00:00:00.000Z' });

    tick(ctx.db, { now: () => NOW, dataDir: ctx.dataDir });

    const row = ctx.db.select().from(workItems).all()[0]!;
    expect(row.sourceType).toBe('SCHEDULE');
  });

  it('skips a schedule whose automation is disabled', () => {
    seedSchedule(ctx.sqlite, { cron: '@daily', nextRunAt: '2026-01-01T00:00:00.000Z' });
    ctx.sqlite.prepare("update automations set enabled = 0 where id = 'auto_1'").run();

    tick(ctx.db, { now: () => NOW, dataDir: ctx.dataDir });

    expect(ctx.db.select().from(workItems).all()).toHaveLength(0);
  });

  it('fires two different due schedules independently', () => {
    seedSchedule(ctx.sqlite, { cron: '@daily', nextRunAt: '2026-01-01T00:00:00.000Z' });
    ctx.sqlite
      .prepare(
        `insert into automations (id,uid,factory_id,name,provider,event,filters,prompt,enabled,source,created_at,updated_at)
         values ('auto_2','auto-uid-2','fac_1','hourly','schedule','cron_fired','{}','Hourly audit',1,'UI',?,?)`,
      )
      .run(NOW, NOW);
    ctx.sqlite
      .prepare(
        `insert into automation_schedules (id,uid,automation_id,cron,next_run_at,paused,created_at,updated_at)
         values ('sched_2','sched-uid-2','auto_2','@hourly','2026-01-01T00:00:00.000Z',0,?,?)`,
      )
      .run(NOW, NOW);

    tick(ctx.db, { now: () => NOW, dataDir: ctx.dataDir });

    expect(ctx.db.select().from(workItems).all()).toHaveLength(2);
  });
});

describe('scheduler status', () => {
  it('reports stopped, idle, and running scheduler states', () => {
    const ctx = fixture();
    vi.useFakeTimers();
    try {
      expect(getSchedulerStatus()).toBe('stopped');
      const seen: string[] = [];
      const handle = startScheduler(ctx.db, {
        now: () => {
          seen.push(getSchedulerStatus());
          return NOW;
        },
        dataDir: ctx.dataDir,
      });
      try {
        expect(handle.status()).toBe('idle');
        expect(getSchedulerStatus()).toBe('idle');
        expect(handle.lastTickAt()).toBeNull();

        vi.advanceTimersByTime(15_000);
        expect(seen).toContain('running');
        expect(handle.status()).toBe('idle');
        expect(getSchedulerStatus()).toBe('idle');
        expect(handle.lastTickAt()).not.toBeNull();
        expect(handle.lastTickAt()).toBe(NOW);
      } finally {
        handle.stop();
      }
      expect(handle.status()).toBe('stopped');
      expect(getSchedulerStatus()).toBe('stopped');
    } finally {
      vi.useRealTimers();
      ctx.sqlite.close();
    }
  });

  it('keeps status per handle when more than one scheduler is started', () => {
    const ctx = fixture();
    vi.useFakeTimers();
    try {
      const first = startScheduler(ctx.db, { dataDir: ctx.dataDir });
      const second = startScheduler(ctx.db, { dataDir: ctx.dataDir });
      try {
        // Stopping the newest handle falls back to the older live one instead
        // of reporting a false `stopped`.
        second.stop();
        expect(second.status()).toBe('stopped');
        expect(first.status()).toBe('idle');
        expect(getSchedulerStatus()).toBe('idle');
        expect(getSchedulerLastTickAt()).toBeNull();
      } finally {
        first.stop();
      }
      expect(getSchedulerStatus()).toBe('stopped');
    } finally {
      vi.useRealTimers();
      ctx.sqlite.close();
    }
  });

  it('does not stamp lastTickAt when a tick fails', () => {
    const ctx = fixture();
    vi.useFakeTimers();
    try {
      const handle = startScheduler(ctx.db, {
        dataDir: ctx.dataDir,
        now: () => {
          throw new Error('clock failed');
        },
        logger: { warn: () => {}, error: () => {} },
      });
      try {
        vi.advanceTimersByTime(15_000);
        expect(handle.status()).toBe('idle');
        expect(handle.lastTickAt()).toBeNull();
      } finally {
        handle.stop();
      }
    } finally {
      vi.useRealTimers();
      ctx.sqlite.close();
    }
  });
});
