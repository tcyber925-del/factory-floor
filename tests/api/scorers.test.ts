import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { enqueueRun, finishRun } from '../../src/core/runs';
import { agents, auditLog, factories, workItems } from '../../src/db/schema';
import { closeApp, loginAs, makeApp, type TestContext } from './helpers';

const FACTORY_UID = 'demo-payments';
const apps: TestContext[] = [];

afterEach(async () => {
  while (apps.length) {
    const ctx = apps.pop();
    if (ctx) await closeApp(ctx);
  }
});

const LABELS = [
  { value: 'poor', score: 0 },
  { value: 'fair', score: 0.5 },
  { value: 'good', score: 0.75 },
  { value: 'excellent', score: 1 },
];

function scorerBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: `Quality ${randomUUID().slice(0, 8)}`,
    description: 'Grades implementation quality',
    agentNames: ['implementer'],
    labels: LABELS,
    passingScore: 0.5,
    samplingRate: 100,
    instructions: 'Use the artifacts as evidence.',
    ...overrides,
  };
}

function insertRun(ctx: TestContext, options: { status?: string; metadata?: string } = {}): { id: string; uid: string } {
  const factory = ctx.db.select().from(factories).where(eq(factories.uid, FACTORY_UID)).get();
  if (!factory) throw new Error('seed is missing the demo factory');
  const agent = ctx.db
    .select()
    .from(agents)
    .where(and(eq(agents.factoryId, factory.id), eq(agents.name, 'implementer')))
    .get();
  const item = ctx.db.select().from(workItems).where(eq(workItems.factoryId, factory.id)).get();
  if (!agent || !item) throw new Error('seed is missing an implementer or work item');
  const id = `run_${randomUUID()}`;
  const uid = randomUUID();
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
      options.status ?? 'SUCCEEDED',
      'MANUAL',
      'demo',
      'gpt-5',
      0,
      now,
      now,
      now,
      now,
      options.metadata ?? '{}',
    );
  return { id, uid };
}

function insertArtifact(ctx: TestContext, runId: string, kind: string, content: string): void {
  const now = new Date().toISOString();
  ctx.sqlite
    .prepare(
      `insert into artifacts (id,uid,run_id,work_item_id,kind,name,content,mime,sha256,created_at)
       values (?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(`art_${randomUUID()}`, randomUUID(), runId, null, kind, `${kind.toLowerCase()}.txt`, content, 'text/plain', '0'.repeat(64), now);
}

async function createScorerApi(
  ctx: TestContext,
  cookie: string,
  overrides: Record<string, unknown> = {},
): Promise<{ id: string; uid: string }> {
  const response = await ctx.app.inject({
    method: 'POST',
    url: `/api/app/factories/${FACTORY_UID}/scorers`,
    headers: { cookie },
    payload: scorerBody(overrides),
  });
  expect(response.statusCode).toBe(201);
  return response.json().scorer;
}

function scorerUrl(suffix = ''): string {
  return `/api/app/factories/${FACTORY_UID}/scorers${suffix}`;
}

describe('scorer API', () => {
  it('requires authentication', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const response = await ctx.app.inject({ method: 'GET', url: scorerUrl() });
    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe('authentication_required');
  });

  it('returns 404 for an unknown factory', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');
    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/app/factories/nope/scorers',
      headers: { cookie },
    });
    expect(response.statusCode).toBe(404);
  });

  it('lets a viewer read scorers, results, and metrics', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const admin = await loginAs(ctx.app, 'ada@acme.dev');
    const viewer = await loginAs(ctx.app, 'vic@acme.dev');
    const scorer = await createScorerApi(ctx, admin);
    const run = insertRun(ctx);
    await ctx.app.inject({
      method: 'POST',
      url: scorerUrl(`/${scorer.uid}/dispatch`),
      headers: { cookie: admin },
      payload: { runUid: run.uid },
    });

    for (const suffix of ['', '', `/${scorer.uid}`, `/${scorer.uid}/results`, `/${scorer.uid}/metrics`]) {
      const response = await ctx.app.inject({ method: 'GET', url: scorerUrl(suffix), headers: { cookie: viewer } });
      expect(response.statusCode).toBe(200);
    }
  });

  it('forbids a viewer from creating, changing, deleting, or dispatching', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const admin = await loginAs(ctx.app, 'ada@acme.dev');
    const viewer = await loginAs(ctx.app, 'vic@acme.dev');
    const scorer = await createScorerApi(ctx, admin);
    const run = insertRun(ctx);

    const create = await ctx.app.inject({
      method: 'POST',
      url: scorerUrl(),
      headers: { cookie: viewer },
      payload: scorerBody(),
    });
    expect(create.statusCode).toBe(403);
    const patch = await ctx.app.inject({
      method: 'PATCH',
      url: scorerUrl(`/${scorer.uid}`),
      headers: { cookie: viewer },
      payload: { description: 'changed' },
    });
    expect(patch.statusCode).toBe(403);
    const remove = await ctx.app.inject({
      method: 'DELETE',
      url: scorerUrl(`/${scorer.uid}`),
      headers: { cookie: viewer },
    });
    expect(remove.statusCode).toBe(403);
    const dispatch = await ctx.app.inject({
      method: 'POST',
      url: scorerUrl(`/${scorer.uid}/dispatch`),
      headers: { cookie: viewer },
      payload: { runUid: run.uid },
    });
    expect(dispatch.statusCode).toBe(403);
  });

  it('creates, reads, updates, lists, and deletes a scorer', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');

    const created = await createScorerApi(ctx, cookie);
    const get = await ctx.app.inject({
      method: 'GET',
      url: scorerUrl(`/${created.uid}`),
      headers: { cookie },
    });
    expect(get.statusCode).toBe(200);
    expect(get.json().scorer).toMatchObject({ uid: created.uid, passingScore: 0.5, samplingRate: 100 });

    const patch = await ctx.app.inject({
      method: 'PATCH',
      url: scorerUrl(`/${created.uid}`),
      headers: { cookie },
      payload: { description: 'Updated rubric', samplingRate: 25 },
    });
    expect(patch.statusCode).toBe(200);
    expect(patch.json().scorer).toMatchObject({ description: 'Updated rubric', samplingRate: 25 });

    const list = await ctx.app.inject({ method: 'GET', url: scorerUrl(), headers: { cookie } });
    expect(list.statusCode).toBe(200);
    expect(list.json().scorers.map((row: { uid: string }) => row.uid)).toContain(created.uid);

    const remove = await ctx.app.inject({
      method: 'DELETE',
      url: scorerUrl(`/${created.uid}`),
      headers: { cookie },
    });
    expect(remove.statusCode).toBe(204);
    const gone = await ctx.app.inject({
      method: 'GET',
      url: scorerUrl(`/${created.uid}`),
      headers: { cookie },
    });
    expect(gone.statusCode).toBe(404);
  });

  it('returns 400 with a distinct message for an invalid label set', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');

    const duplicate = await ctx.app.inject({
      method: 'POST',
      url: scorerUrl(),
      headers: { cookie },
      payload: scorerBody({
        labels: [
          { value: 'same', score: 0.1 },
          { value: 'same', score: 0.9 },
        ],
      }),
    });
    expect(duplicate.statusCode).toBe(400);
    expect(duplicate.json().error.message).toMatch(/unique/);

    const noAbove = await ctx.app.inject({
      method: 'POST',
      url: scorerUrl(),
      headers: { cookie },
      payload: scorerBody({
        labels: [
          { value: 'low', score: 0.2 },
          { value: 'also-low', score: 0.3 },
        ],
      }),
    });
    expect(noAbove.statusCode).toBe(400);
    expect(noAbove.json().error.message).toMatch(/passingScore/);
  });

  it('returns 404 for an unknown scorer', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');
    for (const method of ['GET', 'PATCH', 'DELETE'] as const) {
      const response = await ctx.app.inject({
        method,
        url: scorerUrl('/missing'),
        headers: { cookie },
        ...(method === 'PATCH' ? { payload: { description: 'x' } } : {}),
      });
      expect(response.statusCode).toBe(404);
    }
    const results = await ctx.app.inject({
      method: 'GET',
      url: scorerUrl('/missing/results'),
      headers: { cookie },
    });
    expect(results.statusCode).toBe(404);
  });

  it('dispatches on demand, replaces the prior result, and paginates results', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');
    const scorer = await createScorerApi(ctx, cookie);
    const runs = [insertRun(ctx), insertRun(ctx), insertRun(ctx)];
    insertArtifact(ctx, runs[0]!.id, 'TEST_OUTPUT', '$ npm test\nAll tests passed');

    for (const run of runs) {
      const response = await ctx.app.inject({
        method: 'POST',
        url: scorerUrl(`/${scorer.uid}/dispatch`),
        headers: { cookie },
        payload: { runUid: run.uid },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json().result.scorerId).toBe(scorer.id);
    }

    const again = await ctx.app.inject({
      method: 'POST',
      url: scorerUrl(`/${scorer.uid}/dispatch`),
      headers: { cookie },
      payload: { runUid: runs[0]!.uid },
    });
    expect(again.statusCode).toBe(200);

    const firstPage = await ctx.app.inject({
      method: 'GET',
      url: scorerUrl(`/${scorer.uid}/results?limit=2&offset=0`),
      headers: { cookie },
    });
    expect(firstPage.statusCode).toBe(200);
    expect(firstPage.json()).toMatchObject({ total: 3, limit: 2, offset: 0 });
    expect(firstPage.json().results).toHaveLength(2);

    const secondPage = await ctx.app.inject({
      method: 'GET',
      url: scorerUrl(`/${scorer.uid}/results?limit=2&offset=2`),
      headers: { cookie },
    });
    expect(secondPage.json().results).toHaveLength(1);
    expect(secondPage.json().total).toBe(3);

    const metrics = await ctx.app.inject({
      method: 'GET',
      url: scorerUrl(`/${scorer.uid}/metrics`),
      headers: { cookie },
    });
    expect(metrics.statusCode).toBe(200);
    expect(metrics.json().metrics).toMatchObject({ total: 3 });
  });

  it('dispatches through the run-scoped route as well', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');
    const scorer = await createScorerApi(ctx, cookie);
    const run = insertRun(ctx);

    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/factories/${FACTORY_UID}/runs/${run.uid}/scorer_dispatch`,
      headers: { cookie },
      payload: { scorerUid: scorer.uid },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().result).toMatchObject({ scorerId: scorer.id, runId: run.id });
  });

  it('samples automatically after finishRun and records the projection once', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');
    await createScorerApi(ctx, cookie, { samplingRate: 100 });
    const factory = ctx.db.select().from(factories).where(eq(factories.uid, FACTORY_UID)).get();
    if (!factory) throw new Error('seed factory missing');
    const agent = ctx.db
      .select()
      .from(agents)
      .where(and(eq(agents.factoryId, factory.id), eq(agents.name, 'implementer')))
      .get();
    const item = ctx.db.select().from(workItems).where(eq(workItems.factoryId, factory.id)).get();
    if (!agent || !item) throw new Error('seed is missing an implementer or work item');

    const run = enqueueRun(ctx.db, ctx.events, {
      factoryId: factory.id,
      workItemId: item.id,
      agentId: agent.id,
      stage: 'IMPLEMENT',
      title: 'Auto sampled run',
      prompt: 'do the work',
    });
    insertArtifact(ctx, run.id, 'TEST_OUTPUT', '$ npm test\nAll tests passed');
    const finished = finishRun(ctx.db, ctx.events, run.id, { status: 'SUCCEEDED' });
    expect(finished.status).toBe('SUCCEEDED');

    const audits = ctx.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'scorer.results_sampled'))
      .all();
    expect(audits).toHaveLength(1);
    expect(JSON.parse(audits[0]?.detail ?? '{}')).toMatchObject({
      projection: 'scorer_results',
      trigger: 'run_finished',
      runUid: run.uid,
    });
  });

  it('refuses to dispatch a scorer from another factory', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');
    const factory = ctx.db.select().from(factories).where(eq(factories.uid, FACTORY_UID)).get();
    if (!factory) throw new Error('seed factory missing');
    const other = `fac_other_${randomUUID().slice(0, 8)}`;
    ctx.db
      .insert(factories)
      .values({
        id: other,
        uid: `other-${randomUUID().slice(0, 8)}`,
        teamId: factory.teamId,
        name: 'Other',
        alias: other,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      })
      .run();
    const foreign = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/factories/${FACTORY_UID}/scorers`,
      headers: { cookie },
      payload: scorerBody({ name: 'Foreign' }),
    });
    // A scorer created through this factory belongs to this factory; the check
    // that matters is a run from another factory being handed to it.
    expect(foreign.statusCode).toBe(201);
    const scorer = foreign.json().scorer;
    const otherAgent = ctx.db
      .select()
      .from(agents)
      .where(eq(agents.factoryId, factory.id))
      .get()!;
    const otherItem = ctx.db
      .select()
      .from(workItems)
      .where(eq(workItems.factoryId, factory.id))
      .get()!;
    const foreignRun = `run_foreign_${randomUUID().slice(0, 8)}`;
    const foreignRunUid = randomUUID();
    const now = new Date().toISOString();
    ctx.sqlite
      .prepare(
        `insert into runs (id,uid,factory_id,work_item_id,agent_id,title,prompt,stage,status,
           source,harness,model,queued_at,finished_at,created_at,updated_at,metadata)
         values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        foreignRun,
        foreignRunUid,
        other,
        otherItem.id,
        otherAgent.id,
        'foreign',
        'foreign',
        'IMPLEMENT',
        'SUCCEEDED',
        'MANUAL',
        'demo',
        'gpt-5',
        now,
        now,
        now,
        now,
        '{}',
      );
    const response = await ctx.app.inject({
      method: 'POST',
      url: scorerUrl(`/${scorer.uid}/dispatch`),
      headers: { cookie },
      payload: { runUid: foreignRunUid },
    });
    expect(response.statusCode).toBe(404);
  });
});
