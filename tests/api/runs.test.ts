import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { runs, workItems } from '../../src/db/schema';
import { createWorkItem } from '../../src/core/work-items';
import { enqueueRun, finishRun } from '../../src/core/runs';
import { recordRunEvent } from '../../src/core/run-events';
import { buildWorkerDeps } from '../../src/core/orchestrator/worker';
import { createSpecReview } from '../../src/core/orchestrator/gates';
import { runOnce } from '../../src/core/orchestrator';
import { closeApp, loginAs, makeApp, testConfig, type TestContext } from './helpers';

const PAYMENTS = 'fac_demo_payments';
const DOCS = 'fac_demo_docs';

let ctx: TestContext;

beforeEach(async () => {
  ctx = await makeApp();
});

afterEach(async () => {
  await closeApp(ctx);
});

function agentId(factoryId: string, agentType: string): string {
  const row = ctx.sqlite
    .prepare('select id from agents where factory_id=? and agent_type=? limit 1')
    .get(factoryId, agentType) as { id: string } | undefined;
  if (!row) throw new Error(`no ${agentType} agent seeded for ${factoryId}`);
  return row.id;
}


/** Creates a work item plus one queued run with two recorded events. */
function seedRun(factoryId = PAYMENTS): { workItemUid: string; runUid: string } {
  const item = createWorkItem(ctx.db, {
    factoryId,
    requesterUserId: 'usr_sam',
    title: 'Health endpoint',
    prompt: 'Add a health endpoint',
  });
  const run = enqueueRun(ctx.db, ctx.events, {
    factoryId,
    workItemId: item.id,
    agentId: factoryId === PAYMENTS ? agentId(factoryId, 'IMPLEMENT') : agentId(factoryId, 'REVIEW'),
    stage: factoryId === PAYMENTS ? 'IMPLEMENT' : 'REVIEW',
    title: 'Implement',
    prompt: item.prompt,
  });
  recordRunEvent(ctx.db, run.id, { type: 'note', title: 'Started' });
  recordRunEvent(ctx.db, run.id, { type: 'note', title: 'Working' });
  return { workItemUid: item.uid, runUid: run.uid };
}

/** The same fixture, failed through `finishRun` so the item is FAILED in place. */
function seedFailedRun(): { workItemUid: string; runUid: string; runId: string } {
  const { workItemUid, runUid } = seedRun();
  // A run only moves the item whose stage it owns, so align the fixture.
  ctx.sqlite.prepare("update work_items set stage='IMPLEMENT' where uid=?").run(workItemUid);
  const item = ctx.db.select().from(workItems).where(eq(workItems.uid, workItemUid)).get()!;
  // A retry of IMPLEMENT passes the same §8.4 gate as a fresh dispatch.
  createSpecReview(ctx.db, { workItemId: item.id, status: 'APPROVED', requestedBy: 'usr_sam' });
  const row = ctx.db.select().from(runs).where(eq(runs.uid, runUid)).get()!;
  finishRun(ctx.db, ctx.events, row.id, { status: 'FAILED', error: 'workspace setup failed' });
  return { workItemUid, runUid, runId: row.id };
}

describe('run routes', () => {
  it('returns a run with its events to a factory user', async () => {
    const { runUid } = seedRun();
    const cookie = await loginAs(ctx.app, 'sam@acme.dev');
    const response = await ctx.app.inject({
      method: 'GET',
      url: `/api/app/runs/${runUid}`,
      headers: { cookie },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as { run: { uid: string }; events: { title: string }[] };
    expect(body.run.uid).toBe(runUid);
    expect(body.events.length).toBeGreaterThan(0);
  });

  it('exposes the work item uid so the run page can link back to it', async () => {
    const { runUid, workItemUid } = seedRun();
    const cookie = await loginAs(ctx.app, 'sam@acme.dev');
    const response = await ctx.app.inject({
      method: 'GET',
      url: `/api/app/runs/${runUid}`,
      headers: { cookie },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as { workItemUid: string | null; run: { workItemId: string } };
    expect(body.workItemUid).toBe(workItemUid);
    // The internal id is not routable; only the uid resolves.
    expect(body.run.workItemId).not.toBe(workItemUid);
  });

  it('returns only events after the given sequence number', async () => {
    const { runUid } = seedRun();
    const cookie = await loginAs(ctx.app, 'sam@acme.dev');
    const all = await ctx.app.inject({
      method: 'GET',
      url: `/api/app/runs/${runUid}/events`,
      headers: { cookie },
    });
    expect(all.statusCode).toBe(200);
    const events = (all.json() as { events: { seq: number }[] }).events;
    expect(events.length).toBeGreaterThanOrEqual(2);
    const after = await ctx.app.inject({
      method: 'GET',
      url: `/api/app/runs/${runUid}/events?after=${events[0]!.seq}`,
      headers: { cookie },
    });
    expect(after.statusCode).toBe(200);
    const remaining = (after.json() as { events: { seq: number }[] }).events;
    expect(remaining).toHaveLength(events.length - 1);
    expect(remaining[0]!.seq).toBeGreaterThan(events[0]!.seq);
  });

  it('lets a factory user cancel their own factory run', async () => {
    const { runUid } = seedRun();
    const cookie = await loginAs(ctx.app, 'sam@acme.dev');
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/runs/${runUid}/cancel`,
      headers: { cookie },
    });
    expect(response.statusCode).toBe(200);
    const row = ctx.db.select().from(runs).where(eq(runs.uid, runUid)).get();
    expect(row?.cancelRequested).toBe(true);
  });

  it('forbids a viewer from cancelling a run', async () => {
    const { runUid } = seedRun();
    const cookie = await loginAs(ctx.app, 'vic@acme.dev');
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/runs/${runUid}/cancel`,
      headers: { cookie },
    });
    expect(response.statusCode).toBe(403);
    const row = ctx.db.select().from(runs).where(eq(runs.uid, runUid)).get();
    expect(row?.cancelRequested).toBe(false);
  });

  it('returns 404 for a run in a factory the caller cannot see', async () => {
    const { runUid } = seedRun(DOCS);
    // Visibility is factory membership OR team membership, so Sam has to lose
    // both to make the docs factory invisible.
    ctx.sqlite
      .prepare('delete from factory_members where factory_id=? and user_id=?')
      .run(DOCS, 'usr_sam');
    ctx.sqlite
      .prepare(
        'delete from team_memberships where user_id=? and team_id=(select team_id from factories where id=?)',
      )
      .run('usr_sam', DOCS);
    const cookie = await loginAs(ctx.app, 'sam@acme.dev');
    const response = await ctx.app.inject({
      method: 'GET',
      url: `/api/app/runs/${runUid}`,
      headers: { cookie },
    });
    expect(response.statusCode).toBe(404);
  });

  it('cancels a queued run immediately and reports it CANCELLED', async () => {
    const { runUid } = seedRun();
    const cookie = await loginAs(ctx.app, 'sam@acme.dev');
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/runs/${runUid}/cancel`,
      headers: { cookie },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().run.status).toBe('CANCELLED');
  });

  it('refuses to cancel a run that already finished', async () => {
    const { runUid } = seedRun();
    const row = ctx.db.select().from(runs).where(eq(runs.uid, runUid)).get()!;
    finishRun(ctx.db, ctx.events, row.id, { status: 'SUCCEEDED' });
    const cookie = await loginAs(ctx.app, 'sam@acme.dev');
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/runs/${runUid}/cancel`,
      headers: { cookie },
    });
    expect(response.statusCode).toBe(409);
  });

  it('parks the work item for a human when an executing run is cancelled', async () => {
    // §9.4: CANCELLED is reserved for a human cancelling the work item itself.
    // Cancelling the run hands the item back as WAITING_ON_HUMAN/QUESTION with a
    // QUESTION attention so a human can steer it, and records who asked.
    const { workItemUid, runUid } = seedRun();
    // A run only moves the item whose stage it owns, so match the fixture's
    // stage to the run's, as the dispatcher would.
    ctx.sqlite.prepare("update work_items set stage='IMPLEMENT' where uid=?").run(workItemUid);
    const cookie = await loginAs(ctx.app, 'sam@acme.dev');
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/runs/${runUid}/cancel`,
      headers: { cookie },
    });
    expect(response.statusCode).toBe(200);
    const item = await ctx.app.inject({
      method: 'GET',
      url: `/api/app/work-items/${workItemUid}`,
      headers: { cookie },
    });
    const { workItem } = item.json();
    expect(workItem.status).toBe('WAITING_ON_HUMAN');
    expect(workItem.checkpoint).toBe('QUESTION');
    const attention = ctx.sqlite
      .prepare('select kind from attention_items where work_item_id=?')
      .all(workItem.id) as { kind: string }[];
    expect(attention.map((row) => row.kind)).toEqual(['QUESTION']);
    const audit = ctx.sqlite
      .prepare("select actor_user_id from audit_log where action='run.finished' and subject_id=?")
      .get(ctx.db.select().from(runs).where(eq(runs.uid, runUid)).get()!.id) as
      | { actor_user_id: string | null }
      | undefined;
    expect(audit?.actor_user_id).toBe('usr_sam');
  });

  it('interrupts a run through the lifecycle so it records an event', async () => {
    const { runUid } = seedRun();
    const cookie = await loginAs(ctx.app, 'sam@acme.dev');
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/runs/${runUid}/interrupt`,
      headers: { cookie },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().run.status).toBe('INTERRUPTED');
    const events = await ctx.app.inject({
      method: 'GET',
      url: `/api/app/runs/${runUid}/events`,
      headers: { cookie },
    });
    expect(events.json().events.map((e: { type: string }) => e.type)).toContain('run.finished');
  });

  it('refuses to interrupt a run that already finished', async () => {
    const { runUid } = seedRun();
    const row = ctx.db.select().from(runs).where(eq(runs.uid, runUid)).get()!;
    finishRun(ctx.db, ctx.events, row.id, { status: 'FAILED' });
    const cookie = await loginAs(ctx.app, 'sam@acme.dev');
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/runs/${runUid}/interrupt`,
      headers: { cookie },
    });
    expect(response.statusCode).toBe(409);
    expect(ctx.db.select().from(runs).where(eq(runs.uid, runUid)).get()?.status).toBe('FAILED');
  });

  it('refuses a follow-up on a work item that has moved on', async () => {
    const { workItemUid, runUid } = seedRun();
    ctx.sqlite.prepare("update work_items set stage='REVIEW' where uid=?").run(workItemUid);
    const cookie = await loginAs(ctx.app, 'sam@acme.dev');
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/runs/${runUid}/followups`,
      headers: { cookie },
      payload: { prompt: 'try again' },
    });
    expect(response.statusCode).toBe(409);
  });

  it('retries a failed run without renaming the work item', async () => {
    const { workItemUid, runUid, runId } = seedFailedRun();
    const cookie = await loginAs(ctx.app, 'sam@acme.dev');
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/runs/${runUid}/retry`,
      headers: { cookie },
    });
    expect(response.statusCode).toBe(201);
    const body = response.json() as {
      run: {
        uid: string;
        title: string;
        prompt: string;
        source: string;
        status: string;
        parentRunId: string | null;
        metadata: Record<string, unknown>;
      };
    };
    expect(body.run.source).toBe('RETRY');
    expect(body.run.status).toBe('QUEUED');
    // A retry copies the failed run instead of stacking a follow-up title.
    expect(body.run.title).toBe('Implement');
    expect(body.run.prompt).toBe('Add a health endpoint');
    expect(body.run.parentRunId).toBe(runId);
    expect(body.run.metadata.retryOf).toBe(runUid);

    const item = await ctx.app.inject({
      method: 'GET',
      url: `/api/app/work-items/${workItemUid}`,
      headers: { cookie },
    });
    const workItem = (item.json() as { workItem: { title: string; stage: string } }).workItem;
    expect(workItem.title).toBe('Health endpoint');
    expect(workItem.stage).toBe('IMPLEMENT');
  });

  it('records a retry in both event logs and audits the retry run', async () => {
    const { runUid } = seedFailedRun();
    const cookie = await loginAs(ctx.app, 'sam@acme.dev');
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/runs/${runUid}/retry`,
      headers: { cookie },
    });
    expect(response.statusCode).toBe(201);
    const retry = (response.json() as { run: { uid: string; id: string } }).run;

    const original = await ctx.app.inject({
      method: 'GET',
      url: `/api/app/runs/${runUid}/events`,
      headers: { cookie },
    });
    expect(original.json().events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'retry', payload: { runUid: retry.uid } }),
      ]),
    );
    const retried = await ctx.app.inject({
      method: 'GET',
      url: `/api/app/runs/${retry.uid}/events`,
      headers: { cookie },
    });
    expect(retried.json().events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'retry', payload: { parentRunUid: runUid } }),
      ]),
    );
    const audit = ctx.sqlite
      .prepare("select actor_user_id, detail from audit_log where action='run.created' and subject_id=?")
      .get(retry.id) as { actor_user_id: string; detail: string } | undefined;
    expect(audit?.actor_user_id).toBe('usr_sam');
    expect(JSON.parse(audit?.detail ?? '{}')).toMatchObject({
      stage: 'IMPLEMENT',
      source: 'RETRY',
    });
  });

  it('refuses to retry a run that has not failed, with a clear message', async () => {
    const { runUid } = seedRun();
    const cookie = await loginAs(ctx.app, 'sam@acme.dev');
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/runs/${runUid}/retry`,
      headers: { cookie },
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({
      error: {
        code: 'conflict',
        message: expect.stringContaining('only a FAILED run can be retried'),
      },
    });
  });

  it('refuses a retry once the work item has moved on', async () => {
    const { workItemUid, runUid } = seedFailedRun();
    ctx.sqlite.prepare("update work_items set stage='REVIEW' where uid=?").run(workItemUid);
    const cookie = await loginAs(ctx.app, 'sam@acme.dev');
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/runs/${runUid}/retry`,
      headers: { cookie },
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({
      error: {
        code: 'conflict',
        message: expect.stringContaining('moved to REVIEW'),
      },
    });
  });

  it('forbids a viewer from retrying a run', async () => {
    const { runUid } = seedFailedRun();
    const cookie = await loginAs(ctx.app, 'vic@acme.dev');
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/runs/${runUid}/retry`,
      headers: { cookie },
    });
    expect(response.statusCode).toBe(403);
  });

  it('fails a run whose live harness is unavailable with an error event, not a thrown exception', async () => {
    const item = createWorkItem(ctx.db, {
      factoryId: PAYMENTS,
      requesterUserId: 'usr_sam',
      title: 'Live run',
      prompt: 'Do the live work',
    });
    ctx.sqlite.prepare("update work_items set stage='IMPLEMENT' where id=?").run(item.id);
    const run = enqueueRun(ctx.db, ctx.events, {
      factoryId: PAYMENTS,
      workItemId: item.id,
      agentId: agentId(PAYMENTS, 'IMPLEMENT'),
      stage: 'IMPLEMENT',
      title: 'Implement',
      prompt: item.prompt,
      harness: 'openai',
    });
    const deps = buildWorkerDeps({
      db: ctx.db,
      events: ctx.events,
      // Live mode on but no OPENAI_API_KEY: the real harness's probe reports
      // unavailable instead of the 501 stub.
      config: testConfig(ctx.dataDir, { liveMode: true }),
    });
    // Resolving (not rejecting) is the point: an escaping exception would leave
    // the run INPROGRESS and hold the worker's single execution slot.
    const finished = await runOnce(deps);
    expect(finished?.status).toBe('FAILED');

    const cookie = await loginAs(ctx.app, 'sam@acme.dev');
    const response = await ctx.app.inject({
      method: 'GET',
      url: `/api/app/runs/${run.uid}`,
      headers: { cookie },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      run: { status: string };
      events: { type: string; title: string; detail: string }[];
    };
    expect(body.run.status).toBe('FAILED');
    expect(body.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'error',
          title: 'Harness unavailable',
          detail: expect.stringContaining('OPENAI_API_KEY'),
        }),
      ]),
    );
  });

  it('returns 404 for an unknown run', async () => {
    const cookie = await loginAs(ctx.app, 'sam@acme.dev');
    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/app/runs/run_missing',
      headers: { cookie },
    });
    expect(response.statusCode).toBe(404);
  });
});
