import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAttention } from '../../src/core/attention';
import { createWorkItem } from '../../src/core/work-items';
import { attentionItems, auditLog } from '../../src/db/schema';
import { closeApp, loginAs, makeApp, type TestContext } from './helpers';

const PAYMENTS = 'fac_demo_payments';

let ctx: TestContext;

beforeEach(async () => {
  ctx = await makeApp();
});

afterEach(async () => {
  await closeApp(ctx);
});

function seedAttention(userId = 'usr_sam', kind: 'SPEC_REVIEW' | 'FAILED' = 'SPEC_REVIEW') {
  const item = createWorkItem(ctx.db, {
    factoryId: PAYMENTS,
    requesterUserId: userId,
    title: 'Inbox item',
    prompt: 'Needs a human',
  });
  return createAttention(ctx.db, ctx.events, {
    userId,
    workItemId: item.id,
    kind,
  });
}

describe('v1 factory inbox', () => {
  it('returns only the caller items in a data envelope', async () => {
    const mine = seedAttention('usr_sam');
    const theirs = seedAttention('usr_lin');
    const cookie = await loginAs(ctx.app, 'sam@acme.dev');

    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/factory-inbox',
      headers: { cookie },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      data: Array<{ id: string; userId: string }>;
      next_cursor: string | null;
    };
    expect(Object.keys(body).sort()).toEqual(['data', 'next_cursor']);
    expect(body.next_cursor).toBeNull();
    expect(body.data.every((item) => item.userId === 'usr_sam')).toBe(true);
    expect(body.data.map((item) => item.id)).toContain(mine.id);
    expect(body.data.map((item) => item.id)).not.toContain(theirs.id);
  });

  it('pages the inbox with a cursor instead of repeating a row', async () => {
    seedAttention('usr_sam');
    seedAttention('usr_sam', 'FAILED');
    const cookie = await loginAs(ctx.app, 'sam@acme.dev');

    const first = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/factory-inbox?limit=1',
      headers: { cookie },
    });
    expect(first.statusCode).toBe(200);
    const page1 = first.json() as {
      data: Array<{ id: string; userId: string }>;
      next_cursor: string | null;
    };
    expect(page1.data).toHaveLength(1);
    expect(page1.next_cursor).not.toBeNull();

    const second = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/factory-inbox?limit=1&cursor=${page1.next_cursor}`,
      headers: { cookie },
    });
    expect(second.statusCode).toBe(200);
    const page2 = second.json() as {
      data: Array<{ id: string; userId: string }>;
      next_cursor: string | null;
    };
    expect(page2.data).toHaveLength(1);
    expect(page2.data[0]?.id).not.toBe(page1.data[0]?.id);
    expect(page2.data.every((item) => item.userId === 'usr_sam')).toBe(true);
  });

  it('walks every page to the end without gaps or duplicates', async () => {
    for (let index = 0; index < 5; index += 1) seedAttention('usr_sam');
    const cookie = await loginAs(ctx.app, 'sam@acme.dev');
    // Compute the expected order from SQLite itself so the test does not lean
    // on the same comparator the route uses.
    const expected = (
      ctx.sqlite
        .prepare('select id from attention_items where user_id = ? order by created_at desc, id desc')
        .all('usr_sam') as Array<{ id: string }>
    ).map((row) => row.id);

    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const url: string = cursor
        ? `/api/v1/factory-inbox?limit=2&cursor=${cursor}`
        : '/api/v1/factory-inbox?limit=2';
      const response = await ctx.app.inject({ method: 'GET', url, headers: { cookie } });
      expect(response.statusCode).toBe(200);
      const page = response.json() as {
        data: Array<{ id: string }>;
        next_cursor: string | null;
      };
      seen.push(...page.data.map((item) => item.id));
      cursor = page.next_cursor;
    } while (cursor);

    expect(seen).toEqual(expected);
    expect(new Set(seen).size).toBe(seen.length);
  });

  it('excludes an item whose work item sits in a factory the caller cannot open', async () => {
    const now = new Date().toISOString();
    ctx.sqlite
      .prepare(
        "insert into teams (id, name, slug, created_at) values ('team_hidden_inbox', 'Hidden', 'hidden-inbox', ?)",
      )
      .run(now);
    ctx.sqlite
      .prepare(
        `insert into factories (id, uid, team_id, name, alias, created_at, updated_at)
         values ('fac_hidden_inbox', 'hidden-inbox', 'team_hidden_inbox', 'Hidden', 'hidden-inbox', ?, ?)`,
      )
      .run(now, now);
    const hiddenItem = createWorkItem(ctx.db, {
      factoryId: 'fac_hidden_inbox',
      requesterUserId: 'usr_sam',
      title: 'Hidden item',
      prompt: 'In a factory sam cannot open.',
    });
    const hidden = createAttention(ctx.db, ctx.events, {
      userId: 'usr_sam',
      workItemId: hiddenItem.id,
      kind: 'SPEC_REVIEW',
    });
    const visible = seedAttention('usr_sam');
    const cookie = await loginAs(ctx.app, 'sam@acme.dev');

    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/factory-inbox?limit=100',
      headers: { cookie },
    });
    expect(response.statusCode).toBe(200);
    const ids = (response.json() as { data: Array<{ id: string }> }).data.map((item) => item.id);
    expect(ids).toContain(visible.id);
    expect(ids).not.toContain(hidden.id);
  });

  it('keeps the status filter while paging', async () => {
    const open = seedAttention('usr_sam');
    const resolved = seedAttention('usr_sam', 'FAILED');
    const cookie = await loginAs(ctx.app, 'sam@acme.dev');
    await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/factory-inbox/notifications/read',
      headers: { cookie },
      payload: { ids: [resolved.id] },
    });

    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/factory-inbox?status=OPEN&limit=100',
      headers: { cookie },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as { data: Array<{ id: string; status: string }> };
    expect(body.data.every((item) => item.status === 'OPEN')).toBe(true);
    expect(body.data.map((item) => item.id)).toContain(open.id);
    expect(body.data.map((item) => item.id)).not.toContain(resolved.id);
  });

  it('answers 400 invalid_request for a malformed inbox cursor', async () => {
    const cookie = await loginAs(ctx.app, 'sam@acme.dev');
    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/factory-inbox?cursor=not-a-cursor',
      headers: { cookie },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ error: { code: 'invalid_request' } });
  });

  it('marks two notifications read in one call', async () => {
    const first = seedAttention('usr_sam');
    const second = seedAttention('usr_sam', 'FAILED');
    const cookie = await loginAs(ctx.app, 'sam@acme.dev');

    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/factory-inbox/notifications/read',
      headers: { cookie },
      payload: { ids: [first.id, second.id] },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as { data: Array<{ id: string; status: string }> };
    expect(body.data).toHaveLength(2);
    expect(body.data.every((item) => item.status === 'RESOLVED')).toBe(true);

    for (const id of [first.id, second.id]) {
      const row = ctx.db.select().from(attentionItems).where(eq(attentionItems.id, id)).get();
      expect(row?.status).toBe('RESOLVED');
      expect(row?.resolvedAt).not.toBeNull();
    }

    const actions = ctx.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'attention.resolved'))
      .all()
      .filter((row) => row.subjectId === first.id || row.subjectId === second.id);
    expect(actions).toHaveLength(2);
    expect(actions.every((row) => row.actorUserId === 'usr_sam')).toBe(true);
  });

  it('answers 404 and marks nothing when an id belongs to another user', async () => {
    const mine = seedAttention('usr_sam');
    const theirs = seedAttention('usr_lin');
    const cookie = await loginAs(ctx.app, 'sam@acme.dev');

    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/factory-inbox/notifications/read',
      headers: { cookie },
      payload: { ids: [mine.id, theirs.id] },
    });
    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ error: { code: 'resource_not_found' } });

    // The batch is all-or-nothing: the caller's own id must not be marked when
    // a later id is not theirs.
    const mineRow = ctx.db
      .select()
      .from(attentionItems)
      .where(eq(attentionItems.id, mine.id))
      .get();
    const theirsRow = ctx.db
      .select()
      .from(attentionItems)
      .where(eq(attentionItems.id, theirs.id))
      .get();
    expect(mineRow?.status).toBe('OPEN');
    expect(theirsRow?.status).toBe('OPEN');
  });

  it('marks a notification unread again', async () => {
    const item = seedAttention('usr_sam');
    const cookie = await loginAs(ctx.app, 'sam@acme.dev');

    const read = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/factory-inbox/notifications/read',
      headers: { cookie },
      payload: { ids: [item.id] },
    });
    expect(read.statusCode).toBe(200);

    const unread = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/factory-inbox/notifications/unread',
      headers: { cookie },
      payload: { ids: [item.id] },
    });
    expect(unread.statusCode).toBe(200);
    expect((unread.json() as { data: Array<{ status: string }> }).data[0]?.status).toBe('OPEN');
    const row = ctx.db
      .select()
      .from(attentionItems)
      .where(eq(attentionItems.id, item.id))
      .get();
    expect(row?.status).toBe('OPEN');
    expect(row?.resolvedAt).toBeNull();
  });

  it('answers 400 invalid_request when no ids are supplied', async () => {
    const cookie = await loginAs(ctx.app, 'sam@acme.dev');

    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/factory-inbox/notifications/read',
      headers: { cookie },
      payload: {},
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ error: { code: 'invalid_request' } });
  });
});
