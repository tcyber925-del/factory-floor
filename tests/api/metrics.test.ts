import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { hashUserPassword } from '../../src/core/auth';
import { computeMetrics } from '../../src/core/metrics';
import {
  agents,
  auditLog,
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
      `md_${date}`,
      FACTORY_ID,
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
    insertCache(ctx, utcDate(0), STALE, { runs: 999999, prsMerged: 999999 });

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
    insertCache(ctx, from, FRESH, { runs: 7 });
    insertCache(ctx, to, FRESH, { runs: 9 });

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

    for (const date of [from, utcDate(-1), to]) insertCache(ctx, date, FRESH, { runs: 3 });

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
    insertCache(ctx, to, STALE, { prsMerged: 0 });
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

    insertCache(ctx, from, FRESH, { runs: 5 });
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
});
