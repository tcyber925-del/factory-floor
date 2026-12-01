import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { compareDesc } from '../../src/server/routes/v1/envelope';
import { auditLog, conversations, factories, runs, workItems } from '../../src/db/schema';
import { closeApp, loginAs, makeApp, type TestContext } from './helpers';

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

function factoryIdOf(ctx: TestContext, uid: string): string {
  const row = ctx.db.select().from(factories).where(eq(factories.uid, uid)).get();
  if (!row) throw new Error(`factory ${uid} is not seeded`);
  return row.id;
}

function seededTaskUids(ctx: TestContext, factoryUid: string): string[] {
  const factoryId = factoryIdOf(ctx, factoryUid);
  return ctx.db
    .select()
    .from(workItems)
    .all()
    .filter((row) => row.factoryId === factoryId)
    .sort(compareDesc)
    .map((row) => row.uid);
}

async function createTask(
  ctx: TestContext,
  cookie: string,
  payload: { title: string; prompt: string },
): Promise<{
  task: { id: string; uid: string; title: string; status: string; stage: string };
  run: { id: string; uid: string; stage: string; status: string } | null;
}> {
  const response = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/factory/demo-payments/tasks',
    headers: { cookie },
    payload,
  });
  expect(response.statusCode).toBe(201);
  return response.json() as {
    task: { id: string; uid: string; title: string; status: string; stage: string };
    run: { id: string; uid: string; stage: string; status: string } | null;
  };
}

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('v1 task routes', () => {
  it('pages tasks by (createdAt, id) descending without repeating a row', async () => {
    const ctx = await setup();
    const cookie = await loginAs(ctx.app, 'lin@acme.dev');
    const expected = seededTaskUids(ctx, 'demo-payments');
    expect(expected.length).toBeGreaterThanOrEqual(4);

    const first = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/factory/demo-payments/tasks?limit=2',
      headers: { cookie },
    });
    expect(first.statusCode).toBe(200);
    const page1 = first.json() as {
      data: Array<{ uid: string; factoryUid: string }>;
      next_cursor: string | null;
    };
    expect(page1.data.map((task) => task.uid)).toEqual(expected.slice(0, 2));
    expect(page1.data.every((task) => task.factoryUid === 'demo-payments')).toBe(true);
    expect(page1.next_cursor).not.toBeNull();

    const second = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/factory/demo-payments/tasks?limit=2&cursor=${page1.next_cursor}`,
      headers: { cookie },
    });
    expect(second.statusCode).toBe(200);
    const page2 = second.json() as { data: Array<{ uid: string }> };
    expect(page2.data.map((task) => task.uid)).toEqual(expected.slice(2, 4));
    const overlap = page1.data.filter((task) => page2.data.some((next) => next.uid === task.uid));
    expect(overlap).toEqual([]);
  });

  it('walks every page to the end without gaps or duplicates', async () => {
    const ctx = await setup();
    const cookie = await loginAs(ctx.app, 'lin@acme.dev');
    const expected = seededTaskUids(ctx, 'demo-payments');

    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const url: string = cursor
        ? `/api/v1/factory/demo-payments/tasks?limit=2&cursor=${cursor}`
        : '/api/v1/factory/demo-payments/tasks?limit=2';
      const response = await ctx.app.inject({ method: 'GET', url, headers: { cookie } });
      expect(response.statusCode).toBe(200);
      const page = response.json() as { data: Array<{ uid: string }>; next_cursor: string | null };
      seen.push(...page.data.map((task) => task.uid));
      cursor = page.next_cursor;
    } while (cursor);

    // Every task is reachable, in order, exactly once — not just the first
    // window a capped in-memory read would return.
    expect(seen).toEqual(expected);
    expect(new Set(seen).size).toBe(seen.length);
  });

  it('rejects a malformed cursor with invalid_request', async () => {
    const ctx = await setup();
    const cookie = await loginAs(ctx.app, 'lin@acme.dev');
    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/factory/demo-payments/tasks?cursor=not-a-cursor',
      headers: { cookie },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('invalid_request');
  });

  it('creates a task, dispatches its triage run, and audits the create', async () => {
    const ctx = await setup();
    const sam = await loginAs(ctx.app, 'sam@acme.dev');

    const { task, run } = await createTask(ctx, sam, {
      title: 'Add a retry budget',
      prompt: 'Cap retries per tenant.',
    });
    expect(task.uid).toMatch(UUID_V4);
    expect(task.stage).toBe('TRIAGE');
    expect(task.status).toBe('ACTIVE');
    // A task created through v1 must not sit at TRIAGE forever: the same
    // dispatcher `/api/app` uses starts the triage run.
    expect(run).not.toBeNull();
    expect(run?.stage).toBe('TRIAGE');
    expect(run?.status).toBe('QUEUED');

    const audit = ctx.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.subjectId, task.id))
      .all()
      .filter((row) => row.action === 'work_item.created');
    expect(audit).toHaveLength(1);
    expect(audit[0]?.subjectType).toBe('work_item');

    const detail = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/factory/demo-payments/tasks/${task.uid}`,
      headers: { cookie: sam },
    });
    expect(detail.statusCode).toBe(200);
    const body = detail.json() as {
      task: { uid: string };
      runs: Array<{ uid: string; stage: string }>;
    };
    expect(body.task.uid).toBe(task.uid);
    expect(body.runs.map((row) => row.uid)).toEqual([run?.uid]);
    expect(body.runs[0]?.stage).toBe('TRIAGE');
  });

  it('lets a caller retry a refused dispatch for an existing task', async () => {
    const ctx = await setup();
    const sam = await loginAs(ctx.app, 'sam@acme.dev');
    const vic = await loginAs(ctx.app, 'vic@acme.dev');
    const factoryId = factoryIdOf(ctx, 'demo-payments');
    // No triage or foreman agent: the create-time dispatch refuses and the
    // task is committed at TRIAGE with `run: null`.
    ctx.sqlite
      .prepare(
        "update agents set enabled = 0 where factory_id = ? and agent_type in ('TRIAGE','FOREMAN')",
      )
      .run(factoryId);

    const { task, run } = await createTask(ctx, sam, {
      title: 'Stranded at triage',
      prompt: 'Dispatch refused at create time.',
    });
    expect(run).toBeNull();
    expect(task.stage).toBe('TRIAGE');

    const stillRefused = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/factory/demo-payments/tasks/${task.uid}/dispatch`,
      headers: { cookie: sam },
    });
    expect(stillRefused.statusCode).toBe(409);
    expect(stillRefused.json().error.code).toBe('feature_not_available');

    const forbidden = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/factory/demo-payments/tasks/${task.uid}/dispatch`,
      headers: { cookie: vic },
    });
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.json().error.code).toBe('not_authorized');

    ctx.sqlite
      .prepare(
        "update agents set enabled = 1 where factory_id = ? and agent_type in ('TRIAGE','FOREMAN')",
      )
      .run(factoryId);
    const retried = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/factory/demo-payments/tasks/${task.uid}/dispatch`,
      headers: { cookie: sam },
    });
    expect(retried.statusCode).toBe(201);
    const body = retried.json() as {
      task: { uid: string; stage: string };
      run: { stage: string; status: string };
    };
    expect(body.task.uid).toBe(task.uid);
    expect(body.run.stage).toBe('TRIAGE');
    expect(body.run.status).toBe('QUEUED');
    expect(
      ctx.db.select().from(runs).where(eq(runs.workItemId, task.id)).all(),
    ).toHaveLength(1);
  });

  it('returns a seeded task together with its runs', async () => {
    const ctx = await setup();
    const cookie = await loginAs(ctx.app, 'vic@acme.dev');
    const taskUid = 'a1b2c3d4-0001-4000-8000-000000000001';

    const response = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/factory/demo-payments/tasks/${taskUid}`,
      headers: { cookie },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      task: { uid: string; id: string };
      runs: Array<{ workItemId: string; stage: string }>;
    };
    expect(body.task.uid).toBe(taskUid);
    expect(body.runs.length).toBeGreaterThan(0);
    expect(body.runs.every((run) => run.workItemId === body.task.id)).toBe(true);
    expect(body.runs.some((run) => run.stage === 'REVIEW')).toBe(true);
  });

  it('patches the title as an editor and returns the updated task', async () => {
    const ctx = await setup();
    const sam = await loginAs(ctx.app, 'sam@acme.dev');
    const lin = await loginAs(ctx.app, 'lin@acme.dev');
    const { task } = await createTask(ctx, sam, {
      title: 'Original title',
      prompt: 'Something to rename.',
    });

    const response = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/factory/demo-payments/tasks/${task.uid}`,
      headers: { cookie: lin },
      payload: { title: 'Renamed title' },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().task.title).toBe('Renamed title');

    const reread = ctx.db.select().from(workItems).where(eq(workItems.uid, task.uid)).get();
    expect(reread?.title).toBe('Renamed title');
  });

  it('refuses an empty patch with invalid_request', async () => {
    const ctx = await setup();
    const sam = await loginAs(ctx.app, 'sam@acme.dev');
    const lin = await loginAs(ctx.app, 'lin@acme.dev');
    const { task } = await createTask(ctx, sam, { title: 'T', prompt: 'P' });
    const response = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/factory/demo-payments/tasks/${task.uid}`,
      headers: { cookie: lin },
      payload: {},
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('invalid_request');
  });

  it('answers conflict for DELETE on an active task and 200 for a terminal one', async () => {
    const ctx = await setup();
    const sam = await loginAs(ctx.app, 'sam@acme.dev');
    const activeUid = 'a1b2c3d4-0004-4000-8000-000000000004';
    const terminalUid = 'a1b2c3d4-0003-4000-8000-000000000003';

    const active = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/factory/demo-payments/tasks/${activeUid}`,
      headers: { cookie: sam },
    });
    expect(active.statusCode).toBe(409);
    expect(active.json().error.code).toBe('conflict');

    const terminal = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/factory/demo-payments/tasks/${terminalUid}`,
      headers: { cookie: sam },
    });
    expect(terminal.statusCode).toBe(200);
    expect(terminal.json().task.uid).toBe(terminalUid);
    // No hard delete: the row is still there.
    expect(ctx.db.select().from(workItems).where(eq(workItems.uid, terminalUid)).get()).toBeTruthy();
  });

  it('cancels a task and finishes its queued run', async () => {
    const ctx = await setup();
    const sam = await loginAs(ctx.app, 'sam@acme.dev');
    const { task, run } = await createTask(ctx, sam, {
      title: 'Cancel me',
      prompt: 'This will be cancelled.',
    });
    expect(run?.status).toBe('QUEUED');

    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/factory/demo-payments/tasks/${task.uid}/cancel`,
      headers: { cookie: sam },
    });
    expect(response.statusCode).toBe(200);
    const cancelled = response.json() as { task: { stage: string; status: string } };
    expect(cancelled.task.stage).toBe('CANCELLED');
    expect(cancelled.task.status).toBe('CANCELLED');

    // The queued run is finished in the same call, not left for the worker to
    // claim and then discover the flag.
    const finished = ctx.db.select().from(runs).where(eq(runs.id, run!.id)).get();
    expect(finished?.status).toBe('CANCELLED');
    expect(finished?.cancelRequested).toBe(true);

    const again = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/factory/demo-payments/tasks/${task.uid}/cancel`,
      headers: { cookie: sam },
    });
    expect(again.statusCode).toBe(409);
    expect(again.json().error.code).toBe('conflict');
  });

  it('flags an in-flight run instead of finishing it, leaving the finish to the worker', async () => {
    const ctx = await setup();
    const sam = await loginAs(ctx.app, 'sam@acme.dev');
    const { task, run } = await createTask(ctx, sam, {
      title: 'Abort me',
      prompt: 'This run is in flight when the task is cancelled.',
    });
    if (!run) throw new Error('create did not dispatch a run');
    // A claimed run is INPROGRESS; the route must request the cancel and abort
    // the harness, not write a terminal status the worker still owns.
    ctx.db
      .update(runs)
      .set({ status: 'INPROGRESS', startedAt: new Date().toISOString() })
      .where(eq(runs.id, run.id))
      .run();

    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/factory/demo-payments/tasks/${task.uid}/cancel`,
      headers: { cookie: sam },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().task.status).toBe('CANCELLED');

    const inFlight = ctx.db.select().from(runs).where(eq(runs.id, run.id)).get();
    expect(inFlight?.cancelRequested).toBe(true);
    expect(inFlight?.status).toBe('INPROGRESS');
  });

  it('rejects an agent identity on cancel with not_authorized and mutates nothing', async () => {
    const ctx = await setup();
    const sam = await loginAs(ctx.app, 'sam@acme.dev');
    const lin = await loginAs(ctx.app, 'lin@acme.dev');
    const { task } = await createTask(ctx, sam, {
      title: 'Agent cannot cancel',
      prompt: 'Only a human may cancel.',
    });

    const keyResponse = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/api-keys',
      headers: { cookie: lin },
      payload: { name: 'cancel-bot', actorType: 'AGENT' },
    });
    expect(keyResponse.statusCode).toBe(201);
    const key = (keyResponse.json() as { key: string }).key;

    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/factory/demo-payments/tasks/${task.uid}/cancel`,
      headers: { authorization: `Bearer ${key}` },
    });
    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe('not_authorized');

    const row = ctx.db.select().from(workItems).where(eq(workItems.uid, task.uid)).get();
    expect(row?.status).toBe('ACTIVE');
    expect(row?.stage).toBe('TRIAGE');
  });

  it('resolves the owning task by run and by conversation', async () => {
    const ctx = await setup();
    const cookie = await loginAs(ctx.app, 'vic@acme.dev');
    const taskUid = 'a1b2c3d4-0001-4000-8000-000000000001';
    const task = ctx.db.select().from(workItems).where(eq(workItems.uid, taskUid)).get();
    if (!task) throw new Error('seeded task missing');

    const run = ctx.db.select().from(runs).where(eq(runs.workItemId, task.id)).get();
    const conversation = ctx.db
      .select()
      .from(conversations)
      .where(eq(conversations.workItemId, task.id))
      .get();
    if (!run || !conversation) throw new Error('seeded run or conversation missing');

    const byRun = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/factory/demo-payments/task-by-run?runId=${run.uid}`,
      headers: { cookie },
    });
    expect(byRun.statusCode).toBe(200);
    expect(byRun.json().task.uid).toBe(taskUid);

    // The internal id is accepted too, so a caller holding either one resolves.
    const byInternalRun = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/factory/demo-payments/task-by-run?runId=${run.id}`,
      headers: { cookie },
    });
    expect(byInternalRun.statusCode).toBe(200);
    expect(byInternalRun.json().task.uid).toBe(taskUid);

    const byConversation = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/factory/demo-payments/task-by-conversation?conversationId=${conversation.id}`,
      headers: { cookie },
    });
    expect(byConversation.statusCode).toBe(200);
    expect(byConversation.json().task.uid).toBe(taskUid);

    const unknownRun = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/factory/demo-payments/task-by-run?runId=does-not-exist',
      headers: { cookie },
    });
    expect(unknownRun.statusCode).toBe(404);
    expect(unknownRun.json().error.code).toBe('resource_not_found');

    const unknownConversation = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/factory/demo-payments/task-by-conversation?conversationId=does-not-exist',
      headers: { cookie },
    });
    expect(unknownConversation.statusCode).toBe(404);
    expect(unknownConversation.json().error.code).toBe('resource_not_found');

    const missingQuery = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/factory/demo-payments/task-by-run',
      headers: { cookie },
    });
    expect(missingQuery.statusCode).toBe(400);
    expect(missingQuery.json().error.code).toBe('invalid_request');
  });

  it('rejects a viewer on PATCH with not_authorized but allows reads', async () => {
    const ctx = await setup();
    const vic = await loginAs(ctx.app, 'vic@acme.dev');
    const taskUid = 'a1b2c3d4-0001-4000-8000-000000000001';

    const read = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/factory/demo-payments/tasks/${taskUid}`,
      headers: { cookie: vic },
    });
    expect(read.statusCode).toBe(200);

    const patch = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/factory/demo-payments/tasks/${taskUid}`,
      headers: { cookie: vic },
      payload: { title: 'Viewer cannot rename' },
    });
    expect(patch.statusCode).toBe(403);
    expect(patch.json().error.code).toBe('not_authorized');
  });

  it('rejects a FACTORY_USER on PATCH with not_authorized', async () => {
    const ctx = await setup();
    const sam = await loginAs(ctx.app, 'sam@acme.dev');
    const { task } = await createTask(ctx, sam, { title: 'T', prompt: 'P' });

    const patch = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/factory/demo-payments/tasks/${task.uid}`,
      headers: { cookie: sam },
      payload: { title: 'FACTORY_USER cannot rename' },
    });
    expect(patch.statusCode).toBe(403);
    expect(patch.json().error.code).toBe('not_authorized');
  });

  it('answers 404, not 403, for a task owned by another factory', async () => {
    const ctx = await setup();
    const admin = await loginAs(ctx.app, 'ada@acme.dev');
    const paymentsTask = 'a1b2c3d4-0001-4000-8000-000000000001';

    const read = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/factory/demo-web/tasks/${paymentsTask}`,
      headers: { cookie: admin },
    });
    expect(read.statusCode).toBe(404);
    expect(read.json().error.code).toBe('resource_not_found');

    const patch = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/factory/demo-web/tasks/${paymentsTask}`,
      headers: { cookie: admin },
      payload: { title: 'Cross-factory write' },
    });
    expect(patch.statusCode).toBe(404);
    expect(patch.json().error.code).toBe('resource_not_found');

    const run = ctx.db
      .select()
      .from(runs)
      .where(eq(runs.workItemId, ctx.db.select().from(workItems).where(eq(workItems.uid, paymentsTask)).get()!.id))
      .get();
    const byRun = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/factory/demo-web/task-by-run?runId=${run?.uid ?? 'missing'}`,
      headers: { cookie: admin },
    });
    expect(byRun.statusCode).toBe(404);
  });

  it('requires authentication', async () => {
    const ctx = await setup();
    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/factory/demo-payments/tasks',
    });
    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe('authentication_required');
  });
});
