import { and, eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { newId, uuid } from '../../src/core/ids';
import { median, type FactoryMetrics } from '../../src/core/metrics';
import { agents, auditLog, factories, scorers, workItems } from '../../src/db/schema';
import { closeApp, loginAs, makeApp, type TestContext } from './helpers';

const FACTORY_UID = 'demo-payments';
const apps: TestContext[] = [];

afterEach(async () => {
  while (apps.length) {
    const ctx = apps.pop();
    if (ctx) await closeApp(ctx);
  }
});

async function setup(): Promise<TestContext> {
  const ctx = await makeApp();
  apps.push(ctx);
  return ctx;
}

function demoFactory(ctx: TestContext) {
  const factory = ctx.db.select().from(factories).where(eq(factories.uid, FACTORY_UID)).get();
  if (!factory) throw new Error('seed is missing the demo factory');
  return factory;
}

/** A terminal run in the demo factory, so an on-demand scorer dispatch is legal. */
function insertTerminalRun(ctx: TestContext): { id: string; uid: string } {
  const factory = demoFactory(ctx);
  const agent = ctx.db
    .select()
    .from(agents)
    .where(and(eq(agents.factoryId, factory.id), eq(agents.name, 'implementer')))
    .get();
  const item = ctx.db.select().from(workItems).where(eq(workItems.factoryId, factory.id)).get();
  if (!agent || !item) throw new Error('seed is missing an implementer or work item');
  const id = newId.run();
  const uid = uuid();
  const now = new Date().toISOString();
  ctx.sqlite
    .prepare(
      `insert into runs (id,uid,factory_id,work_item_id,agent_id,title,prompt,stage,status,
         source,harness,model,cost_cents,queued_at,finished_at,created_at,updated_at,metadata)
       values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      id,
      uid,
      factory.id,
      item.id,
      agent.id,
      'Scored run',
      'no-op',
      'IMPLEMENT',
      'SUCCEEDED',
      'MANUAL',
      'demo',
      'gpt-5',
      0,
      now,
      now,
      now,
      now,
      '{}',
    );
  return { id, uid };
}

async function getJson(
  ctx: TestContext,
  url: string,
  cookie: string,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await ctx.app.inject({ method: 'GET', url, headers: { cookie } });
  return { status: response.statusCode, body: response.json() as Record<string, unknown> };
}

describe('v1 measurement routes', () => {
  it('returns exactly the app metrics for the default range', async () => {
    const ctx = await setup();
    const cookie = await loginAs(ctx.app, 'vic@acme.dev');

    const appResponse = await getJson(
      ctx,
      `/api/app/factories/${FACTORY_UID}/metrics`,
      cookie,
    );
    expect(appResponse.status).toBe(200);
    const expected = appResponse.body.metrics as FactoryMetrics;

    const response = await getJson(ctx, `/api/v1/factory/${FACTORY_UID}/metrics`, cookie);
    expect(response.status).toBe(200);
    expect(response.body).toEqual(expected);
  });

  it('narrows the metrics with from and to', async () => {
    const ctx = await setup();
    const cookie = await loginAs(ctx.app, 'vic@acme.dev');

    const today = new Date().toISOString().slice(0, 10);
    const from = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const query = `?from=${from}&to=${today}`;

    const appResponse = await getJson(
      ctx,
      `/api/app/factories/${FACTORY_UID}/metrics${query}`,
      cookie,
    );
    expect(appResponse.status).toBe(200);

    const response = await getJson(
      ctx,
      `/api/v1/factory/${FACTORY_UID}/metrics${query}`,
      cookie,
    );
    expect(response.status).toBe(200);
    expect(response.body).toEqual(appResponse.body.metrics);
    expect((response.body as unknown as FactoryMetrics).from).toBe(from);
    expect((response.body as unknown as FactoryMetrics).to).toBe(today);
  });

  it('answers 400 invalid_request for an inverted range', async () => {
    const ctx = await setup();
    const cookie = await loginAs(ctx.app, 'vic@acme.dev');

    const response = await getJson(
      ctx,
      `/api/v1/factory/${FACTORY_UID}/metrics?from=2026-02-01&to=2026-01-01`,
      cookie,
    );
    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({ error: { code: 'invalid_request' } });
  });

  it('returns the same cost numbers as the app metrics', async () => {
    const ctx = await setup();
    const cookie = await loginAs(ctx.app, 'vic@acme.dev');

    const appResponse = await getJson(
      ctx,
      `/api/app/factories/${FACTORY_UID}/metrics`,
      cookie,
    );
    expect(appResponse.status).toBe(200);
    const metrics = appResponse.body.metrics as FactoryMetrics;
    expect(metrics.prsOpened).toBeGreaterThan(0);

    const perPr = await getJson(
      ctx,
      `/api/v1/factory/${FACTORY_UID}/costs/per-pr`,
      cookie,
    );
    expect(perPr.status).toBe(200);
    expect(perPr.body.cost_per_pr_cents).toBe(metrics.costPerPr);
    expect(perPr.body.prs_opened).toBe(metrics.prsOpened);

    const top = await getJson(
      ctx,
      `/api/v1/factory/${FACTORY_UID}/costs/per-pr/top`,
      cookie,
    );
    expect(top.status).toBe(200);
    expect(top.body.data).toEqual(
      metrics.mostExpensivePrs.map((pr) => ({
        pr_uid: pr.uid,
        number: pr.number,
        title: pr.title,
        cost_cents: pr.costCents,
      })),
    );

    const breakdown = await getJson(
      ctx,
      `/api/v1/factory/${FACTORY_UID}/costs/breakdown`,
      cookie,
    );
    expect(breakdown.status).toBe(200);
    const rows = breakdown.body.data as Array<{
      pr_uid: string;
      number: number;
      title: string;
      cost_cents: number;
    }>;
    expect(rows).toHaveLength(metrics.prsOpened);
    const total = rows.reduce((sum, row) => sum + row.cost_cents, 0);
    expect(breakdown.body.total_cost_cents).toBe(total);
    expect(median(rows.map((row) => row.cost_cents))).toBe(metrics.costPerPr);
    // `top` and `breakdown` share one row shape, so `top` is the first page of
    // the same ordering rather than a second, differently-shaped projection.
    expect(top.body.data).toEqual(rows.slice(0, 10));

    const bySize = await getJson(
      ctx,
      `/api/v1/factory/${FACTORY_UID}/costs/per-pr/by-size`,
      cookie,
    );
    expect(bySize.status).toBe(200);
    const bands = bySize.body.data as Array<{ size: string; prs: number }>;
    expect(bands.map((band) => band.size)).toEqual(['small', 'medium', 'large', 'xlarge']);
    expect(bands.reduce((sum, band) => sum + band.prs, 0)).toBe(metrics.prsOpened);
  });

  it('paginates scorers with an opaque cursor', async () => {
    const ctx = await setup();
    const cookie = await loginAs(ctx.app, 'vic@acme.dev');
    const factory = demoFactory(ctx);
    const expected = ctx.db
      .select()
      .from(scorers)
      .where(eq(scorers.factoryId, factory.id))
      .all()
      .map((row) => row.uid);
    expect(expected.length).toBeGreaterThanOrEqual(2);

    const first = await getJson(
      ctx,
      `/api/v1/factory/${FACTORY_UID}/scorers?limit=1`,
      cookie,
    );
    expect(first.status).toBe(200);
    const page1 = first.body as {
      data: Array<{ uid: string }>;
      next_cursor: string | null;
    };
    expect(page1.data).toHaveLength(1);
    expect(page1.next_cursor).not.toBeNull();

    const second = await getJson(
      ctx,
      `/api/v1/factory/${FACTORY_UID}/scorers?limit=1&cursor=${page1.next_cursor}`,
      cookie,
    );
    expect(second.status).toBe(200);
    const page2 = second.body as {
      data: Array<{ uid: string }>;
      next_cursor: string | null;
    };
    expect(page2.data).toHaveLength(1);
    expect(page2.next_cursor).toBeNull();
    expect(page1.data.map((row) => row.uid)).not.toEqual(page2.data.map((row) => row.uid));
    expect([...page1.data, ...page2.data].map((row) => row.uid).sort()).toEqual(
      [...expected].sort(),
    );
  });

  it('answers 400 invalid_request for a malformed scorer cursor', async () => {
    const ctx = await setup();
    const cookie = await loginAs(ctx.app, 'vic@acme.dev');

    const response = await getJson(
      ctx,
      `/api/v1/factory/${FACTORY_UID}/scorers?cursor=not-a-cursor`,
      cookie,
    );
    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({ error: { code: 'invalid_request' } });
  });

  it('dispatches a scorer against a run and audits the caller', async () => {
    const ctx = await setup();
    const cookie = await loginAs(ctx.app, 'sam@acme.dev');
    const factory = demoFactory(ctx);
    const scorer = ctx.db
      .select()
      .from(scorers)
      .where(eq(scorers.factoryId, factory.id))
      .get();
    if (!scorer) throw new Error('seed is missing a scorer');
    const run = insertTerminalRun(ctx);

    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/factory/${FACTORY_UID}/scorers/${scorer.uid}/dispatch`,
      headers: { cookie },
      payload: { run_uid: run.uid },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      result: { id: string; scorerId: string; runId: string };
    };
    expect(body.result.scorerId).toBe(scorer.id);
    expect(body.result.runId).toBe(run.id);

    const audit = ctx.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'scorer.dispatched'))
      .all()
      .find((row) => row.subjectId === body.result.id);
    expect(audit?.actorUserId).toBe('usr_sam');
  });

  it('refuses a VIEWER dispatch with 403 not_authorized', async () => {
    const ctx = await setup();
    const cookie = await loginAs(ctx.app, 'vic@acme.dev');
    const factory = demoFactory(ctx);
    const scorer = ctx.db
      .select()
      .from(scorers)
      .where(eq(scorers.factoryId, factory.id))
      .get();
    if (!scorer) throw new Error('seed is missing a scorer');
    const run = insertTerminalRun(ctx);
    const before = ctx.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'scorer.dispatched'))
      .all().length;

    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/factory/${FACTORY_UID}/scorers/${scorer.uid}/dispatch`,
      headers: { cookie },
      payload: { run_uid: run.uid },
    });
    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ error: { code: 'not_authorized' } });

    const after = ctx.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'scorer.dispatched'))
      .all().length;
    expect(after).toBe(before);
  });

  it('returns every scorer result for a run', async () => {
    const ctx = await setup();
    const cookie = await loginAs(ctx.app, 'sam@acme.dev');
    const factory = demoFactory(ctx);
    const factoryScorers = ctx.db
      .select()
      .from(scorers)
      .where(eq(scorers.factoryId, factory.id))
      .all();
    expect(factoryScorers.length).toBeGreaterThanOrEqual(2);
    const run = insertTerminalRun(ctx);

    const resultIds: string[] = [];
    for (const scorer of factoryScorers.slice(0, 2)) {
      const dispatch = await ctx.app.inject({
        method: 'POST',
        url: `/api/v1/factory/${FACTORY_UID}/scorers/${scorer.uid}/dispatch`,
        headers: { cookie },
        payload: { run_uid: run.uid },
      });
      expect(dispatch.statusCode).toBe(200);
      resultIds.push((dispatch.json() as { result: { id: string } }).result.id);
    }

    // A VIEWER may read the scores even though they cannot dispatch.
    const viewerCookie = await loginAs(ctx.app, 'vic@acme.dev');
    const response = await getJson(
      ctx,
      `/api/v1/factory/runs/${run.uid}/scores`,
      viewerCookie,
    );
    expect(response.status).toBe(200);
    const data = response.body.data as Array<{ id: string; runId: string }>;
    expect(data).toHaveLength(2);
    expect(data.every((row) => row.runId === run.id)).toBe(true);
    expect(data.map((row) => row.id).sort()).toEqual([...resultIds].sort());
  });
});
