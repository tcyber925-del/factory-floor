import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { and, eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { FILTERABLE_HARNESSES } from '../../src/core/defaults';
import { uuid } from '../../src/core/ids';
import { finishRun } from '../../src/core/runs';
import { buildWorkerDeps, startWorker, stopWorker } from '../../src/core/orchestrator/worker';
import { agents, environments, factories, runEvents, runs, teams, workItems } from '../../src/db/schema';
import { closeApp, loginAs, makeApp, testConfig, type TestContext } from './helpers';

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

async function waitFor(predicate: () => boolean, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for condition');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function runRow(ctx: TestContext, id: string) {
  return ctx.db.select().from(runs).where(eq(runs.id, id)).get();
}

interface CreatedRun {
  run: { id: string; uid: string; stage: string; status: string; source: string; parentRunId: string | null };
  work_item_uid: string;
}

async function createRun(
  ctx: TestContext,
  cookie: string,
  payload: Record<string, unknown> = {},
): Promise<CreatedRun> {
  const response = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/agent/runs',
    headers: { cookie },
    payload: { factory_uid: 'demo-payments', prompt: 'Add a health check endpoint', ...payload },
  });
  expect(response.statusCode).toBe(201);
  return response.json() as CreatedRun;
}

/** A factory the seeded users cannot see, plus one run inside it. */
function insertHiddenRun(ctx: TestContext): string {
  const now = new Date().toISOString();
  const runUid = uuid();
  ctx.db
    .insert(teams)
    .values({ id: 'team_hidden', name: 'Hidden Team', slug: 'hidden-team', createdAt: now })
    .run();
  ctx.db
    .insert(factories)
    .values({
      id: 'fac_hidden',
      uid: uuid(),
      teamId: 'team_hidden',
      name: 'Hidden',
      alias: 'hidden',
      createdAt: now,
      updatedAt: now,
    })
    .run();
  ctx.db
    .insert(agents)
    .values({
      id: 'agt_hidden',
      uid: uuid(),
      factoryId: 'fac_hidden',
      name: 'hidden-triage',
      displayName: 'Hidden Triage',
      agentType: 'TRIAGE',
      createdAt: now,
      updatedAt: now,
    })
    .run();
  ctx.db
    .insert(workItems)
    .values({
      id: 'wi_hidden',
      uid: uuid(),
      factoryId: 'fac_hidden',
      title: 'Hidden task',
      prompt: 'Hidden task',
      createdAt: now,
      updatedAt: now,
    })
    .run();
  ctx.db
    .insert(runs)
    .values({
      id: 'run_hidden',
      uid: runUid,
      factoryId: 'fac_hidden',
      workItemId: 'wi_hidden',
      agentId: 'agt_hidden',
      title: 'Hidden run',
      prompt: 'Hidden run',
      stage: 'TRIAGE',
      status: 'SUCCEEDED',
      source: 'MANUAL',
      harness: 'demo',
      queuedAt: now,
      createdAt: now,
      updatedAt: now,
    })
    .run();
  return runUid;
}

/** A finished run stored with an agent's raw harness alias, not its internal name. */
function insertAliasRun(
  ctx: TestContext,
  harness: string,
  createdAt = new Date().toISOString(),
): string {
  const now = createdAt;
  const triage = ctx.db
    .select()
    .from(agents)
    .where(and(eq(agents.factoryId, 'fac_demo_payments'), eq(agents.agentType, 'TRIAGE')))
    .get();
  if (!triage) throw new Error('demo payments factory has no triage agent');
  const runUid = uuid();
  const workItemId = `wi_alias_${harness}`;
  ctx.db
    .insert(workItems)
    .values({
      id: workItemId,
      uid: uuid(),
      factoryId: 'fac_demo_payments',
      title: `Alias ${harness}`,
      prompt: `Alias ${harness}`,
      createdAt: now,
      updatedAt: now,
    })
    .run();
  ctx.db
    .insert(runs)
    .values({
      id: `run_alias_${harness}`,
      uid: runUid,
      factoryId: 'fac_demo_payments',
      workItemId,
      agentId: triage.id,
      title: `Alias ${harness}`,
      prompt: `Alias ${harness}`,
      stage: 'TRIAGE',
      status: 'SUCCEEDED',
      source: 'MANUAL',
      harness,
      queuedAt: now,
      createdAt: now,
      updatedAt: now,
    })
    .run();
  return runUid;
}

describe('v1 agent runs', () => {
  it('filters the run list by state', async () => {
    const ctx = await setup();
    const cookie = await loginAs(ctx.app, 'lin@acme.dev');

    const all = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/agent/runs?limit=100',
      headers: { cookie },
    });
    expect(all.statusCode).toBe(200);
    const allBody = all.json() as { data: Array<{ status: string }>; next_cursor: string | null };
    expect(allBody.data.length).toBeGreaterThan(0);

    const succeeded = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/agent/runs?state=SUCCEEDED&limit=100',
      headers: { cookie },
    });
    expect(succeeded.statusCode).toBe(200);
    const succeededBody = succeeded.json() as {
      data: Array<{ status: string }>;
      next_cursor: string | null;
    };
    expect(succeededBody.data.length).toBeGreaterThan(0);
    expect(succeededBody.data.every((run) => run.status === 'SUCCEEDED')).toBe(true);
    expect(succeededBody.data.length).toBeLessThan(allBody.data.length);
  });

  it('pages the run list with a cursor', async () => {
    const ctx = await setup();
    const cookie = await loginAs(ctx.app, 'lin@acme.dev');

    const first = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/agent/runs?limit=2',
      headers: { cookie },
    });
    expect(first.statusCode).toBe(200);
    const page1 = first.json() as { data: Array<{ id: string }>; next_cursor: string | null };
    expect(page1.data).toHaveLength(2);
    expect(page1.next_cursor).not.toBeNull();

    const second = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/agent/runs?limit=2&cursor=${page1.next_cursor}`,
      headers: { cookie },
    });
    expect(second.statusCode).toBe(200);
    const page2 = second.json() as { data: Array<{ id: string }> };
    expect(page2.data).toHaveLength(2);
    const firstIds = new Set(page1.data.map((run) => run.id));
    expect(page2.data.some((run) => firstIds.has(run.id))).toBe(false);

    const badCursor = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/agent/runs?cursor=not-a-cursor',
      headers: { cookie },
    });
    expect(badCursor.statusCode).toBe(400);
    expect(badCursor.json()).toMatchObject({ error: { code: 'invalid_request' } });
  });

  it('rejects an unknown state instead of returning an empty list', async () => {
    const ctx = await setup();
    const cookie = await loginAs(ctx.app, 'lin@acme.dev');

    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/agent/runs?state=NOT_A_STATE',
      headers: { cookie },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ error: { code: 'invalid_request' } });
  });

  it('answers 404 for a run in a factory the caller cannot see', async () => {
    const ctx = await setup();
    const cookie = await loginAs(ctx.app, 'lin@acme.dev');
    const hiddenRunUid = insertHiddenRun(ctx);

    const response = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/agent/runs/${hiddenRunUid}`,
      headers: { cookie },
    });
    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ error: { code: 'resource_not_found' } });

    const timeline = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/agent/runs/${hiddenRunUid}/timeline`,
      headers: { cookie },
    });
    expect(timeline.statusCode).toBe(404);
    expect(timeline.json()).toMatchObject({ error: { code: 'resource_not_found' } });

    const list = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/agent/runs?limit=100',
      headers: { cookie },
    });
    const listBody = list.json() as { data: Array<{ uid: string }> };
    expect(listBody.data.some((run) => run.uid === hiddenRunUid)).toBe(false);
  });

  it('returns a visible run with its work item uid and timeline', async () => {
    const ctx = await setup();
    const cookie = await loginAs(ctx.app, 'lin@acme.dev');
    const created = await createRun(ctx, cookie);

    const detail = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/agent/runs/${created.run.uid}`,
      headers: { cookie },
    });
    expect(detail.statusCode).toBe(200);
    const detailBody = detail.json() as {
      run: { uid: string };
      work_item_uid: string;
    };
    expect(detailBody.run.uid).toBe(created.run.uid);
    expect(detailBody.work_item_uid).toBe(created.work_item_uid);

    const timeline = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/agent/runs/${created.run.uid}/timeline`,
      headers: { cookie },
    });
    expect(timeline.statusCode).toBe(200);
    const timelineBody = timeline.json() as { data: Array<{ type: string }> };
    expect(timelineBody.data.some((event) => event.type === 'created')).toBe(true);
  });

  it('creates a TRIAGE run and the task appears in the factory task list', async () => {
    const ctx = await setup();
    const cookie = await loginAs(ctx.app, 'lin@acme.dev');

    const created = await createRun(ctx, cookie);
    expect(created.run.stage).toBe('TRIAGE');
    expect(typeof created.work_item_uid).toBe('string');

    const tasks = await ctx.app.inject({
      method: 'GET',
      url: '/api/app/work-items?factory=demo-payments',
      headers: { cookie },
    });
    expect(tasks.statusCode).toBe(200);
    const taskBody = tasks.json() as { workItems: Array<{ uid: string }> };
    expect(taskBody.workItems.some((item) => item.uid === created.work_item_uid)).toBe(true);
  });

  it('still starts at TRIAGE when the body names an IMPLEMENT agent', async () => {
    const ctx = await setup();
    const cookie = await loginAs(ctx.app, 'lin@acme.dev');
    const implementer = ctx.db
      .select()
      .from(agents)
      .where(and(eq(agents.factoryId, 'fac_demo_payments'), eq(agents.agentType, 'IMPLEMENT')))
      .get();
    if (!implementer) throw new Error('demo payments factory has no implementer agent');

    const created = await createRun(ctx, cookie, {
      prompt: 'Implement the change',
      agent_uid: implementer.uid,
    });
    expect(created.run.stage).toBe('TRIAGE');

    const detail = await ctx.app.inject({
      method: 'GET',
      url: `/api/app/work-items/${created.work_item_uid}`,
      headers: { cookie },
    });
    expect(detail.statusCode).toBe(200);
    const detailBody = detail.json() as { runs: Array<{ stage: string }> };
    expect(detailBody.runs.some((run) => run.stage === 'IMPLEMENT')).toBe(false);
  });

  it('refuses a follow-up on a running run and enqueues one on a finished run', async () => {
    const ctx = await setup();
    const cookie = await loginAs(ctx.app, 'lin@acme.dev');
    const running = await createRun(ctx, cookie);

    const refused = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/agent/runs/${running.run.uid}/followups`,
      headers: { cookie },
      payload: { prompt: 'Please continue' },
    });
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ error: { code: 'conflict' } });

    // A finished run that still owns its item's stage is the follow-up case.
    const finished = await createRun(ctx, cookie);
    ctx.db
      .update(runs)
      .set({ status: 'FAILED', finishedAt: new Date().toISOString() })
      .where(eq(runs.id, finished.run.id))
      .run();

    const followup = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/agent/runs/${finished.run.uid}/followups`,
      headers: { cookie },
      payload: { prompt: 'Please continue' },
    });
    expect(followup.statusCode).toBe(201);
    const followupBody = followup.json() as {
      run: { stage: string; source: string; parentRunId: string | null; status: string };
    };
    expect(followupBody.run.stage).toBe('TRIAGE');
    expect(followupBody.run.source).toBe('FOLLOWUP');
    expect(followupBody.run.parentRunId).toBe(finished.run.id);
    expect(followupBody.run.status).toBe('QUEUED');
  });

  it('retries a failed run with its original title and records the parent', async () => {
    const ctx = await setup();
    const cookie = await loginAs(ctx.app, 'lin@acme.dev');
    const created = await createRun(ctx, cookie, { title: 'Retry the health check' });
    // Fail through the lifecycle so the work item reaches FAILED in place.
    finishRun(ctx.db, ctx.events, created.run.id, {
      status: 'FAILED',
      error: 'workspace setup failed',
    });

    const retry = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/agent/runs/${created.run.uid}/retry`,
      headers: { cookie },
    });
    expect(retry.statusCode).toBe(201);
    const body = retry.json() as {
      run: { uid: string; source: string; status: string; title: string; parentRunId: string | null };
    };
    expect(body.run.source).toBe('RETRY');
    expect(body.run.status).toBe('QUEUED');
    // The title is copied, not prefixed the way a follow-up title is.
    expect(body.run.title).toBe('Retry the health check');
    expect(body.run.parentRunId).toBe(created.run.id);

    const refused = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/agent/runs/${body.run.uid}/retry`,
      headers: { cookie },
    });
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({
      error: {
        code: 'conflict',
        message: expect.stringContaining('only a FAILED run can be retried'),
      },
    });
  });

  it('cancels and interrupts runs through the same core paths', async () => {
    const ctx = await setup();
    const cookie = await loginAs(ctx.app, 'lin@acme.dev');

    const toCancel = await createRun(ctx, cookie);
    const cancelled = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/agent/runs/${toCancel.run.uid}/cancel`,
      headers: { cookie },
    });
    expect(cancelled.statusCode).toBe(200);
    expect(cancelled.json()).toMatchObject({ run: { status: 'CANCELLED' } });

    const toInterrupt = await createRun(ctx, cookie);
    const interrupted = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/agent/runs/${toInterrupt.run.uid}/interrupt`,
      headers: { cookie },
    });
    expect(interrupted.statusCode).toBe(200);
    expect(interrupted.json()).toMatchObject({ run: { status: 'INTERRUPTED' } });
  });

  it('flags a running run with no controller and interrupts a running run', async () => {
    const ctx = await setup();
    const cookie = await loginAs(ctx.app, 'lin@acme.dev');

    const running = await createRun(ctx, cookie);
    ctx.db
      .update(runs)
      .set({ status: 'INPROGRESS', startedAt: new Date().toISOString() })
      .where(eq(runs.id, running.run.id))
      .run();

    // No in-process controller exists, so the route must publish the flag and
    // leave the run for the poll watcher instead of finishing it itself.
    const cancelled = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/agent/runs/${running.run.uid}/cancel`,
      headers: { cookie },
    });
    expect(cancelled.statusCode).toBe(200);
    const cancelBody = cancelled.json() as {
      run: { status: string; cancelRequested: boolean };
    };
    expect(cancelBody.run.status).toBe('INPROGRESS');
    expect(cancelBody.run.cancelRequested).toBe(true);
    const flagged = ctx.db.select().from(runs).where(eq(runs.id, running.run.id)).get();
    expect(flagged?.cancelRequested).toBe(true);

    // Clear the active run so the next dispatch is not capped, then interrupt.
    ctx.db
      .update(runs)
      .set({ status: 'CANCELLED', finishedAt: new Date().toISOString() })
      .where(eq(runs.id, running.run.id))
      .run();
    const toInterrupt = await createRun(ctx, cookie);
    ctx.db
      .update(runs)
      .set({ status: 'INPROGRESS', startedAt: new Date().toISOString() })
      .where(eq(runs.id, toInterrupt.run.id))
      .run();

    const interrupted = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/agent/runs/${toInterrupt.run.uid}/interrupt`,
      headers: { cookie },
    });
    expect(interrupted.statusCode).toBe(200);
    expect(interrupted.json()).toMatchObject({ run: { status: 'INTERRUPTED' } });
  });

  it('aborts an in-flight harness when the cancel route is called', async () => {
    const ctx = await setup();
    const cookie = await loginAs(ctx.app, 'lin@acme.dev');
    const created = await createRun(ctx, cookie);

    const deps = {
      ...buildWorkerDeps({ db: ctx.db, events: ctx.events, config: testConfig(ctx.dataDir) }),
      demoSpeed: 200,
      cancelPollMs: 10,
    };
    startWorker(deps, 10);
    try {
      await waitFor(() => runRow(ctx, created.run.id)?.status === 'INPROGRESS');

      const cancelled = await ctx.app.inject({
        method: 'POST',
        url: `/api/v1/agent/runs/${created.run.uid}/cancel`,
        headers: { cookie },
      });
      expect(cancelled.statusCode).toBe(200);

      // `abortRun` must reach the registered controller so the worker's abort
      // branch finishes the run, rather than leaving it to the cancel flag.
      await waitFor(() => runRow(ctx, created.run.id)?.status === 'CANCELLED');
      expect(runRow(ctx, created.run.id)?.error).toBe('cancelled by request');
    } finally {
      stopWorker();
    }
  });

  it('accepts every harness the vendored schema declares', () => {
    const schemaPath = fileURLToPath(
      new URL('../../schemas/warp/v1alpha1/common.schema.json', import.meta.url),
    );
    const schema = JSON.parse(readFileSync(schemaPath, 'utf8')) as {
      $defs: { harnessCommonProperties: { properties: { type: { enum: Array<string | null> } } } };
    };
    const declared = schema.$defs.harnessCommonProperties.properties.type.enum.filter(
      (value): value is string => value !== null,
    );
    expect(declared.length).toBeGreaterThan(0);
    for (const harness of declared) expect(FILTERABLE_HARNESSES).toContain(harness);
  });

  it('filters by source and harness, and rejects an unknown harness or date', async () => {
    const ctx = await setup();
    const cookie = await loginAs(ctx.app, 'lin@acme.dev');

    // Runs can store an agent's raw alias, so a filter must match either form.
    const ozRunUid = insertAliasRun(ctx, 'oz');
    const claudeRunUid = insertAliasRun(ctx, 'claude-code');
    // A definition can store a schema-only harness the runtime does not execute.
    const geminiRunUid = insertAliasRun(ctx, 'gemini');
    const oldRunUid = insertAliasRun(ctx, 'demo', '2020-01-01T00:00:00.000Z');

    const manual = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/agent/runs?source=MANUAL&limit=100',
      headers: { cookie },
    });
    expect(manual.statusCode).toBe(200);
    const manualBody = manual.json() as { data: Array<{ source: string }> };
    expect(manualBody.data.length).toBeGreaterThan(0);
    expect(manualBody.data.every((run) => run.source === 'MANUAL')).toBe(true);

    const demo = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/agent/runs?harness=demo&limit=100',
      headers: { cookie },
    });
    expect(demo.statusCode).toBe(200);
    const demoBody = demo.json() as { data: Array<{ harness: string; uid: string }> };
    expect(demoBody.data.length).toBeGreaterThan(0);
    expect(demoBody.data.every((run) => ['demo', 'oz'].includes(run.harness))).toBe(true);
    expect(demoBody.data.some((run) => run.uid === ozRunUid)).toBe(true);

    // The official `oz` identifier resolves to the internal `demo` harness.
    const alias = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/agent/runs?harness=oz&limit=100',
      headers: { cookie },
    });
    expect(alias.statusCode).toBe(200);
    expect(alias.json()).toEqual(demo.json());

    const claudeAlias = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/agent/runs?harness=claude&limit=100',
      headers: { cookie },
    });
    expect(claudeAlias.statusCode).toBe(200);
    const claudeBody = claudeAlias.json() as { data: Array<{ harness: string; uid: string }> };
    expect(claudeBody.data.some((run) => run.uid === claudeRunUid)).toBe(true);
    expect(claudeBody.data.every((run) => run.harness === 'claude-code')).toBe(true);

    const gemini = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/agent/runs?harness=gemini&limit=100',
      headers: { cookie },
    });
    expect(gemini.statusCode).toBe(200);
    const geminiBody = gemini.json() as { data: Array<{ harness: string; uid: string }> };
    expect(geminiBody.data.some((run) => run.uid === geminiRunUid)).toBe(true);
    expect(geminiBody.data.every((run) => run.harness === 'gemini')).toBe(true);

    const recent = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/agent/runs?from=2021-01-01&limit=100',
      headers: { cookie },
    });
    expect(recent.statusCode).toBe(200);
    const recentBody = recent.json() as { data: Array<{ uid: string; createdAt: string }> };
    expect(recentBody.data.length).toBeGreaterThan(0);
    expect(recentBody.data.every((run) => run.createdAt >= '2021-01-01T00:00:00.000Z')).toBe(true);
    expect(recentBody.data.some((run) => run.uid === oldRunUid)).toBe(false);

    const old = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/agent/runs?to=2020-12-31&limit=100',
      headers: { cookie },
    });
    expect(old.statusCode).toBe(200);
    const oldBody = old.json() as { data: Array<{ uid: string; createdAt: string }> };
    expect(oldBody.data.some((run) => run.uid === oldRunUid)).toBe(true);
    expect(oldBody.data.every((run) => run.createdAt <= '2020-12-31T23:59:59.999Z')).toBe(true);

    const unknownHarness = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/agent/runs?harness=not-a-harness',
      headers: { cookie },
    });
    expect(unknownHarness.statusCode).toBe(400);
    expect(unknownHarness.json()).toMatchObject({ error: { code: 'invalid_request' } });

    const invalidDate = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/agent/runs?from=not-a-date',
      headers: { cookie },
    });
    expect(invalidDate.statusCode).toBe(400);
    expect(invalidDate.json()).toMatchObject({ error: { code: 'invalid_request' } });

    const inverted = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/agent/runs?from=2026-12-01&to=2026-11-01',
      headers: { cookie },
    });
    expect(inverted.statusCode).toBe(400);
    expect(inverted.json()).toMatchObject({ error: { code: 'invalid_request' } });
  });

  it('requires authentication and FACTORY_USER for mutations', async () => {
    const ctx = await setup();
    const anonymous = await ctx.app.inject({ method: 'GET', url: '/api/v1/agent/runs' });
    expect(anonymous.statusCode).toBe(401);
    expect(anonymous.json()).toMatchObject({ error: { code: 'authentication_required' } });

    const cookie = await loginAs(ctx.app, 'lin@acme.dev');
    const created = await createRun(ctx, cookie);
    const viewerCookie = await loginAs(ctx.app, 'vic@acme.dev');

    const create = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/agent/runs',
      headers: { cookie: viewerCookie },
      payload: { factory_uid: 'demo-payments', prompt: 'Viewer cannot start this' },
    });
    expect(create.statusCode).toBe(403);
    expect(create.json()).toMatchObject({ error: { code: 'not_authorized' } });

    for (const action of ['followups', 'retry', 'interrupt', 'cancel'] as const) {
      const response = await ctx.app.inject({
        method: 'POST',
        url: `/api/v1/agent/runs/${created.run.uid}/${action}`,
        headers: { cookie: viewerCookie },
        payload: action === 'followups' ? { prompt: 'Viewer follow-up' } : undefined,
      });
      expect(response.statusCode).toBe(403);
      expect(response.json()).toMatchObject({ error: { code: 'not_authorized' } });
    }
  });

  it('projects the run list without the prompt and keeps it on the detail route', async () => {
    const ctx = await setup();
    const cookie = await loginAs(ctx.app, 'lin@acme.dev');
    const prompt = 'Line one\nLine two';
    const created = await createRun(ctx, cookie, { prompt });

    const list = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/agent/runs?limit=100',
      headers: { cookie },
    });
    expect(list.statusCode).toBe(200);
    const body = list.json() as { data: Array<Record<string, unknown>> };
    const row = body.data.find((run) => run.uid === created.run.uid);
    if (!row) throw new Error('created run missing from the list');

    // A page of full RunDtos could carry megabytes of prompt; the list is a
    // summary and the detail route owns the prompt.
    expect(row).not.toHaveProperty('prompt');
    expect(row).toMatchObject({
      id: created.run.id,
      uid: created.run.uid,
      status: 'QUEUED',
      workItemUid: created.work_item_uid,
      workItemTitle: 'Line one',
      title: 'Line one',
    });
    for (const field of [
      'inputTokens',
      'outputTokens',
      'costCents',
      'createdAt',
      'updatedAt',
      'queuedAt',
      'startedAt',
      'finishedAt',
    ]) {
      expect(row).toHaveProperty(field);
    }

    const detail = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/agent/runs/${created.run.uid}`,
      headers: { cookie },
    });
    expect(detail.statusCode).toBe(200);
    expect((detail.json() as { run: { prompt: string } }).run.prompt).toBe(prompt);
  });

  it('pages the run timeline with the shared envelope', async () => {
    const ctx = await setup();
    const cookie = await loginAs(ctx.app, 'lin@acme.dev');
    const created = await createRun(ctx, cookie);

    const now = Date.now();
    for (let index = 0; index < 3; index += 1) {
      ctx.db
        .insert(runEvents)
        .values({
          id: `evt_page_${index}`,
          runId: created.run.id,
          seq: 100 + index,
          type: `page-${index}`,
          title: `Page ${index}`,
          createdAt: new Date(now + index * 1000).toISOString(),
        })
        .run();
    }

    const first = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/agent/runs/${created.run.uid}/timeline?limit=2`,
      headers: { cookie },
    });
    expect(first.statusCode).toBe(200);
    const page1 = first.json() as {
      data: Array<{ id: string }>;
      next_cursor: string | null;
    };
    expect(page1.data.map((event) => event.id)).toEqual(['evt_page_2', 'evt_page_1']);
    expect(page1.next_cursor).not.toBeNull();

    const second = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/agent/runs/${created.run.uid}/timeline?limit=2&cursor=${page1.next_cursor}`,
      headers: { cookie },
    });
    expect(second.statusCode).toBe(200);
    const page2 = second.json() as { data: Array<{ id: string }> };
    const page1Ids = new Set(page1.data.map((event) => event.id));
    expect(page2.data.length).toBeGreaterThan(0);
    expect(page2.data.some((event) => page1Ids.has(event.id))).toBe(false);
    expect(page2.data.some((event) => event.id === 'evt_page_0')).toBe(true);

    const badCursor = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/agent/runs/${created.run.uid}/timeline?cursor=not-a-cursor`,
      headers: { cookie },
    });
    expect(badCursor.statusCode).toBe(400);
    expect(badCursor.json()).toMatchObject({ error: { code: 'invalid_request' } });
  });

  it('pages the environments list with the shared envelope', async () => {
    const ctx = await setup();
    const cookie = await loginAs(ctx.app, 'lin@acme.dev');
    for (const id of ['env_page_a', 'env_page_b']) {
      ctx.db
        .insert(environments)
        .values({ id, factoryId: 'fac_demo_payments', name: id })
        .run();
    }

    const first = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/agent/environments?limit=2',
      headers: { cookie },
    });
    expect(first.statusCode).toBe(200);
    const page1 = first.json() as {
      data: Array<{ id: string }>;
      next_cursor: string | null;
    };
    // Environments have no created_at, so the ULID id carries the position.
    expect(page1.data.map((environment) => environment.id)).toEqual(['env_page_b', 'env_page_a']);
    expect(page1.next_cursor).not.toBeNull();

    const second = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/agent/environments?limit=2&cursor=${page1.next_cursor}`,
      headers: { cookie },
    });
    expect(second.statusCode).toBe(200);
    const page2 = second.json() as { data: Array<{ id: string }> };
    const page1Ids = new Set(page1.data.map((environment) => environment.id));
    expect(page2.data.length).toBeGreaterThan(0);
    expect(page2.data.some((environment) => page1Ids.has(environment.id))).toBe(false);

    const whole = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/agent/environments?limit=100',
      headers: { cookie },
    });
    expect(whole.statusCode).toBe(200);
    expect((whole.json() as { next_cursor: string | null }).next_cursor).toBeNull();

    const badCursor = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/agent/environments?cursor=not-a-cursor',
      headers: { cookie },
    });
    expect(badCursor.statusCode).toBe(400);
    expect(badCursor.json()).toMatchObject({ error: { code: 'invalid_request' } });
  });

  it('orders and limits environments in SQL rather than loading every row', async () => {
    const ctx = await setup();
    const cookie = await loginAs(ctx.app, 'lin@acme.dev');
    const ids = ['env_sql_f', 'env_sql_e', 'env_sql_d', 'env_sql_c', 'env_sql_b', 'env_sql_a'];
    for (const id of ids) {
      ctx.db.insert(environments).values({ id, factoryId: 'fac_demo_payments', name: id }).run();
    }

    // Count the rows the route materializes from `environments`. The in-memory
    // sort this replaces read every visible row, so a two-row page would read
    // more than `limit + 1`.
    type Prepare = (sql: string) => { all: (...params: never[]) => unknown[] };
    const sqlite = ctx.sqlite as unknown as { prepare: Prepare };
    const originalPrepare = sqlite.prepare.bind(sqlite);
    let rowsRead = 0;
    sqlite.prepare = (sql) => {
      const statement = originalPrepare(sql);
      if (!sql.includes('"environments"')) return statement;
      const all = statement.all.bind(statement);
      statement.all = (...params) => {
        const rows = all(...params);
        rowsRead += rows.length;
        return rows;
      };
      return statement;
    };

    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/agent/environments?limit=2',
      headers: { cookie },
    });
    expect(response.statusCode).toBe(200);
    const page = response.json() as { data: Array<{ id: string }>; next_cursor: string | null };
    expect(page.data.map((environment) => environment.id)).toEqual(['env_sql_f', 'env_sql_e']);
    expect(page.next_cursor).not.toBeNull();
    expect(rowsRead).toBe(3);
  });

  it('lists the model catalog and the caller-visible environments', async () => {
    const ctx = await setup();
    const cookie = await loginAs(ctx.app, 'lin@acme.dev');
    insertHiddenRun(ctx);
    ctx.db
      .insert(environments)
      .values({ id: 'env_hidden', factoryId: 'fac_hidden', name: 'hidden' })
      .run();

    const models = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/agent/models',
      headers: { cookie },
    });
    expect(models.statusCode).toBe(200);
    const modelBody = models.json() as { data: string[] };
    expect(Array.isArray(modelBody.data)).toBe(true);
    expect(modelBody.data).toContain('auto');

    const environmentsResponse = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/agent/environments',
      headers: { cookie },
    });
    expect(environmentsResponse.statusCode).toBe(200);
    const environmentBody = environmentsResponse.json() as {
      data: Array<{ factoryId: string; name: string } & Record<string, unknown>>;
    };
    expect(environmentBody.data.length).toBeGreaterThan(0);
    expect(environmentBody.data.every((environment) => environment.factoryId !== 'fac_hidden')).toBe(
      true,
    );
    // The seeded environments carry env vars, but a cross-factory list must not
    // spread them: they can hold credentials.
    const seededHasEnvVars = ctx.db
      .select()
      .from(environments)
      .where(eq(environments.factoryId, 'fac_demo_payments'))
      .all()
      .some((environment) => environment.envVars !== '{}');
    expect(seededHasEnvVars).toBe(true);
    expect(environmentBody.data.every((environment) => !('envVars' in environment))).toBe(true);
  });
});
