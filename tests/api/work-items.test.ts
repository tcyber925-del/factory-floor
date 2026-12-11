import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  attentionItems,
  auditLog,
  conversations,
  outboxMessages,
  pullRequests,
  repositories,
  runs,
  workItems,
} from '../../src/db/schema';
import { openLocalPr } from '../../src/core/pull-requests';
import { closeApp, loginAs, loginAsRealHuman, makeApp } from './helpers';

async function seedSlackItem(
  ctx: Awaited<ReturnType<typeof makeApp>>,
  cookie: string,
): Promise<{ uid: string; id: string }> {
  const created = await ctx.app.inject({
    method: 'POST',
    url: '/api/app/factories/demo-payments/work-items',
    headers: { cookie },
    payload: { title: 'Reply here', prompt: 'Ship it.' },
  });
  const workItem = created.json().workItem as { uid: string; id: string };
  ctx.db
    .update(workItems)
    .set({
      sourceType: 'WEBHOOK',
      sourceRef: JSON.stringify({ provider: 'slack', thread: 'slack:C0123456789:1700000000.000100' }),
    })
    .where(eq(workItems.id, workItem.id))
    .run();
  return workItem;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('work item API', () => {
  it('creates a work item with a conversation message and audit row', async () => {
    const ctx = await makeApp();
    const cookie = await loginAs(ctx.app, 'sam@acme.dev');
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/factories/demo-payments/work-items',
      headers: { cookie },
      payload: { title: 'Add a refund note', prompt: 'Add a note field to refunds.', priority: 'HIGH', labels: ['backend'] },
    });
    expect(response.statusCode).toBe(201);
    const item = response.json().workItem;
    expect(item.uid).toMatch(/^[0-9a-f-]{36}$/);
    expect(item.stage).toBe('TRIAGE');
    expect(item.status).toBe('ACTIVE');
    expect(item.labels).toEqual(['backend']);
    expect(ctx.db.select().from(conversations).where(eq(conversations.workItemId, item.id)).all()).toHaveLength(1);
    expect(
      ctx.db
        .select()
        .from(auditLog)
        .where(eq(auditLog.subjectId, item.id))
        .all()
        .some((row) => row.action === 'work_item.created'),
    ).toBe(true);
    await closeApp(ctx);
  });

  it('records a simulated send for a reply to a provider-sourced item in demo mode', async () => {
    const ctx = await makeApp();
    const cookie = await loginAs(ctx.app, 'sam@acme.dev');
    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/factories/demo-payments/work-items',
      headers: { cookie },
      payload: { title: 'Reply here', prompt: 'Ship it.' },
    });
    const uid = created.json().workItem.uid as string;
    const id = created.json().workItem.id as string;
    ctx.db
      .update(workItems)
      .set({
        sourceType: 'WEBHOOK',
        sourceRef: JSON.stringify({ provider: 'slack', thread: 'slack:C0123456789:1700000000.000100' }),
      })
      .where(eq(workItems.id, id))
      .run();

    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/work-items/${uid}/messages`,
      headers: { cookie },
      payload: { content: 'On it.' },
    });

    expect(response.statusCode).toBe(201);
    expect(response.json().outbound.status).toBe('SIMULATED');
    const rows = ctx.db.select().from(outboxMessages).all();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.conversationId).toBe(response.json().message.id);
    await closeApp(ctx);
  });

  it('fails the send instead of pretending when live mode has no credential', async () => {
    const ctx = await makeApp({ liveMode: true });
    const cookie = await loginAs(ctx.app, 'sam@acme.dev');
    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/factories/demo-payments/work-items',
      headers: { cookie },
      payload: { title: 'Reply here', prompt: 'Ship it.' },
    });
    const uid = created.json().workItem.uid as string;
    const id = created.json().workItem.id as string;
    ctx.db
      .update(workItems)
      .set({
        sourceType: 'WEBHOOK',
        sourceRef: JSON.stringify({ provider: 'slack', thread: 'slack:C0123456789:1700000000.000100' }),
      })
      .where(eq(workItems.id, id))
      .run();

    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/work-items/${uid}/messages`,
      headers: { cookie },
      payload: { content: 'On it.' },
    });

    expect(response.statusCode).toBe(201);
    expect(response.json().outbound.status).toBe('FAILED');
    expect(ctx.db.select().from(outboxMessages).all()[0]!.error).toBe('credential not configured');
    await closeApp(ctx);
  });

  it('sends the reply and records SENT when live mode has a credential', async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        calls.push(String(input));
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }),
    );
    const ctx = await makeApp({
      liveMode: true,
      env: { SLACK_BOT_TOKEN: 'xoxb-test' },
    });
    const cookie = await loginAs(ctx.app, 'sam@acme.dev');
    const { uid } = await seedSlackItem(ctx, cookie);

    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/work-items/${uid}/messages`,
      headers: { cookie },
      payload: { content: 'On it.' },
    });

    expect(response.statusCode).toBe(201);
    expect(response.json().outbound.status).toBe('SENT');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('/chat.postMessage');
    expect(ctx.db.select().from(outboxMessages).all()[0]!.status).toBe('SENT');
    await closeApp(ctx);
  });

  it('keeps the reply when the provider rejects it', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ ok: false, error: 'channel_not_found' }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
      ),
    );
    const ctx = await makeApp({ liveMode: true, env: { SLACK_BOT_TOKEN: 'xoxb-test' } });
    const cookie = await loginAs(ctx.app, 'sam@acme.dev');
    const { uid } = await seedSlackItem(ctx, cookie);

    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/work-items/${uid}/messages`,
      headers: { cookie },
      payload: { content: 'On it.' },
    });

    // A rejected notification must not lose the reply itself.
    expect(response.statusCode).toBe(201);
    expect(response.json().outbound.status).toBe('FAILED');
    expect(response.json().outbound.error).toContain('channel_not_found');
    expect(ctx.db.select().from(outboxMessages).all()[0]!.error).toContain('channel_not_found');
    await closeApp(ctx);
  });

  it('makes no request when live mode is off even with a token set', async () => {
    const fetchStub = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchStub);
    const ctx = await makeApp({ env: { SLACK_BOT_TOKEN: 'xoxb-test' } });
    const cookie = await loginAs(ctx.app, 'sam@acme.dev');
    const { uid } = await seedSlackItem(ctx, cookie);

    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/work-items/${uid}/messages`,
      headers: { cookie },
      payload: { content: 'On it.' },
    });

    expect(response.json().outbound.status).toBe('SIMULATED');
    expect(fetchStub).not.toHaveBeenCalled();
    await closeApp(ctx);
  });

  it('fails a repo-only GitHub item instead of skipping it', async () => {
    const ctx = await makeApp({ liveMode: true, env: { GITHUB_TOKEN: 'ghp-test' } });
    const cookie = await loginAs(ctx.app, 'sam@acme.dev');
    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/factories/demo-payments/work-items',
      headers: { cookie },
      payload: { title: 'Repo item', prompt: 'Ship it.' },
    });
    const uid = created.json().workItem.uid as string;
    ctx.db
      .update(workItems)
      .set({
        sourceType: 'WEBHOOK',
        sourceRef: JSON.stringify({ provider: 'github', link: 'https://github.com/acme/payments' }),
      })
      .where(eq(workItems.id, created.json().workItem.id as string))
      .run();

    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/work-items/${uid}/messages`,
      headers: { cookie },
      payload: { content: 'On it.' },
    });

    expect(response.statusCode).toBe(201);
    expect(response.json().outbound.status).toBe('FAILED');
    // The reason has to reach the client, not just the database: the reply
    // toast is the only place an operator sees it.
    expect(response.json().outbound.error).toBe('target not configured');
    expect(ctx.db.select().from(outboxMessages).all()[0]!.error).toBe('target not configured');
    await closeApp(ctx);
  });

  it('writes no outbox row for a reply to a manual work item', async () => {
    const ctx = await makeApp();
    const cookie = await loginAs(ctx.app, 'sam@acme.dev');
    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/factories/demo-payments/work-items',
      headers: { cookie },
      payload: { title: 'Manual item', prompt: 'Ship it.' },
    });
    const uid = created.json().workItem.uid as string;

    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/work-items/${uid}/messages`,
      headers: { cookie },
      payload: { content: 'On it.' },
    });

    expect(response.statusCode).toBe(201);
    expect(response.json().outbound).toBeUndefined();
    expect(ctx.db.select().from(outboxMessages).all()).toHaveLength(0);
    await closeApp(ctx);
  });

  it('queues the intake run in a factory whose only router is a foreman', async () => {
    const ctx = await makeApp();
    const cookie = await loginAs(ctx.app, 'sam@acme.dev');
    // §8.3: intake creates a foreman run, and the docs factory has no
    // TRIAGE-typed agent, so creation must still succeed and queue that run.
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/factories/demo-docs/work-items',
      headers: { cookie },
      payload: { title: 'Explain rate limits', prompt: 'Document the rate limits.', priority: 'LOW', labels: ['docs'] },
    });
    expect(response.statusCode).toBe(201);
    expect(response.json().run).toMatchObject({ stage: 'TRIAGE', status: 'QUEUED' });
    await closeApp(ctx);
  });

  it('hides the create action from Viewers and the config action from Factory users', async () => {
    const ctx = await makeApp();
    const viewer = await loginAs(ctx.app, 'vic@acme.dev');
    const factoryUser = await loginAs(ctx.app, 'sam@acme.dev');

    const createDenied = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/factories/demo-payments/work-items',
      headers: { cookie: viewer },
      payload: { title: 'x', prompt: 'y' },
    });
    expect(createDenied.statusCode).toBe(403);

    // The seed does not create work items yet (Task 7 adds them), so create one
    // as an admin before asserting the Factory user cannot patch it.
    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/factories/demo-payments/work-items',
      headers: { cookie: await loginAs(ctx.app, 'ada@acme.dev') },
      payload: { title: 'existing', prompt: 'existing' },
    });
    const patchDenied = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/app/work-items/${created.json().workItem.uid}`,
      headers: { cookie: factoryUser },
      payload: { priority: 'LOW' },
    });
    expect(patchDenied.statusCode).toBe(403);
    await closeApp(ctx);
  });

  it('lists only visible work items and returns groups', async () => {
    const ctx = await makeApp();
    const ada = await loginAs(ctx.app, 'ada@acme.dev');
    const create = (factory: string, cookie: string, title: string) =>
      ctx.app.inject({
        method: 'POST', url: `/api/app/factories/${factory}/work-items`, headers: { cookie }, payload: { title, prompt: title },
      });
    await create('demo-payments', ada, 'Payments item');
    await create('demo-docs', ada, 'Docs item');

    const list = await ctx.app.inject({
      method: 'GET', url: '/api/app/work-items?factory=demo-payments', headers: { cookie: ada },
    });
    expect(list.statusCode).toBe(200);
    expect(list.json().workItems.some((item: { title: string }) => item.title === 'Payments item')).toBe(true);
    expect(
      list.json().workItems.every((item: { factoryUid: string }) => item.factoryUid === 'demo-payments'),
    ).toBe(true);
    expect(list.json().counts).toHaveProperty('active');
    await closeApp(ctx);
  });

  it('returns work item detail to a Viewer and messages in order', async () => {
    const ctx = await makeApp();
    const sam = await loginAs(ctx.app, 'sam@acme.dev');
    const vic = await loginAs(ctx.app, 'vic@acme.dev');
    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/factories/demo-payments/work-items',
      headers: { cookie: sam },
      payload: { title: 'Message test', prompt: 'First message' },
    });
    const uid = created.json().workItem.uid;
    const detail = await ctx.app.inject({ method: 'GET', url: `/api/app/work-items/${uid}`, headers: { cookie: vic } });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().role).toBe('VIEWER');

    const message = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/work-items/${uid}/messages`,
      headers: { cookie: sam },
      payload: { content: 'Second message' },
    });
    expect(message.statusCode).toBe(201);

    const messages = await ctx.app.inject({
      method: 'GET', url: `/api/app/work-items/${uid}/messages`, headers: { cookie: vic },
    });
    expect(messages.json().messages.map((row: { content: string }) => row.content)).toEqual([
      'First message', 'Second message',
    ]);
    await closeApp(ctx);
  });

  it('cancels the item and its active runs together', async () => {
    const ctx = await makeApp();
    const sam = await loginAsRealHuman(ctx);
    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/factories/demo-payments/work-items',
      headers: { cookie: sam },
      payload: { title: 'Stop me', prompt: 'Stop me' },
    });
    const item = created.json().workItem;
    // Creating the item already dispatched its triage run; that is the run the
    // cancel must stop.
    const queued = ctx.db.select().from(runs).where(eq(runs.workItemId, item.id)).get();
    expect(queued?.status).toBe('QUEUED');
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/work-items/${item.uid}/cancel`,
      headers: { cookie: sam },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().workItem.status).toBe('CANCELLED');
    const runRow = ctx.db.select().from(runs).where(eq(runs.id, queued!.id)).get()!;
    expect(runRow.status).toBe('CANCELLED');
    expect(runRow.cancelRequested).toBe(true);
    // The human already knows: they cancelled it. A FAILED/BLOCKED attention
    // row pointing at a CANCELLED item would be noise they cannot act on.
    const attention = ctx.db.select().from(attentionItems).all();
    expect(attention.filter((row) => row.workItemId === item.id)).toHaveLength(0);
    await closeApp(ctx);
  });

  it('returns 404 for a work item in an invisible factory', async () => {
    const ctx = await makeApp();
    const sam = await loginAs(ctx.app, 'sam@acme.dev');
    const created = await ctx.app.inject({
      method: 'POST', url: '/api/app/factories/demo-payments/work-items', headers: { cookie: sam },
      payload: { title: 'Secret', prompt: 'Secret' },
    });
    // Remove Sam's memberships: he must no longer see the item.
    ctx.sqlite.prepare("delete from factory_members where user_id = 'usr_sam'").run();
    ctx.sqlite.prepare("delete from team_memberships where user_id = 'usr_sam'").run();
    const response = await ctx.app.inject({
      method: 'GET', url: `/api/app/work-items/${created.json().workItem.uid}`, headers: { cookie: sam },
    });
    expect(response.statusCode).toBe(404);
    await closeApp(ctx);
  });
});

describe('pull request check refresh API', () => {
  function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  }

  async function seedPullRequest(
    ctx: Awaited<ReturnType<typeof makeApp>>,
    cookie: string,
  ): Promise<{
    item: { uid: string; id: string };
    pr: { id: string; uid: string };
    checks: unknown[];
  }> {
    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/factories/demo-payments/work-items',
      headers: { cookie },
      payload: { title: 'Refresh checks', prompt: 'Ship it.' },
    });
    const item = created.json().workItem as { uid: string; id: string };
    const workItem = ctx.db.select().from(workItems).where(eq(workItems.id, item.id)).get()!;
    const repository = ctx.db
      .select()
      .from(repositories)
      .where(eq(repositories.factoryId, workItem.factoryId))
      .all()[0]!;
    const pr = openLocalPr(ctx.db, ctx.events, {
      factoryId: workItem.factoryId,
      workItemId: workItem.id,
      runId: null,
      repositoryId: repository.id,
      title: 'Add refunds',
      branch: 'factory/refunds',
      baseBranch: 'main',
      url: `https://github.com/${repository.owner}/${repository.name}/pull/42`,
      number: 42,
      draft: false,
    });
    const checks = [
      { name: 'forge', status: 'success', summary: 'opened #42' },
      { name: 'github:stale', status: 'completed', conclusion: 'failure' },
      { name: 'local-lint', status: 'success' },
    ];
    ctx.db
      .update(pullRequests)
      .set({ checks: JSON.stringify(checks) })
      .where(eq(pullRequests.id, pr.id))
      .run();
    return { item, pr, checks };
  }

  it('requires an authenticated session', async () => {
    const ctx = await makeApp();
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/work-items/any/pull-requests/any/checks',
    });
    expect(response.statusCode).toBe(401);
    await closeApp(ctx);
  });

  it('requires FACTORY_USER access', async () => {
    const ctx = await makeApp();
    const sam = await loginAs(ctx.app, 'sam@acme.dev');
    const vic = await loginAs(ctx.app, 'vic@acme.dev');
    const { item, pr } = await seedPullRequest(ctx, sam);
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/work-items/${item.uid}/pull-requests/${pr.uid}/checks`,
      headers: { cookie: vic },
    });
    expect(response.statusCode).toBe(403);
    await closeApp(ctx);
  });

  it('returns 404 when the pull request belongs to another work item', async () => {
    const ctx = await makeApp();
    const sam = await loginAs(ctx.app, 'sam@acme.dev');
    const { pr } = await seedPullRequest(ctx, sam);
    const other = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/factories/demo-payments/work-items',
      headers: { cookie: sam },
      payload: { title: 'Other item', prompt: 'Ship it.' },
    });
    const otherUid = other.json().workItem.uid as string;
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/work-items/${otherUid}/pull-requests/${pr.uid}/checks`,
      headers: { cookie: sam },
    });
    expect(response.statusCode).toBe(404);
    await closeApp(ctx);
  });

  it('returns 409 without a network call when forge is disabled', async () => {
    const fetchStub = vi.fn();
    vi.stubGlobal('fetch', fetchStub);
    const ctx = await makeApp();
    const sam = await loginAs(ctx.app, 'sam@acme.dev');
    const { item, pr, checks } = await seedPullRequest(ctx, sam);
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/work-items/${item.uid}/pull-requests/${pr.uid}/checks`,
      headers: { cookie: sam },
    });
    expect(response.statusCode).toBe(409);
    expect(fetchStub).not.toHaveBeenCalled();
    const row = ctx.db.select().from(pullRequests).where(eq(pullRequests.id, pr.id)).get()!;
    expect(JSON.parse(row.checks)).toEqual(checks);
    await closeApp(ctx);
  });

  it('returns 409 in live mode without a GitHub token', async () => {
    const fetchStub = vi.fn();
    vi.stubGlobal('fetch', fetchStub);
    const ctx = await makeApp({ liveMode: true });
    const sam = await loginAs(ctx.app, 'sam@acme.dev');
    const { item, pr } = await seedPullRequest(ctx, sam);
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/work-items/${item.uid}/pull-requests/${pr.uid}/checks`,
      headers: { cookie: sam },
    });
    expect(response.statusCode).toBe(409);
    expect(fetchStub).not.toHaveBeenCalled();
    await closeApp(ctx);
  });

  it('refreshes GitHub checks and writes an audit row', async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        calls.push(url);
        if (url.endsWith('/pulls/42')) {
          return jsonResponse({ head: { sha: 'abc123' } });
        }
        return jsonResponse({
          check_runs: [
            {
              name: 'build',
              status: 'completed',
              conclusion: 'success',
              details_url: 'https://ci.example/build',
            },
          ],
        });
      }),
    );
    const ctx = await makeApp({ liveMode: true, env: { GITHUB_TOKEN: 'ghp-test' } });
    const sam = await loginAs(ctx.app, 'sam@acme.dev');
    const { item, pr } = await seedPullRequest(ctx, sam);

    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/work-items/${item.uid}/pull-requests/${pr.uid}/checks`,
      headers: { cookie: sam },
    });

    expect(response.statusCode).toBe(200);
    const updated = response.json().pullRequest as { checks: unknown[] };
    expect(updated.checks).toEqual([
      { name: 'forge', status: 'success', summary: 'opened #42' },
      { name: 'local-lint', status: 'success' },
      {
        name: 'github:build',
        status: 'completed',
        conclusion: 'success',
        detailsUrl: 'https://ci.example/build',
      },
    ]);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toContain('/pulls/42');
    expect(calls[1]).toContain('/commits/abc123/check-runs?per_page=100');

    const audit = ctx.db
      .select()
      .from(auditLog)
      .all()
      .filter((row) => row.action === 'pull_request.checks_refreshed');
    expect(audit).toHaveLength(1);
    expect(audit[0]!.subjectId).toBe(pr.id);
    expect(JSON.parse(audit[0]!.detail!)).toMatchObject({ number: 42, checks: 1 });
    await closeApp(ctx);
  });
});
