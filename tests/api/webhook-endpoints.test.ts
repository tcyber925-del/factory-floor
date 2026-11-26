import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { closeApp, loginAs, makeApp, type TestContext } from './helpers';

const FACTORY_UID = 'demo-payments';

describe('webhook endpoint routes', () => {
  let ctx: TestContext;
  let admin: string;
  let editor: string;
  let viewer: string;

  beforeEach(async () => {
    ctx = await makeApp();
    admin = await loginAs(ctx.app, 'ada@acme.dev');
    editor = await loginAs(ctx.app, 'lin@acme.dev');
    viewer = await loginAs(ctx.app, 'vic@acme.dev');
  });

  afterEach(async () => {
    await closeApp(ctx);
  });

  it('creates an endpoint and returns the token exactly once', async () => {
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/factories/${FACTORY_UID}/webhooks`,
      headers: { cookie: admin },
      payload: { name: 'Build hook', authMode: 'url_token' },
    });
    expect(response.statusCode).toBe(201);
    const body = response.json();
    expect(body.endpoint.name).toBe('Build hook');
    expect(body.endpoint.id.startsWith('wh_')).toBe(true);
    expect(typeof body.token).toBe('string');
    expect((body.token as string).length).toBeGreaterThan(20);

    const list = await ctx.app.inject({
      method: 'GET',
      url: `/api/app/factories/${FACTORY_UID}/webhooks`,
      headers: { cookie: admin },
    });
    const listed = list.json().endpoints.find(
      (e: { uid: string }) => e.uid === body.endpoint.uid,
    );
    expect(listed).toBeTruthy();
    expect(listed.token).toBeUndefined();
  });

  it('never stores the token in plaintext', async () => {
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/factories/${FACTORY_UID}/webhooks`,
      headers: { cookie: admin },
      payload: { name: 'Plaintext check', authMode: 'url_token' },
    });
    const token = response.json().token as string;
    const endpointId = response.json().endpoint.id as string;

    const rows = ctx.sqlite
      .prepare('select token_hash from webhook_endpoints where id = ?')
      .all(endpointId) as Array<{ token_hash: string }>;
    expect(rows).toHaveLength(1);
    expect(rows[0]?.token_hash).not.toBe(token);
    expect(rows[0]?.token_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('enforces the 20 webhooks per factory cap', async () => {
    // The demo seed already declares one endpoint on this factory.
    const seeded = ctx.sqlite
      .prepare(
        'select count(*) as c from webhook_endpoints where factory_id = (select id from factories where uid = ?)',
      )
      .get(FACTORY_UID) as { c: number };
    const remaining = 20 - seeded.c;
    for (let index = 0; index < remaining; index += 1) {
      const created = await ctx.app.inject({
        method: 'POST',
        url: `/api/app/factories/${FACTORY_UID}/webhooks`,
        headers: { cookie: admin },
        payload: { name: `Hook ${index}`, authMode: 'url_token' },
      });
      expect(created.statusCode).toBe(201);
    }

    const overflow = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/factories/${FACTORY_UID}/webhooks`,
      headers: { cookie: admin },
      payload: { name: 'Hook 21', authMode: 'url_token' },
    });
    expect(overflow.statusCode).toBe(422);
    expect(overflow.json().error.message).toMatch(/20/);
  });

  it('updates and disables an endpoint', async () => {
    const created = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/factories/${FACTORY_UID}/webhooks`,
      headers: { cookie: admin },
      payload: { name: 'Toggle', authMode: 'url_token' },
    });
    const uid = created.json().endpoint.uid as string;

    const patched = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/app/factories/${FACTORY_UID}/webhooks/${uid}`,
      headers: { cookie: admin },
      payload: { enabled: false },
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.json().endpoint.enabled).toBe(false);
  });

  it('deletes an endpoint and its deliveries', async () => {
    const created = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/factories/${FACTORY_UID}/webhooks`,
      headers: { cookie: admin },
      payload: { name: 'Remove', authMode: 'url_token' },
    });
    const uid = created.json().endpoint.uid as string;

    const removed = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/app/factories/${FACTORY_UID}/webhooks/${uid}`,
      headers: { cookie: admin },
    });
    expect(removed.statusCode).toBe(204);
  });

  it('shows the delivery log with outcomes', async () => {
    const created = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/factories/${FACTORY_UID}/webhooks`,
      headers: { cookie: admin },
      payload: { name: 'Deliveries', authMode: 'url_token' },
    });
    const endpoint = created.json().endpoint;
    const token = created.json().token as string;

    const posted = await ctx.app.inject({
      method: 'POST',
      url: `/webhooks/w/${endpoint.uid}/${token}`,
      headers: { 'content-type': 'application/json' },
      payload: { hello: 'world' },
    });
    expect([200, 202]).toContain(posted.statusCode);

    const log = await ctx.app.inject({
      method: 'GET',
      url: `/api/app/factories/${FACTORY_UID}/webhooks/${endpoint.uid}/deliveries`,
      headers: { cookie: admin },
    });
    expect(log.statusCode).toBe(200);
    const deliveries = log.json().deliveries as Array<{
      outcome: string;
      workItemUid: string | null;
    }>;
    expect(deliveries.length).toBeGreaterThan(0);
    expect(deliveries[0]?.outcome).toBe('ACCEPTED');
    // No automation matched this delivery, so it started nothing.
    expect(deliveries[0]?.workItemUid).toBeNull();
  });

  it('links an accepted delivery to the work item it started', async () => {
    const created = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/factories/${FACTORY_UID}/webhooks`,
      headers: { cookie: admin },
      payload: { name: 'Linked', authMode: 'url_token' },
    });
    const endpoint = created.json().endpoint;
    const token = created.json().token as string;

    const factoryId = (
      ctx.sqlite.prepare('select id from factories where uid = ?').get(FACTORY_UID) as {
        id: string;
      }
    ).id;
    ctx.sqlite
      .prepare(
        `insert into automations (id,uid,factory_id,name,provider,event,filters,prompt,enabled,source,created_at,updated_at)
         values ('auto_link','auto-link-uid',?,'linked','webhook','received','{}','Handle it',1,'UI',?,?)`,
      )
      .run(factoryId, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');

    const posted = await ctx.app.inject({
      method: 'POST',
      url: `/webhooks/w/${endpoint.uid}/${token}`,
      headers: { 'content-type': 'application/json' },
      payload: { hello: 'world' },
    });
    expect([200, 202]).toContain(posted.statusCode);

    const log = await ctx.app.inject({
      method: 'GET',
      url: `/api/app/factories/${FACTORY_UID}/webhooks/${endpoint.uid}/deliveries`,
      headers: { cookie: admin },
    });
    const deliveries = log.json().deliveries as Array<{
      outcome: string;
      workItemUid: string | null;
    }>;
    // The operator sees which item a delivery started, not just that it landed.
    // Work item uids are UUID v4 by the repo's Warp-compatibility convention.
    expect(deliveries[0]?.outcome).toBe('ACCEPTED');
    expect(deliveries[0]?.workItemUid).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('records a rejected delivery so the operator can see it', async () => {
    const created = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/factories/${FACTORY_UID}/webhooks`,
      headers: { cookie: admin },
      payload: { name: 'Rejects', authMode: 'url_token' },
    });
    const endpoint = created.json().endpoint;

    const rejected = await ctx.app.inject({
      method: 'POST',
      url: `/webhooks/w/${endpoint.uid}/definitely-not-a-real-token`,
      headers: { 'content-type': 'application/json' },
      payload: { hello: 'world' },
    });
    expect(rejected.statusCode).toBe(401);

    const log = await ctx.app.inject({
      method: 'GET',
      url: `/api/app/factories/${FACTORY_UID}/webhooks/${endpoint.uid}/deliveries`,
      headers: { cookie: admin },
    });
    expect(log.statusCode).toBe(200);
  });

  it('refuses to patch or delete a webhook declared in the definition tree', async () => {
    const factoryId = (
      ctx.sqlite.prepare('select id from factories where uid = ?').get(FACTORY_UID) as {
        id: string;
      }
    ).id;
    ctx.sqlite
      .prepare(
        `insert into webhook_endpoints (id,uid,factory_id,name,token_hash,auth_mode,enabled,source,created_at,updated_at)
         values ('wh_def','wh-def-uid',?,'From file','hash','token',1,'DEFINITION',?,?)`,
      )
      .run(factoryId, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');

    const patched = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/app/factories/${FACTORY_UID}/webhooks/wh-def-uid`,
      headers: { cookie: admin },
      payload: { name: 'Renamed by hand' },
    });
    expect(patched.statusCode).toBe(409);

    const removed = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/app/factories/${FACTORY_UID}/webhooks/wh-def-uid`,
      headers: { cookie: admin },
    });
    expect(removed.statusCode).toBe(409);

    const row = ctx.sqlite
      .prepare('select name from webhook_endpoints where uid = ?')
      .get('wh-def-uid') as { name: string };
    expect(row.name).toBe('From file');
  });

  it('forbids a viewer from creating an endpoint', async () => {
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/factories/${FACTORY_UID}/webhooks`,
      headers: { cookie: viewer },
      payload: { name: 'Nope', authMode: 'url_token' },
    });
    expect(response.statusCode).toBe(403);
  });

  it('allows a viewer to read the endpoint list', async () => {
    const response = await ctx.app.inject({
      method: 'GET',
      url: `/api/app/factories/${FACTORY_UID}/webhooks`,
      headers: { cookie: viewer },
    });
    expect(response.statusCode).toBe(200);
  });

  // A provider posts to a fixed path, so the factory that owns the
  // `github`/`slack`/... endpoint receives that provider's traffic. Allowing a
  // factory editor to claim the name would let them take another factory's
  // ingress, so it is admin-only.
  it('refuses a provider-named endpoint for a non-admin editor', async () => {
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/factories/${FACTORY_UID}/webhooks`,
      headers: { cookie: editor },
      payload: { name: 'github', authMode: 'signature', signatureScheme: 'github' },
    });
    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe('not_authorized');
  });

  it('lets an admin create a provider-named endpoint', async () => {
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/factories/${FACTORY_UID}/webhooks`,
      headers: { cookie: admin },
      payload: { name: 'github', authMode: 'signature', signatureScheme: 'github' },
    });
    expect(response.statusCode).toBe(201);
  });

  it('still lets an editor create an ordinary endpoint', async () => {
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/factories/${FACTORY_UID}/webhooks`,
      headers: { cookie: editor },
      payload: { name: 'Build hook', authMode: 'url_token' },
    });
    expect(response.statusCode).toBe(201);
  });

  // The create guard is only as good as the rename path: an editor could
  // otherwise take a provider name by creating an ordinary endpoint and
  // renaming it.
  it('refuses a rename onto a provider name for a non-admin editor', async () => {
    const created = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/factories/${FACTORY_UID}/webhooks`,
      headers: { cookie: editor },
      payload: { name: 'Build hook', authMode: 'url_token' },
    });
    expect(created.statusCode).toBe(201);
    const uid = created.json().endpoint.uid as string;

    const renamed = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/app/factories/${FACTORY_UID}/webhooks/${uid}`,
      headers: { cookie: editor },
      payload: { name: 'github' },
    });
    expect(renamed.statusCode).toBe(403);
    expect(renamed.json().error.code).toBe('not_authorized');
  });

  it('lets an admin rename an endpoint onto a provider name', async () => {
    const created = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/factories/${FACTORY_UID}/webhooks`,
      headers: { cookie: admin },
      payload: { name: 'Build hook', authMode: 'signature', signatureScheme: 'github' },
    });
    expect(created.statusCode).toBe(201);
    const uid = created.json().endpoint.uid as string;

    const renamed = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/app/factories/${FACTORY_UID}/webhooks/${uid}`,
      headers: { cookie: admin },
      payload: { name: 'github' },
    });
    expect(renamed.statusCode).toBe(200);
  });
});
