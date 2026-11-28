import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { hashUserPassword } from '../../src/core/auth';
import { computeMetrics } from '../../src/core/metrics';
import {
  agents,
  auditLog,
  factories,
  metricsDaily,
  repositories,
  users,
  workItems,
} from '../../src/db/schema';
import { closeApp, loginAs, makeApp, type TestContext } from './helpers';

const FACTORY_ID = 'fac_demo_payments';
const FRESH = '2999-01-01T00:00:00.000Z';
const STALE = '2000-01-01T00:00:00.000Z';

const apps: TestContext[] = [];

afterEach(async () => {
  while (apps.length) {
    const ctx = apps.pop();
    if (ctx) await closeApp(ctx);
  }
});

function utcDate(offsetDays = 0): string {
  return new Date(Date.now() + offsetDays * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function range(): { from: string; to: string } {
  return { from: utcDate(-2), to: utcDate(0) };
}

function metricsUrl(factoryUid = 'demo-payments'): string {
  const { from, to } = range();
  return `/api/app/factories/${factoryUid}/metrics?from=${from}&to=${to}`;
}

function insertCache(
  ctx: TestContext,
  factoryId: string,
  date: string,
  updatedAt: string,
  values: { runs?: number; prsMerged?: number } = {},
): void {
  ctx.sqlite
    .prepare(
      `insert into metrics_daily
         (id,factory_id,date,runs,run_breakdown,prs_opened,prs_merged,autonomy_merged,
          autonomy_total,median_cycle_minutes,median_cost_cents,updated_at)
       values (?,?,?,?,?,?,?,?,?,?,?,?)
       on conflict(factory_id,date) do update set
         runs=excluded.runs, run_breakdown=excluded.run_breakdown,
         prs_opened=excluded.prs_opened, prs_merged=excluded.prs_merged,
         autonomy_merged=excluded.autonomy_merged, autonomy_total=excluded.autonomy_total,
         median_cycle_minutes=excluded.median_cycle_minutes,
         median_cost_cents=excluded.median_cost_cents, updated_at=excluded.updated_at`,
    )
    .run(
      `md_${factoryId}_${date}`,
      factoryId,
      date,
      values.runs ?? 0,
      '{}',
      0,
      values.prsMerged ?? 0,
      0,
      0,
      null,
      null,
      updatedAt,
    );
}

function isoAddDays(date: string, delta: number): string {
  const base = new Date(`${date}T00:00:00.000Z`);
  base.setUTCDate(base.getUTCDate() + delta);
  return base.toISOString().slice(0, 10);
}

function createEmptyFactory(ctx: TestContext, uid: string): string {
  const id = `fac_${uid}`;
  const now = new Date().toISOString();
  ctx.db
    .insert(factories)
    .values({
      id,
      uid,
      teamId: 'team_demo',
      name: uid,
      alias: uid,
      createdAt: now,
      updatedAt: now,
    })
    .run();
  return id;
}

function ensureWorkItemAndAgent(ctx: TestContext, factoryId: string): { workItemId: string } {
  const now = new Date().toISOString();
  const workItemId = `${factoryId}_wi`;
  const agentId = `${factoryId}_agent`;
  ctx.sqlite
    .prepare(
      `insert or ignore into work_items (id,uid,factory_id,title,prompt,created_at,updated_at)
       values (?,?,?,?,?,?,?)`,
    )
    .run(workItemId, randomUUID(), factoryId, 'metrics wi', 'metrics wi', now, now);
  ctx.sqlite
    .prepare(
      `insert or ignore into agents
         (id,uid,factory_id,name,display_name,agent_type,created_at,updated_at)
       values (?,?,?,?,?,?,?,?)`,
    )
    .run(agentId, randomUUID(), factoryId, 'implement', 'Implement', 'IMPLEMENT', now, now);
  return { workItemId };
}

function ensureRepository(ctx: TestContext, factoryId: string): string {
  const repositoryId = `${factoryId}_repo`;
  const now = new Date().toISOString();
  ctx.sqlite
    .prepare(
      `insert or ignore into repositories
         (id,factory_id,owner,name,code_forge,default_branch,is_primary,created_at)
       values (?,?,?,?,?,?,?,?)`,
    )
    .run(repositoryId, factoryId, 'acme', `${factoryId}-repo`, 'GITHUB', 'main', 1, now);
  return repositoryId;
}

function insertRun(
  ctx: TestContext,
  factoryId: string,
  input: { queuedAt: string; finishedAt: string },
): void {
  const { workItemId } = ensureWorkItemAndAgent(ctx, factoryId);
  const agentId = `${factoryId}_agent`;
  ctx.sqlite
    .prepare(
      `insert into runs (id,uid,factory_id,work_item_id,agent_id,title,prompt,stage,status,
         source,harness,model,cost_cents,queued_at,finished_at,created_at,updated_at,metadata)
       values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      `run_${randomUUID()}`,
      randomUUID(),
      factoryId,
      workItemId,
      agentId,
      'Metrics run',
      'no-op',
      'IMPLEMENT',
      'SUCCEEDED',
      'MANUAL',
      'demo',
      'gpt-5',
      100,
      input.queuedAt,
      input.finishedAt,
      input.queuedAt,
      input.finishedAt,
      '{}',
    );
}

function insertPr(
  ctx: TestContext,
  factoryId: string,
  input: { createdAt: string; firstReviewAt?: string | null; mergedAt?: string | null },
): void {
  const { workItemId } = ensureWorkItemAndAgent(ctx, factoryId);
  const repositoryId = ensureRepository(ctx, factoryId);
  const next = ctx.sqlite
    .prepare('select coalesce(max(number),0)+1 as n from pull_requests where repository_id=?')
    .get(repositoryId) as { n: number };
  ctx.sqlite
    .prepare(
      `insert into pull_requests
         (id,uid,factory_id,work_item_id,repository_id,number,title,branch,base_branch,
          status,human_push_count,created_at,first_review_at,merged_at)
       values (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      `pr_${randomUUID()}`,
      randomUUID(),
      factoryId,
      workItemId,
      repositoryId,
      next.n,
      'Metrics PR',
      `factory/metrics-${next.n}`,
      'main',
      input.mergedAt ? 'MERGED' : 'OPEN',
      0,
      input.createdAt,
      input.firstReviewAt ?? null,
      input.mergedAt ?? null,
    );
}

function insertCacheRange(
  ctx: TestContext,
  factoryId: string,
  from: string,
  days: number,
  updatedAt: string,
): void {
  const statement = ctx.sqlite.prepare(
    `insert into metrics_daily
       (id,factory_id,date,runs,run_breakdown,prs_opened,prs_merged,autonomy_merged,
        autonomy_total,median_cycle_minutes,median_cost_cents,updated_at)
     values (?,?,?,?,?,?,?,?,?,?,?,?)`,
  );
  ctx.sqlite.transaction(() => {
    for (let offset = 0; offset < days; offset += 1) {
      const date = isoAddDays(from, offset);
      statement.run(`md_${factoryId}_${date}`, factoryId, date, 0, '{}', 0, 0, 0, 0, null, null, updatedAt);
    }
  })();
}

function insertMergedPr(ctx: TestContext): void {
  const workItem = ctx.db
    .select()
    .from(workItems)
    .where(eq(workItems.factoryId, FACTORY_ID))
    .get();
  const repository = ctx.db
    .select()
    .from(repositories)
    .where(eq(repositories.factoryId, FACTORY_ID))
    .get();
  if (!workItem || !repository) throw new Error('seed is missing a work item or repository');
  const next = ctx.sqlite
    .prepare('select coalesce(max(number),0)+1 as n from pull_requests where repository_id=?')
    .get(repository.id) as { n: number };
  const now = new Date().toISOString();
  ctx.sqlite
    .prepare(
      `insert into pull_requests
         (id,uid,factory_id,work_item_id,repository_id,number,title,branch,base_branch,
          status,human_push_count,created_at,merged_at)
       values (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      `pr_merged_${randomUUID()}`,
      randomUUID(),
      FACTORY_ID,
      workItem.id,
      repository.id,
      next.n,
      'Merged after the last upsert',
      `factory/merged-${next.n}`,
      'main',
      'MERGED',
      0,
      now,
      now,
    );
}

describe('metrics API', () => {
  it('requires authentication', async () => {
    const ctx = await makeApp();
    apps.push(ctx);

    const response = await ctx.app.inject({ method: 'GET', url: metricsUrl() });
    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe('authentication_required');
  });

  it('returns 404 for an unknown factory', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');

    const response = await ctx.app.inject({
      method: 'GET',
      url: metricsUrl('does-not-exist'),
      headers: { cookie },
    });
    expect(response.statusCode).toBe(404);
  });

  it('returns 403 for a user who is not a member of the factory', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const now = new Date().toISOString();
    ctx.db
      .insert(users)
      .values({
        id: 'usr_outsider',
        name: 'Olive Outsider',
        email: 'olive@acme.dev',
        passwordHash: hashUserPassword('factory'),
        avatarColor: '#374151',
        isAgent: false,
        createdAt: now,
      })
      .run();
    const cookie = await loginAs(ctx.app, 'olive@acme.dev');

    const response = await ctx.app.inject({
      method: 'GET',
      url: metricsUrl(),
      headers: { cookie },
    });
    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe('not_authorized');
  });

  it('lets a viewer read metrics and returns one series entry per day', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'vic@acme.dev');
    const { from, to } = range();

    const response = await ctx.app.inject({
      method: 'GET',
      url: metricsUrl(),
      headers: { cookie },
    });
    expect(response.statusCode).toBe(200);
    const payload = response.json();
    expect(payload).toMatchObject({
      factoryUid: 'demo-payments',
      range: { from, to },
      seriesSource: 'computed',
    });
    expect(payload.metrics).toMatchObject({
      factoryId: FACTORY_ID,
      totalRuns: expect.any(Number),
    });
    expect(payload.daily.map((day: { date: string }) => day.date)).toEqual([
      utcDate(-2),
      utcDate(-1),
      utcDate(0),
    ]);
  });

  it('treats empty from/to query values as the default window', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'vic@acme.dev');

    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/app/factories/demo-payments/metrics?from=&to=',
      headers: { cookie },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().range).toEqual({ from: utcDate(-29), to: utcDate(0) });
  });

  it('recomputes headline metrics and ignores a stale cache row', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');

    const first = await ctx.app.inject({
      method: 'GET',
      url: metricsUrl(),
      headers: { cookie },
    });
    expect(first.statusCode).toBe(200);
    const baseline = first.json().metrics;

    // Poison the chart cache with an old timestamp. The headline payload must
    // be byte-identical, and the stale value must not reach the series.
    insertCache(ctx, FACTORY_ID, utcDate(0), STALE, { runs: 999999, prsMerged: 999999 });

    const second = await ctx.app.inject({
      method: 'GET',
      url: metricsUrl(),
      headers: { cookie },
    });
    expect(second.statusCode).toBe(200);
    expect(second.json().metrics).toEqual(baseline);
    expect(second.json().seriesSource).toBe('computed');
    const today = second.json().daily.find((day: { date: string }) => day.date === utcDate(0));
    expect(today.runs).not.toBe(999999);
  });

  it('returns a complete series from a partial cache', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');
    const { from, to } = range();

    // Only the first and last day are cached; the middle day is missing.
    insertCache(ctx, FACTORY_ID, from, FRESH, { runs: 7 });
    insertCache(ctx, FACTORY_ID, to, FRESH, { runs: 9 });

    const response = await ctx.app.inject({
      method: 'GET',
      url: metricsUrl(),
      headers: { cookie },
    });
    expect(response.statusCode).toBe(200);
    const payload = response.json();
    expect(payload.daily.map((day: { date: string }) => day.date)).toEqual([
      utcDate(-2),
      utcDate(-1),
      utcDate(0),
    ]);
    expect(payload.daily[0]).toMatchObject({ source: 'cache', runs: 7 });
    expect(payload.daily[1]?.source).toBe('computed');
    expect(payload.daily[2]).toMatchObject({ source: 'cache', runs: 9 });
    expect(payload.seriesSource).toBe('mixed');
  });

  it('serves a fully fresh cache with seriesSource cache', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');
    const { from, to } = range();

    for (const date of [from, utcDate(-1), to]) insertCache(ctx, FACTORY_ID, date, FRESH, { runs: 3 });

    const response = await ctx.app.inject({
      method: 'GET',
      url: metricsUrl(),
      headers: { cookie },
    });
    expect(response.statusCode).toBe(200);
    const payload = response.json();
    expect(payload.seriesSource).toBe('cache');
    expect(payload.daily).toHaveLength(3);
    expect(payload.daily.every((day: { source: string }) => day.source === 'cache')).toBe(true);
  });

  it('reflects a PR merged after the last upsert without moving a headline number', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');
    const { from, to } = range();

    const before = await ctx.app.inject({
      method: 'GET',
      url: metricsUrl(),
      headers: { cookie },
    });
    const beforeMerged = before.json().metrics.prsMerged as number;

    // The cache predates the merge, so the day must be recomputed in place.
    insertCache(ctx, FACTORY_ID, to, STALE, { prsMerged: 0 });
    insertMergedPr(ctx);

    const after = await ctx.app.inject({
      method: 'GET',
      url: metricsUrl(),
      headers: { cookie },
    });
    expect(after.statusCode).toBe(200);
    expect(after.json().metrics.prsMerged).toBe(beforeMerged + 1);
    // Headline remains a pure recomputation of the base tables.
    expect(after.json().metrics).toEqual(computeMetrics(ctx.db, { factoryId: FACTORY_ID, from, to }));

    const today = after.json().daily.find((day: { date: string }) => day.date === to);
    expect(today.source).toBe('computed');
    expect(today.prsMerged).toBeGreaterThanOrEqual(1);
  });

  it('performs no metrics_daily or audit writes on GET', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');
    const { from } = range();

    insertCache(ctx, FACTORY_ID, from, FRESH, { runs: 5 });
    const cacheBefore = ctx.db.select().from(metricsDaily).all().length;
    const auditBefore = ctx.db.select().from(auditLog).all().length;

    const response = await ctx.app.inject({
      method: 'GET',
      url: metricsUrl(),
      headers: { cookie },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().daily).toHaveLength(3);

    expect(ctx.db.select().from(metricsDaily).all()).toHaveLength(cacheBefore);
    expect(ctx.db.select().from(auditLog).all()).toHaveLength(auditBefore);
  });

  it('reflects a newly added run without rebuilding the cache', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');

    const before = await ctx.app.inject({
      method: 'GET',
      url: metricsUrl(),
      headers: { cookie },
    });
    const beforeRuns = before.json().metrics.totalRuns as number;

    const workItem = ctx.db
      .select()
      .from(workItems)
      .where(eq(workItems.factoryId, FACTORY_ID))
      .get();
    const agent = ctx.db
      .select()
      .from(agents)
      .where(eq(agents.factoryId, FACTORY_ID))
      .get();
    if (!workItem || !agent) throw new Error('seed is missing a work item or agent');
    const now = new Date().toISOString();
    ctx.sqlite
      .prepare(
        `insert into runs (id,uid,factory_id,work_item_id,agent_id,title,prompt,stage,status,
           source,harness,model,cost_cents,queued_at,created_at,updated_at,metadata)
         values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        'run_api_added',
        randomUUID(),
        FACTORY_ID,
        workItem.id,
        agent.id,
        'Added after baseline',
        'no-op',
        'IMPLEMENT',
        'SUCCEEDED',
        'MANUAL',
        'demo',
        'gpt-5',
        100,
        now,
        now,
        now,
        '{}',
      );

    const after = await ctx.app.inject({
      method: 'GET',
      url: metricsUrl(),
      headers: { cookie },
    });
    expect(after.statusCode).toBe(200);
    expect(after.json().metrics.totalRuns).toBe(beforeRuns + 1);
    // The GET route reads; it does not write the cache.
    expect(ctx.db.select().from(metricsDaily).all()).toHaveLength(0);
  });
  it('accepts a 3660-day range and rejects 3661', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');
    const uid = 'demo-range';
    const factoryId = createEmptyFactory(ctx, uid);
    const from = '2020-01-01';
    const to3660 = isoAddDays(from, 3659);
    insertCacheRange(ctx, factoryId, from, 3660, FRESH);

    const accepted = await ctx.app.inject({
      method: 'GET',
      url: `/api/app/factories/${uid}/metrics?from=${from}&to=${to3660}`,
      headers: { cookie },
    });
    expect(accepted.statusCode).toBe(200);
    expect(accepted.json().daily).toHaveLength(3660);

    const rejected = await ctx.app.inject({
      method: 'GET',
      url: `/api/app/factories/${uid}/metrics?from=${from}&to=${isoAddDays(from, 3660)}`,
      headers: { cookie },
    });
    expect(rejected.statusCode).toBe(400);
  });

  it('does not invalidate an older cached day when activity happens today', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');
    const uid = 'demo-older';
    const factoryId = createEmptyFactory(ctx, uid);
    const { from, to } = range();

    insertCache(ctx, factoryId, from, FRESH, { runs: 7 });
    const now = new Date().toISOString();
    insertRun(ctx, factoryId, { queuedAt: now, finishedAt: now });

    const response = await ctx.app.inject({
      method: 'GET',
      url: `/api/app/factories/${uid}/metrics?from=${from}&to=${to}`,
      headers: { cookie },
    });
    expect(response.statusCode).toBe(200);
    const payload = response.json();
    // Today's activity is after the older day's end, so it cannot invalidate it.
    expect(payload.daily[0]).toMatchObject({ date: from, source: 'cache', runs: 7 });
    expect(payload.daily[2]?.source).toBe('computed');
    expect(payload.seriesSource).toBe('mixed');
  });

  it('invalidates the queued day when a run finishes after the cache write', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');
    const uid = 'demo-run-finish';
    const factoryId = createEmptyFactory(ctx, uid);
    const { from, to } = range();
    const today = utcDate(0);

    insertCache(ctx, factoryId, today, STALE, { runs: 999999 });
    const before = await ctx.app.inject({
      method: 'GET',
      url: `/api/app/factories/${uid}/metrics?from=${from}&to=${to}`,
      headers: { cookie },
    });
    expect(before.json().daily[2]).toMatchObject({ source: 'cache', runs: 999999 });

    const now = new Date().toISOString();
    insertRun(ctx, factoryId, { queuedAt: now, finishedAt: now });

    const after = await ctx.app.inject({
      method: 'GET',
      url: `/api/app/factories/${uid}/metrics?from=${from}&to=${to}`,
      headers: { cookie },
    });
    const todayAfter = after.json().daily.find((day: { date: string }) => day.date === today);
    expect(todayAfter.source).toBe('computed');
    expect(todayAfter.runs).toBe(1);
  });

  it('invalidates a day when a PR first review happens after the cache write', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');
    const uid = 'demo-first-review';
    const factoryId = createEmptyFactory(ctx, uid);
    const { from, to } = range();
    const today = utcDate(0);

    insertCache(ctx, factoryId, today, '2020-01-02T00:00:00.000Z', { runs: 999999 });
    insertPr(ctx, factoryId, { createdAt: '2020-01-01T00:00:00.000Z' });

    // The opening is older than the cache write, so the cache is still usable.
    const before = await ctx.app.inject({
      method: 'GET',
      url: `/api/app/factories/${uid}/metrics?from=${from}&to=${to}`,
      headers: { cookie },
    });
    expect(before.json().daily[2]).toMatchObject({ source: 'cache', runs: 999999 });

    ctx.sqlite
      .prepare('update pull_requests set first_review_at=? where factory_id=?')
      .run(new Date().toISOString(), factoryId);

    const after = await ctx.app.inject({
      method: 'GET',
      url: `/api/app/factories/${uid}/metrics?from=${from}&to=${to}`,
      headers: { cookie },
    });
    const todayAfter = after.json().daily.find((day: { date: string }) => day.date === today);
    expect(todayAfter.source).toBe('computed');
    expect(todayAfter.runs).not.toBe(999999);
  });

});
