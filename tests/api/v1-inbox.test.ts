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
    const body = response.json() as { data: Array<{ id: string; userId: string }> };
    // The envelope is exactly `{ data }`; a cursor is not part of this list.
    expect(Object.keys(body)).toEqual(['data']);
    expect(body.data.every((item) => item.userId === 'usr_sam')).toBe(true);
    expect(body.data.map((item) => item.id)).toContain(mine.id);
    expect(body.data.map((item) => item.id)).not.toContain(theirs.id);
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
