import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { hashUserPassword } from '../../src/core/auth';
import { agents, metricsDaily, users, workItems } from '../../src/db/schema';
import { closeApp, loginAs, makeApp, type TestContext } from './helpers';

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

function metricsUrl(factoryUid = 'demo-payments'): string {
  return `/api/app/factories/${factoryUid}/metrics?from=${utcDate(-2)}&to=${utcDate(0)}`;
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

  it('lets a viewer read metrics and returns the full payload', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'vic@acme.dev');

    const response = await ctx.app.inject({
      method: 'GET',
      url: metricsUrl(),
      headers: { cookie },
    });
    expect(response.statusCode).toBe(200);
    const payload = response.json();
    expect(payload).toMatchObject({
      factoryUid: 'demo-payments',
      range: { from: utcDate(-2), to: utcDate(0) },
      seriesSource: 'computed',
    });
    expect(payload.metrics).toMatchObject({
      factoryId: 'fac_demo_payments',
      totalRuns: expect.any(Number),
    });
    expect(Array.isArray(payload.daily)).toBe(true);
    expect(payload.daily.length).toBeGreaterThan(0);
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

    // Poison the chart cache. The headline payload must be byte-identical.
    ctx.db
      .insert(metricsDaily)
      .values({
        id: 'md_stale',
        factoryId: 'fac_demo_payments',
        date: utcDate(0),
        runs: 999999,
        runBreakdown: '{"byStatus":{"POISON":999999}}',
        prsOpened: 999999,
        prsMerged: 999999,
        autonomyMerged: 999999,
        autonomyTotal: 999999,
        medianCycleMinutes: 999999,
        medianCostCents: 999999,
        updatedAt: new Date().toISOString(),
      })
      .onConflictDoUpdate({
        target: [metricsDaily.factoryId, metricsDaily.date],
        set: { runs: 999999, prsOpened: 999999, prsMerged: 999999 },
      })
      .run();

    const second = await ctx.app.inject({
      method: 'GET',
      url: metricsUrl(),
      headers: { cookie },
    });
    expect(second.statusCode).toBe(200);
    expect(second.json().metrics).toEqual(baseline);
    expect(second.json().seriesSource).toBe('cache');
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
      .where(eq(workItems.factoryId, 'fac_demo_payments'))
      .get();
    const agent = ctx.db
      .select()
      .from(agents)
      .where(eq(agents.factoryId, 'fac_demo_payments'))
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
        'fac_demo_payments',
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
