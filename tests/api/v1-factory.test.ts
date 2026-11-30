import { and, eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { compareDesc, decodeCursor, encodeCursor } from '../../src/server/routes/v1/envelope';
import { agents, factories, teams } from '../../src/db/schema';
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

async function createApiKey(
  ctx: TestContext,
  cookie: string,
  name = 'parity',
): Promise<{ id: string; key: string }> {
  const response = await ctx.app.inject({
    method: 'POST',
    url: '/api/app/api-keys',
    headers: { cookie },
    payload: { name },
  });
  expect(response.statusCode).toBe(201);
  return response.json() as { id: string; key: string };
}

function insertHiddenFactory(ctx: TestContext): void {
  const now = new Date().toISOString();
  ctx.db
    .insert(teams)
    .values({ id: 'team_hidden', name: 'Hidden Team', slug: 'hidden-team', createdAt: now })
    .run();
  ctx.db
    .insert(factories)
    .values({
      id: 'fac_hidden',
      uid: 'hidden-factory',
      teamId: 'team_hidden',
      name: 'Hidden',
      alias: 'hidden',
      createdAt: now,
      updatedAt: now,
    })
    .run();
}

describe('v1 factory surface', () => {
  it('lists exactly the factories the caller can see', async () => {
    const ctx = await setup();
    const cookie = await loginAs(ctx.app, 'lin@acme.dev');
    insertHiddenFactory(ctx);

    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/factory',
      headers: { cookie },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      data: Array<{ uid: string; role: string }>;
      next_cursor: string | null;
    };
    expect(body.next_cursor).toBeNull();
    // Assert the actual order, not a sorted copy: the list is (createdAt, id)
    // descending and the seed's createdAt values are what define it.
    const expected = ctx.db
      .select()
      .from(factories)
      .all()
      .filter((factory) => factory.uid !== 'hidden-factory')
      .sort(compareDesc)
      .map((factory) => factory.uid);
    expect(body.data.map((factory) => factory.uid)).toEqual(expected);
    expect(body.data.every((factory) => factory.role === 'EDITOR')).toBe(true);
    expect(body.data.some((factory) => factory.uid === 'hidden-factory')).toBe(false);
  });

  it('pages the factory list with a cursor instead of repeating a row', async () => {
    const ctx = await setup();
    const cookie = await loginAs(ctx.app, 'lin@acme.dev');

    const expected = ctx.db
      .select()
      .from(factories)
      .all()
      .filter((factory) => factory.uid !== 'hidden-factory')
      .sort(compareDesc)
      .map((factory) => factory.uid);
    expect(expected.length).toBeGreaterThanOrEqual(2);

    const first = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/factory?limit=1',
      headers: { cookie },
    });
    expect(first.statusCode).toBe(200);
    const page1 = first.json() as { data: Array<{ uid: string }>; next_cursor: string | null };
    expect(page1.data.map((factory) => factory.uid)).toEqual([expected[0]]);
    expect(page1.next_cursor).not.toBeNull();

    const second = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/factory?limit=1&cursor=${page1.next_cursor}`,
      headers: { cookie },
    });
    expect(second.statusCode).toBe(200);
    const page2 = second.json() as { data: Array<{ uid: string }> };
    expect(page2.data.map((factory) => factory.uid)).toEqual([expected[1]]);
  });

  it('returns 404 resource_not_found for a factory the caller cannot see', async () => {
    const ctx = await setup();
    const cookie = await loginAs(ctx.app, 'lin@acme.dev');
    insertHiddenFactory(ctx);

    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/factory/hidden-factory',
      headers: { cookie },
    });
    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ error: { code: 'resource_not_found' } });
  });

  it('returns identical bodies for a session cookie and a bearer API key', async () => {
    const ctx = await setup();
    const cookie = await loginAs(ctx.app, 'lin@acme.dev');
    const { key } = await createApiKey(ctx, cookie);

    for (const url of ['/api/v1/factory', '/api/v1/factory/demo-payments']) {
      const viaSession = await ctx.app.inject({ method: 'GET', url, headers: { cookie } });
      const viaKey = await ctx.app.inject({
        method: 'GET',
        url,
        headers: { authorization: `Bearer ${key}` },
      });
      expect(viaSession.statusCode).toBe(200);
      expect(viaKey.statusCode).toBe(200);
      expect(viaKey.body).toBe(viaSession.body);
    }
  });

  it('rejects a revoked API key with 401 authentication_required', async () => {
    const ctx = await setup();
    const cookie = await loginAs(ctx.app, 'lin@acme.dev');
    const { id, key } = await createApiKey(ctx, cookie);

    const revoke = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/app/api-keys/${id}`,
      headers: { cookie },
    });
    expect(revoke.statusCode).toBe(200);

    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/factory',
      headers: { authorization: `Bearer ${key}` },
    });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toMatchObject({ error: { code: 'authentication_required' } });
  });

  it('answers 400 invalid_request for a malformed cursor instead of ignoring it', async () => {
    const ctx = await setup();
    const cookie = await loginAs(ctx.app, 'lin@acme.dev');

    const malformed = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/factory?cursor=not-a-cursor',
      headers: { cookie },
    });
    expect(malformed.statusCode).toBe(400);
    expect(malformed.json()).toMatchObject({ error: { code: 'invalid_request' } });

    const firstPage = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/factory?limit=1',
      headers: { cookie },
    });
    const valid = (firstPage.json() as { next_cursor: string }).next_cursor;
    // A repeated key arrives as an array; if it were silently read as a string
    // this valid cursor would have returned 200.

    const repeated = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/factory?cursor=${valid}&cursor=${valid}`,
      headers: { cookie },
    });
    expect(repeated.statusCode).toBe(400);
    expect(repeated.json()).toMatchObject({ error: { code: 'invalid_request' } });

    const empty = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/factory?cursor=',
      headers: { cookie },
    });
    expect(empty.statusCode).toBe(400);
    expect(empty.json()).toMatchObject({ error: { code: 'invalid_request' } });

    const omitted = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/factory',
      headers: { cookie },
    });
    expect(omitted.statusCode).toBe(200);
    expect((omitted.json() as { data: unknown[] }).data).toHaveLength(3);
  });

  it('paginates pull requests by cursor without repeating a row', async () => {
    const ctx = await setup();
    const cookie = await loginAs(ctx.app, 'lin@acme.dev');

    const first = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/factory/demo-payments/pull-requests?limit=1',
      headers: { cookie },
    });
    expect(first.statusCode).toBe(200);
    const page1 = first.json() as {
      data: Array<Record<string, unknown>>;
      next_cursor: string | null;
    };
    expect(page1.data).toHaveLength(1);
    expect(page1.next_cursor).not.toBeNull();
    // A list row is a projection: no whole patch, body, or checks payload.
    const row = page1.data[0] ?? {};
    expect(row).not.toHaveProperty('diff');
    expect(row).not.toHaveProperty('body');
    expect(row).not.toHaveProperty('checks');
    expect(row).toHaveProperty('branch');
    expect(row).toHaveProperty('status');
    expect(row).toHaveProperty('createdAt');

    const second = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/factory/demo-payments/pull-requests?limit=1&cursor=${page1.next_cursor}`,
      headers: { cookie },
    });
    expect(second.statusCode).toBe(200);
    const page2 = second.json() as { data: Array<{ id: string }> };
    expect(page2.data).toHaveLength(1);
    expect(page2.data[0]?.id).not.toBe(page1.data[0]?.id);
  });

  it('canonicalizes a cursor with a UTC offset to the same page', async () => {
    const ctx = await setup();
    const cookie = await loginAs(ctx.app, 'lin@acme.dev');

    const first = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/factory/demo-payments/pull-requests?limit=2',
      headers: { cookie },
    });
    const page1 = first.json() as { next_cursor: string | null };
    if (!page1.next_cursor) throw new Error('expected a second page');

    const decoded = decodeCursor(page1.next_cursor);
    const offsetCursor = encodeCursor({
      createdAt: decoded.createdAt.replace('Z', '+00:00'),
      id: decoded.id,
    });

    const canonical = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/factory/demo-payments/pull-requests?limit=2&cursor=${page1.next_cursor}`,
      headers: { cookie },
    });
    const offset = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/factory/demo-payments/pull-requests?limit=2&cursor=${offsetCursor}`,
      headers: { cookie },
    });
    expect(offset.statusCode).toBe(200);
    expect(offset.json()).toEqual(canonical.json());
  });

  it('creates a work item and run, and refuses a viewer', async () => {
    const ctx = await setup();
    const cookie = await loginAs(ctx.app, 'lin@acme.dev');

    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/factory/demo-payments/runs',
      headers: { cookie },
      payload: { prompt: 'Add a health check endpoint' },
    });
    expect(created.statusCode).toBe(201);
    const body = created.json() as {
      run: { id: string; workItemId: string; stage: string };
      work_item_uid: string;
    };
    expect(body.run.stage).toBe('TRIAGE');
    expect(typeof body.work_item_uid).toBe('string');

    const task = await ctx.app.inject({
      method: 'GET',
      url: `/api/app/work-items/${body.work_item_uid}`,
      headers: { cookie },
    });
    expect(task.statusCode).toBe(200);

    const viewerCookie = await loginAs(ctx.app, 'vic@acme.dev');
    const forbidden = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/factory/demo-payments/runs',
      headers: { cookie: viewerCookie },
      payload: { prompt: 'Add a health check endpoint' },
    });
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.json()).toMatchObject({ error: { code: 'not_authorized' } });
  });

  it('ignores an unknown agent_uid by design and still starts at TRIAGE', async () => {
    const ctx = await setup();
    const cookie = await loginAs(ctx.app, 'lin@acme.dev');
    const implementer = ctx.db
      .select()
      .from(agents)
      .where(
        and(eq(agents.factoryId, 'fac_demo_payments'), eq(agents.agentType, 'IMPLEMENT')),
      )
      .get();
    if (!implementer) throw new Error('demo payments factory has no implementer agent');

    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/factory/demo-payments/runs',
      headers: { cookie },
      // The plan's old contract accepted `agent_uid`; the dispatcher must still
      // start at TRIAGE for a brand-new item with no approved spec.
      payload: { prompt: 'Implement the change', agent_uid: implementer.uid },
    });
    expect(created.statusCode).toBe(201);
    const body = created.json() as {
      run: { stage: string };
      work_item_uid: string;
    };
    expect(body.run.stage).toBe('TRIAGE');

    const detail = await ctx.app.inject({
      method: 'GET',
      url: `/api/app/work-items/${body.work_item_uid}`,
      headers: { cookie },
    });
    expect(detail.statusCode).toBe(200);
    const runs = (detail.json() as { runs: Array<{ stage: string }> }).runs;
    expect(runs.length).toBeGreaterThan(0);
    expect(runs.some((entry) => entry.stage === 'IMPLEMENT')).toBe(false);
  });
});
