import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { attentionItems, auditLog } from '../../src/db/schema';
import { createAttention } from '../../src/core/attention';
import { createWorkItem } from '../../src/core/work-items';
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
    title: 'Attention item',
    prompt: 'Needs a human',
  });
  return createAttention(ctx.db, ctx.events, {
    userId,
    workItemId: item.id,
    kind,
  });
}

describe('attention routes', () => {
  it("lists only the caller's own attention items", async () => {
    const mine = seedAttention('usr_sam');
    const theirs = seedAttention('usr_lin');
    const cookie = await loginAs(ctx.app, 'sam@acme.dev');
    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/app/attention',
      headers: { cookie },
    });
    expect(response.statusCode).toBe(200);
    const items = (response.json() as { attention: { id: string; userId: string }[] }).attention;
    // The demo seed already gives usr_sam attention items, so assert the
    // scoping contract rather than an exact list.
    expect(items.every((item) => item.userId === 'usr_sam')).toBe(true);
    expect(items.map((item) => item.id)).toContain(mine.id);
    expect(items.map((item) => item.id)).not.toContain(theirs.id);
  });

  it('filters by status', async () => {
    const open = seedAttention('usr_sam');
    const resolved = seedAttention('usr_sam', 'FAILED');
    const cookie = await loginAs(ctx.app, 'sam@acme.dev');
    await ctx.app.inject({
      method: 'POST',
      url: `/api/app/attention/${resolved.id}/resolve`,
      headers: { cookie },
    });
    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/app/attention?status=OPEN',
      headers: { cookie },
    });
    expect(response.statusCode).toBe(200);
    const items = (response.json() as { attention: { id: string; status: string }[] }).attention;
    expect(items.every((item) => item.status === 'OPEN')).toBe(true);
    expect(items.map((item) => item.id)).toContain(open.id);
    expect(items.map((item) => item.id)).not.toContain(resolved.id);
  });

  it('hides an item whose factory the caller can no longer see', async () => {
    // Ownership alone must not outlive factory access, or the inbox keeps
    // leaking titles from a factory the user was removed from.
    const item = seedAttention('usr_sam');
    const cookie = await loginAs(ctx.app, 'sam@acme.dev');
    ctx.sqlite
      .prepare("delete from factory_members where user_id='usr_sam' and factory_id=?")
      .run(PAYMENTS);
    ctx.sqlite
      .prepare("delete from team_memberships where user_id='usr_sam'")
      .run();
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/attention/${item.id}/resolve`,
      headers: { cookie },
    });
    expect(response.statusCode).toBe(404);
    const row = ctx.db.select().from(attentionItems).where(eq(attentionItems.id, item.id)).get()!;
    expect(row.status).toBe('OPEN');
    const list = await ctx.app.inject({
      method: 'GET',
      url: '/api/app/attention',
      headers: { cookie },
    });
    const ids = (list.json() as { attention: { id: string }[] }).attention.map((row) => row.id);
    expect(ids).not.toContain(item.id);
  });

  it('resolves an item and undoes the resolution', async () => {
    const item = seedAttention('usr_sam');
    const cookie = await loginAs(ctx.app, 'sam@acme.dev');
    const resolved = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/attention/${item.id}/resolve`,
      headers: { cookie },
    });
    expect(resolved.statusCode).toBe(200);
    expect((resolved.json() as { attention: { status: string } }).attention.status).toBe('RESOLVED');
    const undone = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/attention/${item.id}/undo`,
      headers: { cookie },
    });
    expect(undone.statusCode).toBe(200);
    expect((undone.json() as { attention: { status: string } }).attention.status).toBe('OPEN');
  });

  it('records the caller on resolve and undo', async () => {
    const item = seedAttention('usr_sam');
    const cookie = await loginAs(ctx.app, 'sam@acme.dev');
    await ctx.app.inject({
      method: 'POST',
      url: `/api/app/attention/${item.id}/resolve`,
      headers: { cookie },
    });
    await ctx.app.inject({
      method: 'POST',
      url: `/api/app/attention/${item.id}/undo`,
      headers: { cookie },
    });
    const actors = new Map(
      ctx.db
        .select()
        .from(auditLog)
        .where(eq(auditLog.subjectId, item.id))
        .all()
        .filter((row) => row.action === 'attention.resolved' || row.action === 'attention.reopened')
        .map((row) => [row.action, row.actorUserId]),
    );
    expect(actors.get('attention.resolved')).toBe('usr_sam');
    expect(actors.get('attention.reopened')).toBe('usr_sam');
  });

  it("returns 404 for another user's attention item", async () => {
    const item = seedAttention('usr_lin');
    const cookie = await loginAs(ctx.app, 'sam@acme.dev');
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/attention/${item.id}/resolve`,
      headers: { cookie },
    });
    expect(response.statusCode).toBe(404);
  });

  it('forbids an unauthenticated caller', async () => {
    const response = await ctx.app.inject({ method: 'GET', url: '/api/app/attention' });
    expect(response.statusCode).toBe(401);
  });
});
