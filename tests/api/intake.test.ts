import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { closeApp, makeApp, type TestContext } from './helpers';
import { conversations, runs, workItems } from '../../src/db/schema';
import { hashToken } from '../../src/core/crypto';
import { createSecret } from '../../src/core/secrets';

const SECRET = 'gh_webhook_secret';
type Provider = 'github' | 'slack' | 'linear' | 'jira' | 'gitlab' | 'azure_devops' | 'teams';
const SECRET_NAME = 'GITHUB_WEBHOOK';

function seedProviderAutomation(
  ctx: TestContext,
  input: { provider: string; event: string; filters?: unknown },
): void {
  const factory = ctx.sqlite
    .prepare("select id from factories where uid = 'demo-payments'")
    .get() as { id: string };
  ctx.sqlite
    .prepare(
      `insert into automations (id,uid,factory_id,name,provider,event,filters,prompt,enabled,source,created_at,updated_at)
       values (?,?,?,?,?,?,?,?,1,'UI',?,?)`,
    )
    .run(
      `auto_${input.provider}_${input.event}`,
      `autouid_${input.provider}_${input.event}`,
      factory.id,
      `${input.provider}-${input.event}`,
      input.provider,
      input.event,
      JSON.stringify(input.filters ?? {}),
      'Handle it',
      '2026-01-01T00:00:00.000Z',
      '2026-01-01T00:00:00.000Z',
    );
}

function seedProviderEndpoint(ctx: TestContext, provider: string): { uid: string } {
  // The provider route resolves the endpoint's factory, so the endpoint and the
  // automations must be seeded on the same one.
  const factory = ctx.sqlite
    .prepare("select id, team_id from factories where uid = 'demo-payments'")
    .get() as { id: string; team_id: string };
  createSecret(ctx.db, {
    teamId: factory.team_id,
    factoryId: factory.id,
    name: SECRET_NAME,
    value: SECRET,
    actorUserId: null,
    key: Buffer.alloc(32, 7),
  });
  ctx.sqlite
    .prepare(
      `insert into webhook_endpoints
        (id,uid,factory_id,name,token_hash,auth_mode,signature_scheme,secret_name,enabled,created_at,updated_at)
       values (?,?,?,?,?,'signature',?,?,1,?,?)`,
    )
    .run(
      `wh_${provider}`,
      `whuid_${provider}`,
      factory.id,
      provider,
      hashToken('unused'),
      provider,
      SECRET_NAME,
      '2026-01-01T00:00:00.000Z',
      '2026-01-01T00:00:00.000Z',
    );
  return { uid: `whuid_${provider}` };
}

/**
 * Signs a body the way the provider at `path` does. Signing everything GitHub's
 * way would let a route pass while verifying the wrong scheme, which is how the
 * provider routes went untested.
 */
function sign(
  body: unknown,
  provider: Provider = 'github',
): { payload: string; signature: string; timestamp?: string } {
  const payload = JSON.stringify(body);
  switch (provider) {
    case 'github':
    case 'jira':
      // Both send `sha256=<hex>`; GitHub in `x-hub-signature-256`, Jira in
      // `x-hub-signature`.
      return {
        payload,
        signature: `sha256=${createHmac('sha256', SECRET).update(payload, 'utf8').digest('hex')}`,
      };
    case 'linear':
      // Linear sends the bare hex digest.
      return {
        payload,
        signature: createHmac('sha256', SECRET).update(payload, 'utf8').digest('hex'),
      };
    case 'slack': {
      const timestamp = String(Math.floor(Date.now() / 1000));
      const signature = createHmac('sha256', SECRET)
        .update(`v0:${timestamp}:${payload}`, 'utf8')
        .digest('hex');
      return { payload, signature: `v0=${signature}`, timestamp };
    }
    case 'gitlab':
      return { payload, signature: SECRET };
    case 'teams':
      return {
        payload,
        signature: createHmac('sha256', Buffer.from(SECRET, 'base64')).update(payload, 'utf8').digest('base64'),
      };
    case 'azure_devops':
      return { payload, signature: Buffer.from(SECRET, 'utf8').toString('base64') };
  }
}

/**
 * Seeds a provider endpoint whose stored scheme disagrees with its route. The
 * provider paths are fixed, so the route must win; this is how the mismatch is
 * exercised.
 */
function seedProviderEndpointWithScheme(
  ctx: TestContext,
  provider: string,
  scheme: string,
): void {
  const factory = ctx.sqlite
    .prepare("select id, team_id from factories where uid = 'demo-payments'")
    .get() as { id: string; team_id: string };
  createSecret(ctx.db, {
    teamId: factory.team_id,
    factoryId: factory.id,
    name: SECRET_NAME,
    value: SECRET,
    actorUserId: null,
    key: Buffer.alloc(32, 7),
  });
  ctx.sqlite
    .prepare(
      `insert into webhook_endpoints
        (id,uid,factory_id,name,token_hash,auth_mode,signature_scheme,secret_name,enabled,created_at,updated_at)
       values (?,?,?,?,?,'signature',?,?,1,?,?)`,
    )
    .run(
      `wh_${provider}`,
      `whuid_${provider}`,
      factory.id,
      provider,
      hashToken('unused'),
      scheme,
      SECRET_NAME,
      '2026-01-01T00:00:00.000Z',
      '2026-01-01T00:00:00.000Z',
    );
}

/** Posts a Slack event signed the way Slack does, with a fresh timestamp. */
async function postSlack(ctx: TestContext, body: unknown) {
  const payload = JSON.stringify(body);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = createHmac('sha256', SECRET)
    .update(`v0:${timestamp}:${payload}`, 'utf8')
    .digest('hex');
  return ctx.app.inject({
    method: 'POST',
    url: '/webhooks/slack',
    headers: {
      'content-type': 'application/json',
      'x-slack-request-timestamp': timestamp,
      'x-slack-signature': `v0=${signature}`,
    },
    payload,
  });
}

/** Work items this test created, ignoring the demo seed. */
function intakeWorkItems(ctx: TestContext) {
  return ctx.db
    .select()
    .from(workItems)
    .where(eq(workItems.sourceType, 'WEBHOOK'))
    .all();
}

const issuePayload = (number: number, action: string) => ({
  action,
  issue: {
    number,
    title: `Issue ${number}`,
    body: 'Body text',
    user: { login: 'ada', type: 'User' },
    labels: [{ name: 'factory' }],
    assignees: [],
  },
  repository: { full_name: 'acme/payments' },
});

const commentPayload = (number: number, body: string) => ({
  action: 'created',
  issue: {
    number,
    title: `Issue ${number}`,
    body: 'Body text',
    user: { login: 'ada', type: 'User' },
    labels: [{ name: 'factory' }],
    assignees: [],
  },
  comment: { body, user: { login: 'grace', type: 'User' } },
  repository: { full_name: 'acme/payments' },
});

describe('POST /webhooks/github', () => {
  let ctx: TestContext;

  beforeEach(async () => {
    ctx = await makeApp();
  });

  afterEach(async () => {
    await closeApp(ctx);
  });

  it('rejects an unsigned malformed body with 401, not a parse error', async () => {
    seedProviderEndpoint(ctx, 'github');
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/webhooks/github',
      headers: { 'content-type': 'application/json', 'x-github-event': 'issues' },
      payload: '{not json',
    });

    // Verification precedes parsing, so an unsigned caller cannot use a parse
    // error to learn anything about the body it sent.
    expect(response.statusCode).toBe(401);
  });

  it('rejects a delivery with no signature header', async () => {
    seedProviderEndpoint(ctx, 'github');
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/webhooks/github',
      headers: { 'content-type': 'application/json', 'x-github-event': 'issues' },
      payload: issuePayload(1, 'opened'),
    });
    expect(response.statusCode).toBe(401);
  });

  it('caps an oversized provider body at 413 before verifying it', async () => {
    seedProviderEndpoint(ctx, 'github');
    // A provider path must refuse what the custom route refuses, or it becomes
    // the way around the 256 KB cap.
    const padded = { ...issuePayload(1, 'opened'), padding: 'x'.repeat(300 * 1024) };
    const signed = sign(padded);
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/webhooks/github',
      headers: {
        'content-type': 'application/json',
        'x-github-event': 'issues',
        'x-hub-signature-256': signed.signature,
      },
      payload: signed.payload,
    });
    expect(response.statusCode).toBe(413);
    // §13.3: every failure uses the one envelope, and the code is one of the
    // documented set. A bare `too_large` is neither.
    expect(response.json()).toMatchObject({ error: { code: 'invalid_request' } });
    expect(response.json().error).toHaveProperty('details');
  });

  it('reports an unknown webhook in the documented error envelope', async () => {
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/webhooks/w/whuid_missing',
      headers: { 'content-type': 'application/json' },
      payload: '{}',
    });
    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ error: { code: 'resource_not_found' } });
    expect(response.json().error).toHaveProperty('details');
  });

  it('records an oversized provider delivery as TOO_LARGE', async () => {
    seedProviderEndpoint(ctx, 'github');
    const padded = { ...issuePayload(1, 'opened'), padding: 'x'.repeat(300 * 1024) };
    await ctx.app.inject({
      method: 'POST',
      url: '/webhooks/github',
      headers: {
        'content-type': 'application/json',
        'x-github-event': 'issues',
        'x-hub-signature-256': sign(padded).signature,
      },
      payload: sign(padded).payload,
    });
    const rows = ctx.sqlite
      .prepare('select outcome from webhook_deliveries order by received_at desc')
      .all() as Array<{ outcome: string }>;
    expect(rows.map((row) => row.outcome)).toContain('TOO_LARGE');
  });

  it('logs a rejected provider delivery as UNAUTHORIZED', async () => {
    seedProviderEndpoint(ctx, 'github');
    await ctx.app.inject({
      method: 'POST',
      url: '/webhooks/github',
      headers: {
        'content-type': 'application/json',
        'x-github-event': 'issues',
        'x-hub-signature-256': 'sha256=deadbeef',
      },
      payload: issuePayload(1, 'opened'),
    });
    const rows = ctx.sqlite
      .prepare('select outcome from webhook_deliveries order by received_at desc')
      .all() as Array<{ outcome: string }>;
    expect(rows.map((row) => row.outcome)).toContain('UNAUTHORIZED');
  });

  it('refuses a second factory claiming a provider name', async () => {
    seedProviderEndpoint(ctx, 'github');
    // A *different* factory, so the (factory_id, name) index cannot be what
    // rejects this: only the provider index makes a provider name single-owner.
    ctx.sqlite
      .prepare(
        `insert into factories (id,uid,team_id,alias,name,created_at,updated_at)
         values ('fac_other','other-factory',
                 (select team_id from factories where uid='demo-payments'),
                 'other','Other',?,?)`,
      )
      .run('2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');

    expect(() =>
      ctx.sqlite
        .prepare(
          `insert into webhook_endpoints
            (id,uid,factory_id,name,token_hash,auth_mode,signature_scheme,secret_name,enabled,created_at,updated_at)
           values ('wh_dup','whuid_dup','fac_other','github',?,'signature','github','GITHUB_WEBHOOK_SECRET',1,?,?)`,
        )
        .run(hashToken('unused'), '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'),
    ).toThrow(/UNIQUE constraint failed/);
  });

  it('creates a work item for an issue event', async () => {
    seedProviderEndpoint(ctx, 'github');
    seedProviderAutomation(ctx, { provider: 'github', event: 'issue_created', filters: {} });
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/webhooks/github',
      headers: {
        'content-type': 'application/json',
        'x-github-event': 'issues',
        'x-hub-signature-256': sign(issuePayload(1, 'opened')).signature,
      },
      payload: sign(issuePayload(1, 'opened')).payload,
    });
    expect(response.statusCode).toBe(202);
    expect(intakeWorkItems(ctx)).toHaveLength(1);
  });

  it('continues the existing work item for a follow-up comment on a linked issue', async () => {
    seedProviderEndpoint(ctx, 'github');
    seedProviderAutomation(ctx, { provider: 'github', event: 'issue_created', filters: {} });
    seedProviderAutomation(ctx, { provider: 'github', event: 'issue_commented', filters: {} });

    // First event opens the work item for issue #1.
    await ctx.app.inject({
      method: 'POST',
      url: '/webhooks/github',
      headers: {
        'content-type': 'application/json',
        'x-github-event': 'issues',
        'x-hub-signature-256': sign(issuePayload(1, 'opened')).signature,
      },
      payload: sign(issuePayload(1, 'opened')).payload,
    });
    const created = intakeWorkItems(ctx);
    expect(created).toHaveLength(1);
    const workItemId = created[0]!.id;

    const before = ctx.db
      .select()
      .from(conversations)
      .where(eq(conversations.workItemId, workItemId))
      .all().length;

    // A comment on the same issue must append, not open a second item.
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/webhooks/github',
      headers: {
        'content-type': 'application/json',
        'x-github-event': 'issue_comment',
        'x-hub-signature-256': sign(commentPayload(1, 'Any update on this?')).signature,
      },
      payload: sign(commentPayload(1, 'Any update on this?')).payload,
    });

    expect(response.statusCode).toBe(202);
    expect(intakeWorkItems(ctx)).toHaveLength(1);
    const after = ctx.db
      .select()
      .from(conversations)
      .where(eq(conversations.workItemId, workItemId))
      .all();
    expect(after.length).toBeGreaterThan(before);
    expect(after.some((row) => row.content.includes('Any update on this?'))).toBe(true);
  });

  it.each(['WAITING_ON_HUMAN', 'BLOCKED', 'FAILED'] as const)(
    'continues a thread whose work item is %s',
    async (status) => {
      seedProviderEndpoint(ctx, 'github');
      seedProviderAutomation(ctx, { provider: 'github', event: 'issue_created', filters: {} });
      seedProviderAutomation(ctx, { provider: 'github', event: 'issue_commented', filters: {} });

      await ctx.app.inject({
        method: 'POST',
        url: '/webhooks/github',
        headers: {
          'content-type': 'application/json',
          'x-github-event': 'issues',
          'x-hub-signature-256': sign(issuePayload(1, 'opened')).signature,
        },
        payload: sign(issuePayload(1, 'opened')).payload,
      });
      const workItemId = intakeWorkItems(ctx)[0]!.id;

      // The item is still open, so a follow-up belongs to the same conversation.
      ctx.db.update(workItems).set({ status }).where(eq(workItems.id, workItemId)).run();

      const response = await ctx.app.inject({
        method: 'POST',
        url: '/webhooks/github',
        headers: {
          'content-type': 'application/json',
          'x-github-event': 'issue_comment',
          'x-hub-signature-256': sign(commentPayload(1, 'Any update?')).signature,
        },
        payload: sign(commentPayload(1, 'Any update?')).payload,
      });

      expect(response.statusCode).toBe(202);
      expect(intakeWorkItems(ctx)).toHaveLength(1);
    },
  );

  it.each(['COMPLETE', 'CANCELLED'] as const)(
    'opens a new work item when the previous one is %s',
    async (status) => {
      seedProviderEndpoint(ctx, 'github');
      seedProviderAutomation(ctx, { provider: 'github', event: 'issue_created', filters: {} });
      seedProviderAutomation(ctx, { provider: 'github', event: 'issue_commented', filters: {} });

      await ctx.app.inject({
        method: 'POST',
        url: '/webhooks/github',
        headers: {
          'content-type': 'application/json',
          'x-github-event': 'issues',
          'x-hub-signature-256': sign(issuePayload(1, 'opened')).signature,
        },
        payload: sign(issuePayload(1, 'opened')).payload,
      });
      const workItemId = intakeWorkItems(ctx)[0]!.id;
      ctx.db.update(workItems).set({ status }).where(eq(workItems.id, workItemId)).run();

      const response = await ctx.app.inject({
        method: 'POST',
        url: '/webhooks/github',
        headers: {
          'content-type': 'application/json',
          'x-github-event': 'issue_comment',
          'x-hub-signature-256': sign(commentPayload(1, 'One more thing')).signature,
        },
        payload: sign(commentPayload(1, 'One more thing')).payload,
      });

      expect(response.statusCode).toBe(202);
      expect(intakeWorkItems(ctx)).toHaveLength(2);
    },
  );

  it('does not double-enqueue a provider retry of the same delivery', async () => {
    seedProviderEndpoint(ctx, 'github');
    // `push` has no thread key, so thread continuation cannot absorb a retry.
    seedProviderAutomation(ctx, { provider: 'github', event: 'push', filters: {} });

    const body = {
      ref: 'refs/heads/main',
      repository: { full_name: 'acme/payments' },
      commits: [{ added: [], modified: ['a.ts'], removed: [] }],
    };
    const { payload, signature } = sign(body);
    // A provider retries the identical delivery with the same delivery id.
    const headers = {
      'content-type': 'application/json',
      'x-github-event': 'push',
      'x-github-delivery': 'delivery-fixed-1',
      'x-hub-signature-256': signature,
    };

    const first = await ctx.app.inject({ method: 'POST', url: '/webhooks/github', headers, payload });
    expect(first.statusCode).toBe(202);

    const second = await ctx.app.inject({ method: 'POST', url: '/webhooks/github', headers, payload });
    expect(second.statusCode).toBe(202);

    expect(intakeWorkItems(ctx)).toHaveLength(1);
  });

  it('skips an automation whose stored filters are corrupt, rather than matching all', async () => {
    seedProviderEndpoint(ctx, 'github');
    seedProviderAutomation(ctx, { provider: 'github', event: 'issue_created', filters: {} });

    // Corrupt the stored tree the way a bad migration or manual edit would.
    ctx.sqlite
      .prepare("update automations set filters = '{not json' where id = 'auto_github_issue_created'")
      .run();

    const body = {
      action: 'opened',
      issue: { number: 9, title: 'x', body: '', labels: [], user: { login: 'ada' } },
      repository: { full_name: 'acme/payments' },
    };
    const { payload, signature } = sign(body);

    const response = await ctx.app.inject({
      method: 'POST',
      url: '/webhooks/github',
      headers: {
        'content-type': 'application/json',
        'x-github-event': 'issues',
        'x-hub-signature-256': signature,
      },
      payload,
    });

    expect(response.statusCode).toBe(202);
    expect(intakeWorkItems(ctx)).toHaveLength(0);
  });

  it('skips an automation whose stored filters are an array, not a tree', async () => {
    seedProviderEndpoint(ctx, 'github');
    seedProviderAutomation(ctx, { provider: 'github', event: 'issue_created', filters: {} });

    // `[]` parses as JSON and `typeof [] === 'object'`, so it used to become an
    // empty tree and match every event instead of failing closed.
    ctx.sqlite
      .prepare("update automations set filters = '[]' where id = 'auto_github_issue_created'")
      .run();

    const body = {
      action: 'opened',
      issue: { number: 9, title: 'x', body: '', labels: [], user: { login: 'ada' } },
      repository: { full_name: 'acme/payments' },
    };
    const { payload, signature } = sign(body);

    const response = await ctx.app.inject({
      method: 'POST',
      url: '/webhooks/github',
      headers: {
        'content-type': 'application/json',
        'x-github-event': 'issues',
        'x-hub-signature-256': signature,
      },
      payload,
    });

    expect(response.statusCode).toBe(202);
    expect(intakeWorkItems(ctx)).toHaveLength(0);
  });

  it('starts the TRIAGE run for a matched event, like the manual route does', async () => {
    seedProviderEndpoint(ctx, 'github');
    seedProviderAutomation(ctx, { provider: 'github', event: 'issue_created', filters: {} });

    const body = issuePayload(1, 'opened');
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/webhooks/github',
      headers: {
        'content-type': 'application/json',
        'x-github-event': 'issues',
        'x-hub-signature-256': sign(body).signature,
      },
      payload: sign(body).payload,
    });
    expect(response.statusCode).toBe(202);

    const item = intakeWorkItems(ctx)[0]!;
    const queued = ctx.db.select().from(runs).where(eq(runs.workItemId, item.id)).all();
    // Without a dispatch the item would sit at TRIAGE forever: intake created
    // it but nothing ever queued the first stage.
    expect(queued).toHaveLength(1);
    expect(queued[0]!.stage).toBe('TRIAGE');
  });

  it('queues a continuation run when a follow-up continues an item', async () => {
    seedProviderEndpoint(ctx, 'linear');
    seedProviderAutomation(ctx, { provider: 'linear', event: 'issue_created', filters: {} });
    seedProviderAutomation(ctx, { provider: 'linear', event: 'comment_created', filters: {} });

    const issue = { id: 'iss-9', identifier: 'ENG-9', title: 'Follow up' };
    const first = { type: 'Issue', action: 'create', data: { ...issue, creatorId: 'u1' } };
    const comment = {
      type: 'Comment',
      action: 'create',
      data: { id: 'c-1', body: 'ping', issueId: 'iss-9', userId: 'u2', issue },
    };

    await ctx.app.inject({
      method: 'POST',
      url: '/webhooks/linear',
      headers: { 'content-type': 'application/json', 'linear-signature': sign(first, 'linear').signature },
      payload: sign(first, 'linear').payload,
    });
    const item = intakeWorkItems(ctx)[0]!;
    expect(ctx.db.select().from(runs).where(eq(runs.workItemId, item.id)).all()).toHaveLength(1);

    // A follow-up arrives after the first run finished. While that run is still
    // live the dispatcher refuses a second stage run, which is correct, so the
    // run must be settled before the follow-up to observe the continuation.
    ctx.sqlite
      .prepare("update runs set status = 'SUCCEEDED', finished_at = ? where work_item_id = ?")
      .run('2026-01-01T00:05:00.000Z', item.id);

    const response = await ctx.app.inject({
      method: 'POST',
      url: '/webhooks/linear',
      headers: { 'content-type': 'application/json', 'linear-signature': sign(comment, 'linear').signature },
      payload: sign(comment, 'linear').payload,
    });
    expect(response.statusCode).toBe(202);
    expect(response.json()).toMatchObject({ continued: true });

    // §9.4: the follow-up appends a message *and* queues a continuation run.
    // Appending alone leaves the reply inert until someone dispatches by hand.
    const queued = ctx.db.select().from(runs).where(eq(runs.workItemId, item.id)).all();
    expect(queued).toHaveLength(2);
    // The run must carry the reply, not the original prompt: the worker sends
    // `run.prompt` to the harness, so reusing the stored prompt made the
    // follow-up inert even though the message row existed.
    const ordered = [...queued].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    expect(ordered.at(-1)?.prompt).toContain('"body": "ping"');
  });

  it('does not start a continuation run past a human gate', async () => {
    seedProviderEndpoint(ctx, 'linear');
    seedProviderAutomation(ctx, { provider: 'linear', event: 'issue_created', filters: {} });
    seedProviderAutomation(ctx, { provider: 'linear', event: 'comment_created', filters: {} });

    const issue = { id: 'iss-5', identifier: 'ENG-5', title: 'Gate' };
    const first = { type: 'Issue', action: 'create', data: { ...issue, creatorId: 'u1' } };
    const comment = {
      type: 'Comment',
      action: 'create',
      data: { id: 'c-5', body: 'ship it', issueId: 'iss-5', userId: 'u2', issue },
    };

    await ctx.app.inject({
      method: 'POST',
      url: '/webhooks/linear',
      headers: { 'content-type': 'application/json', 'linear-signature': sign(first, 'linear').signature },
      payload: sign(first, 'linear').payload,
    });
    const item = intakeWorkItems(ctx)[0]!;
    // Park the item on a spec-approval gate with its run settled.
    ctx.sqlite
      .prepare("update runs set status = 'SUCCEEDED', finished_at = ? where work_item_id = ?")
      .run('2026-01-01T00:05:00.000Z', item.id);
    ctx.sqlite
      .prepare("update work_items set status = 'WAITING_ON_HUMAN', checkpoint = 'SPEC_APPROVAL' where id = ?")
      .run(item.id);

    const response = await ctx.app.inject({
      method: 'POST',
      url: '/webhooks/linear',
      headers: { 'content-type': 'application/json', 'linear-signature': sign(comment, 'linear').signature },
      payload: sign(comment, 'linear').payload,
    });
    expect(response.statusCode).toBe(202);

    // §9.4: a follow-up "resumes instead of creating a duplicate stage run",
    // and an inbound event carries no approval, so it must not clear the gate.
    const queued = ctx.db.select().from(runs).where(eq(runs.workItemId, item.id)).all();
    expect(queued).toHaveLength(1);
    const row = ctx.db.select().from(workItems).where(eq(workItems.id, item.id)).get()!;
    expect(row.checkpoint).toBe('SPEC_APPROVAL');
  });

  it('keys a Linear comment on its issue, not on the comment id', async () => {
    seedProviderEndpoint(ctx, 'linear');
    seedProviderAutomation(ctx, { provider: 'linear', event: 'issue_created', filters: {} });
    seedProviderAutomation(ctx, { provider: 'linear', event: 'comment_created', filters: {} });

    // Real Linear issues carry `number` as well as `id`; including it is what
    // proves the thread key comes from the id rather than the generic fallback.
    const issue = { id: 'iss-1', number: 1, identifier: 'ENG-1', title: 'Ship it' };
    const first = { type: 'Issue', action: 'create', data: { ...issue, creatorId: 'u1' } };
    const comment = (id: string) => ({
      type: 'Comment',
      action: 'create',
      data: { id, body: 'ping', issueId: 'iss-1', userId: 'u2', issue },
    });

    await ctx.app.inject({
      method: 'POST',
      url: '/webhooks/linear',
      headers: { 'content-type': 'application/json', 'linear-signature': sign(first, 'linear').signature },
      payload: sign(first, 'linear').payload,
    });
    expect(intakeWorkItems(ctx)).toHaveLength(1);

    // Two different comments on the same issue must continue that work item.
    for (const id of ['comment-a', 'comment-b']) {
      const body = comment(id);
      await ctx.app.inject({
        method: 'POST',
        url: '/webhooks/linear',
        headers: { 'content-type': 'application/json', 'linear-signature': sign(body, 'linear').signature },
        payload: sign(body, 'linear').payload,
      });
    }

    expect(intakeWorkItems(ctx)).toHaveLength(1);
  });

  it('continues a Jira thread, which carries no repo', async () => {
    seedProviderEndpoint(ctx, 'jira');
    seedProviderAutomation(ctx, { provider: 'jira', event: 'issue_created', filters: {} });
    seedProviderAutomation(ctx, { provider: 'jira', event: 'status_changed', filters: {} });

    const payload = (key: string) => ({
      webhookEvent: key === 'first' ? 'jira:issue_created' : 'jira:issue_updated',
      issue: { key: 'ENG-7', fields: { project: { key: 'ENG' }, status: { id: '3' } } },
      changelog: key === 'first' ? undefined : { items: [{ field: 'status' }] },
    });

    await ctx.app.inject({
      method: 'POST',
      url: '/webhooks/jira',
      headers: { 'content-type': 'application/json', 'x-hub-signature': sign(payload('first'), 'jira').signature },
      payload: sign(payload('first'), 'jira').payload,
    });
    expect(intakeWorkItems(ctx)).toHaveLength(1);

    const response = await ctx.app.inject({
      method: 'POST',
      url: '/webhooks/jira',
      headers: { 'content-type': 'application/json', 'x-hub-signature': sign(payload('second'), 'jira').signature },
      payload: sign(payload('second'), 'jira').payload,
    });

    expect(response.statusCode).toBe(202);
    expect(intakeWorkItems(ctx)).toHaveLength(1);
  });

  it('creates a new work item for a comment on an unlinked issue', async () => {
    seedProviderEndpoint(ctx, 'github');
    seedProviderAutomation(ctx, { provider: 'github', event: 'issue_created', filters: {} });
    seedProviderAutomation(ctx, { provider: 'github', event: 'issue_commented', filters: {} });

    // Open issue #1 so a thread exists...
    await ctx.app.inject({
      method: 'POST',
      url: '/webhooks/github',
      headers: {
        'content-type': 'application/json',
        'x-github-event': 'issues',
        'x-hub-signature-256': sign(issuePayload(1, 'opened')).signature,
      },
      payload: sign(issuePayload(1, 'opened')).payload,
    });
    expect(intakeWorkItems(ctx)).toHaveLength(1);

    // ...then comment on a different, unlinked issue.
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/webhooks/github',
      headers: {
        'content-type': 'application/json',
        'x-github-event': 'issue_comment',
        'x-hub-signature-256': sign(commentPayload(2, 'Separate issue entirely')).signature,
      },
      payload: sign(commentPayload(2, 'Separate issue entirely')).payload,
    });

    expect(response.statusCode).toBe(202);
    expect(intakeWorkItems(ctx)).toHaveLength(2);
  });
});

describe('POST /webhooks/slack', () => {
  let ctx: TestContext;

  beforeEach(async () => {
    ctx = await makeApp();
  });

  afterEach(async () => {
    await closeApp(ctx);
  });

  it('answers a Slack URL verification challenge without creating work', async () => {
    seedProviderEndpoint(ctx, 'slack');
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/webhooks/slack',
      headers: { 'content-type': 'application/json' },
      payload: { type: 'url_verification', challenge: 'abc123' },
    });
    expect(response.statusCode).toBe(200);
    expect((response.json() as { challenge: string }).challenge).toBe('abc123');
    expect(intakeWorkItems(ctx)).toHaveLength(0);
  });

  it('refuses the Slack handshake when no endpoint exists, instead of echoing', async () => {
    // No endpoint configured: the handshake used to be answered anyway, so the
    // path was an unauthenticated echo service.
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/webhooks/slack',
      headers: { 'content-type': 'application/json' },
      payload: { type: 'url_verification', challenge: 'abc123' },
    });
    expect(response.statusCode).toBe(404);
    expect(response.json()).not.toHaveProperty('challenge');
  });

  it('refuses an oversized Slack handshake instead of bypassing the size cap', async () => {
    seedProviderEndpoint(ctx, 'slack');
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/webhooks/slack',
      headers: { 'content-type': 'application/json' },
      payload: { type: 'url_verification', challenge: 'x'.repeat(300 * 1024) },
    });
    expect(response.statusCode).toBe(413);
  });

  it('creates a work item for an app mention', async () => {
    seedProviderEndpoint(ctx, 'slack');
    seedProviderAutomation(ctx, { provider: 'slack', event: 'app_mention', filters: {} });
    const response = await postSlack(ctx, {
      event: { type: 'app_mention', channel: 'C1', user: 'U1', text: 'deploy the api' },
    });
    expect(response.statusCode).toBe(202);
    expect(intakeWorkItems(ctx)).toHaveLength(1);
  });

  it('rejects a Slack delivery signed with a stale timestamp', async () => {
    seedProviderEndpoint(ctx, 'slack');
    seedProviderAutomation(ctx, { provider: 'slack', event: 'app_mention', filters: {} });
    const body = JSON.stringify({
      event: { type: 'app_mention', channel: 'C1', user: 'U1', text: 'deploy the api' },
    });
    // Slack's replay window is five minutes, so an old signature must not work.
    const stale = String(Math.floor(Date.now() / 1000) - 60 * 60);
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/webhooks/slack',
      headers: {
        'content-type': 'application/json',
        'x-slack-request-timestamp': stale,
        'x-slack-signature': `v0=${createHmac('sha256', SECRET).update(`v0:${stale}:${body}`).digest('hex')}`,
      },
      payload: body,
    });
    expect(response.statusCode).toBe(401);
    expect(intakeWorkItems(ctx)).toHaveLength(0);
  });

  it('ignores a bot message so it cannot loop', async () => {
    seedProviderEndpoint(ctx, 'slack');
    seedProviderAutomation(ctx, { provider: 'slack', event: 'app_mention', filters: {} });
    await postSlack(ctx, {
      event: {
        type: 'app_mention',
        channel: 'C1',
        user: 'U1',
        bot_id: 'B1',
        text: 'deploy the api',
      },
    });
    expect(intakeWorkItems(ctx)).toHaveLength(0);
  });
});

describe('provider ingress authentication', () => {
  let ctx: TestContext;

  beforeEach(async () => {
    ctx = await makeApp();
  });

  afterEach(async () => {
    await closeApp(ctx);
  });

  it('verifies a Slack route with Slack rules, not with the stored scheme', async () => {
    // The route is the authority on the scheme: Slack signs `v0:{ts}:{body}`, so
    // a GitHub-style digest over the body alone must be refused even when the
    // endpoint row says `github`. Trusting the row is what let six provider
    // routes go unverified.
    seedProviderEndpointWithScheme(ctx, 'slack', 'github');
    seedProviderAutomation(ctx, { provider: 'slack', event: 'app_mention', filters: {} });
    const body = JSON.stringify({
      event: { type: 'app_mention', channel: 'C1', user: 'U1', text: 'deploy the api' },
    });
    const timestamp = String(Math.floor(Date.now() / 1000));

    const asGitHub = await ctx.app.inject({
      method: 'POST',
      url: '/webhooks/slack',
      headers: {
        'content-type': 'application/json',
        'x-slack-request-timestamp': timestamp,
        'x-slack-signature': `v0=${createHmac('sha256', SECRET).update(body).digest('hex')}`,
      },
      payload: body,
    });
    expect(asGitHub.statusCode).toBe(401);
    expect(intakeWorkItems(ctx)).toHaveLength(0);

    const asSlack = await postSlack(ctx, {
      event: { type: 'app_mention', channel: 'C1', user: 'U1', text: 'deploy the api' },
    });
    expect(asSlack.statusCode).toBe(202);
    expect(intakeWorkItems(ctx)).toHaveLength(1);
  });

  it('verifies a Linear route with the Linear signature', async () => {
    seedProviderEndpoint(ctx, 'linear');
    seedProviderAutomation(ctx, { provider: 'linear', event: 'issue_created', filters: {} });
    const body = { type: 'Issue', action: 'create', data: { id: 'iss-9', title: 'T' } };

    const wrongHeader = await ctx.app.inject({
      method: 'POST',
      url: '/webhooks/linear',
      headers: {
        'content-type': 'application/json',
        'x-hub-signature-256': sign(body, 'linear').signature,
      },
      payload: sign(body, 'linear').payload,
    });
    // Linear's header is `Linear-Signature`; a GitHub header is not a credential
    // Linear ever sends.
    expect(wrongHeader.statusCode).toBe(401);

    const correct = await ctx.app.inject({
      method: 'POST',
      url: '/webhooks/linear',
      headers: {
        'content-type': 'application/json',
        'linear-signature': sign(body, 'linear').signature,
      },
      payload: sign(body, 'linear').payload,
    });
    expect(correct.statusCode).toBe(202);
  });

  it('verifies a Teams route with base64 HMAC credentials', async () => {
    seedProviderEndpoint(ctx, 'teams');
    seedProviderAutomation(ctx, { provider: 'teams', event: 'message', filters: {} });
    const body = { type: 'message', text: 'hello', from: { id: 'u1' }, channelId: 'c1' };

    const response = await ctx.app.inject({
      method: 'POST',
      url: '/webhooks/teams',
      headers: {
        'content-type': 'application/json',
        authorization: `HMAC ${sign(body, 'teams').signature}`,
      },
      payload: sign(body, 'teams').payload,
    });
    expect(response.statusCode).toBe(202);
  });

  it('verifies an Azure DevOps route with basic credentials', async () => {
    seedProviderEndpoint(ctx, 'azure_devops');
    seedProviderAutomation(ctx, { provider: 'azure_devops', event: 'pull_request_created', filters: {} });
    const body = { eventType: 'git.pullrequest.created', resource: { pullRequestId: 3 } };

    const unauthorised = await ctx.app.inject({
      method: 'POST',
      url: '/webhooks/azure-devops',
      headers: { 'content-type': 'application/json' },
      payload: sign(body, 'azure_devops').payload,
    });
    expect(unauthorised.statusCode).toBe(401);

    const authorised = await ctx.app.inject({
      method: 'POST',
      url: '/webhooks/azure-devops',
      headers: {
        'content-type': 'application/json',
        authorization: `Basic ${sign(body, 'azure_devops').signature}`,
      },
      payload: sign(body, 'azure_devops').payload,
    });
    expect(authorised.statusCode).toBe(202);
  });

  it('rejects a provider endpoint whose auth mode is not signature', async () => {
    // A provider posts to a fixed path with no token, so a token-mode endpoint
    // there has no way to authenticate a caller. It must be refused, not served
    // with ingress wide open.
    const factory = ctx.sqlite
      .prepare("select id from factories where uid = 'demo-payments'")
      .get() as { id: string };
    ctx.sqlite
      .prepare(
        `insert into webhook_endpoints
          (id,uid,factory_id,name,token_hash,auth_mode,enabled,created_at,updated_at)
         values (?,?,?,?,?,'token',1,?,?)`,
      )
      .run(
        'wh_github_token',
        'whuid_github_token',
        factory.id,
        'github',
        hashToken('unused'),
        '2026-01-01T00:00:00.000Z',
        '2026-01-01T00:00:00.000Z',
      );
    seedProviderAutomation(ctx, { provider: 'github', event: 'issue_created', filters: {} });

    const body = issuePayload(1, 'opened');
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/webhooks/github',
      headers: {
        'content-type': 'application/json',
        'x-github-event': 'issues',
        'x-hub-signature-256': sign(body).signature,
      },
      payload: sign(body).payload,
    });

    expect(response.statusCode).toBe(401);
    expect(intakeWorkItems(ctx)).toHaveLength(0);
  });

  it('refuses a second factory claiming a provider name', async () => {
    // The provider path carries no factory, so ownership of the name must be
    // single. A second row would make delivery routing depend on row order and
    // let one factory receive another's traffic.
    seedProviderEndpoint(ctx, 'github');
    const other = ctx.sqlite
      .prepare('select id from factories where uid != ? limit 1')
      .get('demo-payments') as { id: string } | undefined;
    expect(other).toBeDefined();

    expect(() =>
      ctx.sqlite
        .prepare(
          `insert into webhook_endpoints
            (id,uid,factory_id,name,token_hash,auth_mode,enabled,created_at,updated_at)
           values (?,?,?,?,?,'signature',1,?,?)`,
        )
        .run(
          'wh_github_second',
          'whuid_github_second',
          other!.id,
          'github',
          hashToken('unused'),
          '2026-01-01T00:00:00.000Z',
          '2026-01-01T00:00:00.000Z',
        ),
    ).toThrow(/unique/i);
  });
});
