import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { agents } from '../../src/db/schema';
import { closeApp, loginAs, makeApp, type TestContext } from './helpers';

const FACTORY_UID = 'demo-payments';

describe('automation routes', () => {
  let ctx: TestContext;
  let admin: string;
  let viewer: string;

  beforeEach(async () => {
    ctx = await makeApp();
    admin = await loginAs(ctx.app, 'ada@acme.dev');
    viewer = await loginAs(ctx.app, 'vic@acme.dev');
  });

  afterEach(async () => {
    await closeApp(ctx);
  });

  it('lists automations for a factory', async () => {
    const response = await ctx.app.inject({
      method: 'GET',
      url: `/api/app/factories/${FACTORY_UID}/automations`,
      headers: { cookie: admin },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(Array.isArray(body.automations)).toBe(true);
  });

  it('creates an automation and writes an audit row', async () => {
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/factories/${FACTORY_UID}/automations`,
      headers: { cookie: admin },
      payload: {
        name: 'PR opened',
        provider: 'github',
        event: 'pull_request.opened',
        filters: { base: 'main' },
        prompt: 'Review the pull request.',
      },
    });
    expect(response.statusCode).toBe(201);
    const body = response.json();
    expect(body.automation.name).toBe('PR opened');
    expect(body.automation.provider).toBe('github');
    expect(body.automation.enabled).toBe(true);
    expect(body.automation.id.startsWith('auto_')).toBe(true);
    expect(body.automation.uid).toMatch(/^[0-9a-f-]{36}$/);

    const list = await ctx.app.inject({
      method: 'GET',
      url: `/api/app/factories/${FACTORY_UID}/automations`,
      headers: { cookie: admin },
    });
    const names = list.json().automations.map((a: { name: string }) => a.name);
    expect(names).toContain('PR opened');

    const audits = ctx.sqlite
      .prepare('select action, subject_type from audit_log where subject_id = ?')
      .all(body.automation.id) as Array<{ action: string; subject_type: string }>;
    expect(audits.some((row) => row.action.includes('automation'))).toBe(true);
  });

  // An agent id from another factory must look as absent as one that does not
  // exist; otherwise an editor crosses the tenant boundary.
  it('rejects an agent that belongs to another factory', async () => {
    const foreign = ctx.db
      .select({ id: agents.id })
      .from(agents)
      .where(eq(agents.factoryId, 'fac_demo_web'))
      .get();
    expect(foreign).toBeDefined();

    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/factories/${FACTORY_UID}/automations`,
      headers: { cookie: admin },
      payload: {
        name: 'Cross tenant',
        provider: 'github',
        event: 'pull_request.opened',
        prompt: 'Do something.',
        agentId: foreign!.id,
      },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.message).toBe('Unknown agent');
  });

  it('rejects a duplicate automation name in the same factory', async () => {
    const payload = {
      name: 'Dup',
      provider: 'github',
      event: 'issues.opened',
      filters: {},
      prompt: 'Handle it.',
    };
    const first = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/factories/${FACTORY_UID}/automations`,
      headers: { cookie: admin },
      payload,
    });
    expect(first.statusCode).toBe(201);

    const second = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/factories/${FACTORY_UID}/automations`,
      headers: { cookie: admin },
      payload,
    });
    expect(second.statusCode).toBe(409);
    expect(second.json().error.code).toBeTruthy();
  });

  it('rejects an invalid provider', async () => {
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/factories/${FACTORY_UID}/automations`,
      headers: { cookie: admin },
      payload: {
        name: 'Bad',
        provider: 'carrier-pigeon',
        event: 'x',
        filters: {},
        prompt: 'nope',
      },
    });
    expect(response.statusCode).toBe(400);
  });

  it('updates and toggles an automation', async () => {
    const created = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/factories/${FACTORY_UID}/automations`,
      headers: { cookie: admin },
      payload: {
        name: 'Toggle me',
        provider: 'slack',
        event: 'message',
        filters: {},
        prompt: 'Reply.',
      },
    });
    const uid = created.json().automation.uid as string;

    const patched = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/app/factories/${FACTORY_UID}/automations/${uid}`,
      headers: { cookie: admin },
      payload: { enabled: false, prompt: 'Updated prompt.' },
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.json().automation.enabled).toBe(false);
    expect(patched.json().automation.prompt).toBe('Updated prompt.');
  });

  it('deletes an automation', async () => {
    const created = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/factories/${FACTORY_UID}/automations`,
      headers: { cookie: admin },
      payload: {
        name: 'Delete me',
        provider: 'jira',
        event: 'issue_created',
        filters: {},
        prompt: 'Do it.',
      },
    });
    const uid = created.json().automation.uid as string;

    const removed = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/app/factories/${FACTORY_UID}/automations/${uid}`,
      headers: { cookie: admin },
    });
    expect(removed.statusCode).toBe(204);

    const list = await ctx.app.inject({
      method: 'GET',
      url: `/api/app/factories/${FACTORY_UID}/automations`,
      headers: { cookie: admin },
    });
    const names = list.json().automations.map((a: { name: string }) => a.name);
    expect(names).not.toContain('Delete me');
  });

  it('refuses to patch or delete an automation declared in the definition tree', async () => {
    const factoryId = (
      ctx.sqlite.prepare('select id from factories where uid = ?').get(FACTORY_UID) as {
        id: string;
      }
    ).id;
    ctx.sqlite
      .prepare(
        `insert into automations (id,uid,factory_id,name,provider,event,filters,prompt,enabled,source,created_at,updated_at)
         values ('auto_def','auto-def-uid',?,'From file','github','issue_created','{}','Do it.',1,'DEFINITION',?,?)`,
      )
      .run(factoryId, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');

    const patched = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/app/factories/${FACTORY_UID}/automations/auto-def-uid`,
      headers: { cookie: admin },
      payload: { prompt: 'Changed by hand.' },
    });
    expect(patched.statusCode).toBe(409);

    const removed = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/app/factories/${FACTORY_UID}/automations/auto-def-uid`,
      headers: { cookie: admin },
    });
    expect(removed.statusCode).toBe(409);

    // A rejected write must not have mutated the row.
    const row = ctx.sqlite
      .prepare('select prompt from automations where uid = ?')
      .get('auto-def-uid') as { prompt: string };
    expect(row.prompt).toBe('Do it.');
  });

  it('forbids a viewer from mutating', async () => {
    const create = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/factories/${FACTORY_UID}/automations`,
      headers: { cookie: viewer },
      payload: {
        name: 'Viewer attempt',
        provider: 'github',
        event: 'issues.opened',
        filters: {},
        prompt: 'nope',
      },
    });
    expect(create.statusCode).toBe(403);
  });

  it('allows a viewer to read', async () => {
    const response = await ctx.app.inject({
      method: 'GET',
      url: `/api/app/factories/${FACTORY_UID}/automations`,
      headers: { cookie: viewer },
    });
    expect(response.statusCode).toBe(200);
  });
});
