import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { closeApp, makeApp, type TestContext } from './helpers';
import { conversations, runs, workItems } from '../../src/db/schema';
import { hashToken } from '../../src/core/crypto';
import { createSecret } from '../../src/core/secrets';

const SECRET = 'gh_webhook_secret';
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
       values (?,?,?,?,?,'signature','github',?,1,?,?)`,
    )
    .run(
      `wh_${provider}`,
      `whuid_${provider}`,
      factory.id,
      provider,
      hashToken('unused'),
      SECRET_NAME,
      '2026-01-01T00:00:00.000Z',
      '2026-01-01T00:00:00.000Z',
    );
  return { uid: `whuid_${provider}` };
}

/** Signs a body the way GitHub does, so the route's signature check passes. */
function sign(body: unknown): { payload: string; signature: string } {
  const payload = JSON.stringify(body);
  const signature = `sha256=${createHmac('sha256', SECRET).update(payload, 'utf8').digest('hex')}`;
  return { payload, signature };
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

  it('keys a Linear comment on its issue, not on the comment id', async () => {
    seedProviderEndpoint(ctx, 'linear');
    seedProviderAutomation(ctx, { provider: 'linear', event: 'issue_created', filters: {} });
    seedProviderAutomation(ctx, { provider: 'linear', event: 'comment_created', filters: {} });

    const issue = { id: 'iss-1', identifier: 'ENG-1', title: 'Ship it' };
    const first = { type: 'Issue', action: 'create', data: { ...issue, creatorId: 'u1' } };
    const comment = (id: string) => ({
      type: 'Comment',
      action: 'create',
      data: { id, body: 'ping', issueId: 'iss-1', userId: 'u2', issue },
    });

    await ctx.app.inject({
      method: 'POST',
      url: '/webhooks/linear',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': sign(first).signature },
      payload: sign(first).payload,
    });
    expect(intakeWorkItems(ctx)).toHaveLength(1);

    // Two different comments on the same issue must continue that work item.
    for (const id of ['comment-a', 'comment-b']) {
      const body = comment(id);
      await ctx.app.inject({
        method: 'POST',
        url: '/webhooks/linear',
        headers: { 'content-type': 'application/json', 'x-hub-signature-256': sign(body).signature },
        payload: sign(body).payload,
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
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': sign(payload('first')).signature },
      payload: sign(payload('first')).payload,
    });
    expect(intakeWorkItems(ctx)).toHaveLength(1);

    const response = await ctx.app.inject({
      method: 'POST',
      url: '/webhooks/jira',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': sign(payload('second')).signature },
      payload: sign(payload('second')).payload,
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

  it('creates a work item for an app mention', async () => {
    seedProviderEndpoint(ctx, 'slack');
    seedProviderAutomation(ctx, { provider: 'slack', event: 'app_mention', filters: {} });
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/webhooks/slack',
      headers: {
        'content-type': 'application/json',
        'x-hub-signature-256': sign({
          event: { type: 'app_mention', channel: 'C1', user: 'U1', text: 'deploy the api' },
        }).signature,
      },
      payload: sign({
        event: { type: 'app_mention', channel: 'C1', user: 'U1', text: 'deploy the api' },
      }).payload,
    });
    expect(response.statusCode).toBe(202);
    expect(intakeWorkItems(ctx)).toHaveLength(1);
  });

  it('ignores a bot message so it cannot loop', async () => {
    seedProviderEndpoint(ctx, 'slack');
    seedProviderAutomation(ctx, { provider: 'slack', event: 'app_mention', filters: {} });
    await ctx.app.inject({
      method: 'POST',
      url: '/webhooks/slack',
      headers: {
        'content-type': 'application/json',
        'x-hub-signature-256': sign({
          event: {
            type: 'app_mention',
            channel: 'C1',
            user: 'U1',
            bot_id: 'B1',
            text: 'deploy the api',
          },
        }).signature,
      },
      payload: sign({
        event: {
          type: 'app_mention',
          channel: 'C1',
          user: 'U1',
          bot_id: 'B1',
          text: 'deploy the api',
        },
      }).payload,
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
