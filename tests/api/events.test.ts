import { describe, expect, it } from 'vitest';
import { enqueueRun, finishRun } from '../../src/core/runs';
import { recordRunEvent } from '../../src/core/run-events';
import { createWorkItem } from '../../src/core/work-items';
import { closeApp, loginAs, makeApp } from './helpers';

async function readUntil(reader: ReadableStreamDefaultReader<Uint8Array>, needle: string): Promise<string> {
  const decoder = new TextDecoder();
  let buffer = '';
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const chunk = await reader.read();
    if (chunk.done) break;
    buffer += decoder.decode(chunk.value, { stream: true });
    if (buffer.includes(needle)) return buffer;
  }
  return buffer;
}

describe('SSE events', () => {
  it('rejects an unauthenticated stream', async () => {
    const ctx = await makeApp();
    const response = await ctx.app.inject({ method: 'GET', url: '/api/app/events' });
    expect(response.statusCode).toBe(401);
    await closeApp(ctx);
  });

  it('streams a created work item and replays the buffer', async () => {
    const ctx = await makeApp();
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');
    await ctx.app.listen({ port: 0, host: '127.0.0.1' });
    const address = ctx.app.server.address();
    if (!address || typeof address === 'string') throw new Error('no address');
    const url = `http://127.0.0.1:${address.port}/api/app/events`;
    const controller = new AbortController();
    const response = await fetch(url, { headers: { cookie }, signal: controller.signal });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    const reader = response.body!.getReader();

    await ctx.app.inject({
      method: 'POST',
      url: '/api/app/factories/demo-payments/work-items',
      headers: { cookie },
      payload: { title: 'Live item', prompt: 'Live prompt' },
    });
    const body = await readUntil(reader, 'work_item.created');
    expect(body).toContain('work_item.created');
    expect(body).toContain('demo-payments');

    controller.abort();
    await closeApp(ctx);
  });

  it('only delivers events for factories the caller can see', async () => {
    const ctx = await makeApp();
    const cookie = await loginAs(ctx.app, 'vic@acme.dev');
    await ctx.app.listen({ port: 0, host: '127.0.0.1' });
    const address = ctx.app.server.address();
    if (!address || typeof address === 'string') throw new Error('no address');
    const controller = new AbortController();
    const response = await fetch(`http://127.0.0.1:${address.port}/api/app/events?factory=demo-payments`, {
      headers: { cookie }, signal: controller.signal,
    });
    const reader = response.body!.getReader();
    ctx.events.publish({
      type: 'work_item.created', factoryId: 'fac_demo_docs', factoryUid: 'demo-docs', data: { title: 'docs' },
    });
    ctx.events.publish({
      type: 'work_item.created', factoryId: 'fac_demo_payments', factoryUid: 'demo-payments', data: { title: 'payments' },
    });
    const body = await readUntil(reader, 'payments');
    expect(body).toContain('payments');
    expect(body).not.toContain('"factoryUid":"demo-docs"');
    controller.abort();
    await closeApp(ctx);
  });
});

describe('run events over SSE', () => {
  async function openStream(ctx: Awaited<ReturnType<typeof makeApp>>, cookie: string, headers: Record<string, string> = {}) {
    await ctx.app.listen({ port: 0, host: '127.0.0.1' });
    const address = ctx.app.server.address();
    if (!address || typeof address === 'string') throw new Error('no address');
    const controller = new AbortController();
    const response = await fetch(`http://127.0.0.1:${address.port}/api/app/events`, {
      headers: { cookie, ...headers },
      signal: controller.signal,
    });
    expect(response.status).toBe(200);
    return { reader: response.body!.getReader(), controller };
  }

  function agentId(ctx: Awaited<ReturnType<typeof makeApp>>, factoryId: string, type: string): string {
    const row = ctx.sqlite
      .prepare('select id from agents where factory_id=? and agent_type=? limit 1')
      .get(factoryId, type) as { id: string } | undefined;
    if (!row) throw new Error(`no ${type} agent`);
    return row.id;
  }

  it('emits run.created, run.event, and run.updated in order', async () => {
    const ctx = await makeApp();
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');
    const { reader, controller } = await openStream(ctx, cookie);

    const item = createWorkItem(ctx.db, {
      factoryId: 'fac_demo_payments',
      requesterUserId: 'usr_ada',
      title: 'SSE run',
      prompt: 'stream it',
    });
    const run = enqueueRun(ctx.db, ctx.events, {
      factoryId: 'fac_demo_payments',
      workItemId: item.id,
      agentId: agentId(ctx, 'fac_demo_payments', 'IMPLEMENT'),
      stage: 'IMPLEMENT',
      title: 'Implement',
      prompt: item.prompt,
    });
    recordRunEvent(ctx.db, run.id, { type: 'log', title: 'Working' }, ctx.events);
    finishRun(ctx.db, ctx.events, run.id, { status: 'SUCCEEDED' });

    const body = await readUntil(reader, 'run.updated');
    const created = body.indexOf('run.created');
    const logged = body.indexOf('run.event');
    const updated = body.indexOf('run.updated');
    expect(created).toBeGreaterThanOrEqual(0);
    expect(logged).toBeGreaterThan(created);
    expect(updated).toBeGreaterThan(logged);

    controller.abort();
    await closeApp(ctx);
  });

  it('replays buffered run events after Last-Event-ID', async () => {
    const ctx = await makeApp();
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');
    const item = createWorkItem(ctx.db, {
      factoryId: 'fac_demo_payments',
      requesterUserId: 'usr_ada',
      title: 'Replay',
      prompt: 'replay it',
    });
    const run = enqueueRun(ctx.db, ctx.events, {
      factoryId: 'fac_demo_payments',
      workItemId: item.id,
      agentId: agentId(ctx, 'fac_demo_payments', 'IMPLEMENT'),
      stage: 'IMPLEMENT',
      title: 'Implement',
      prompt: item.prompt,
    });
    const before = ctx.events.lastSeq;
    recordRunEvent(ctx.db, run.id, { type: 'log', title: 'After the mark' }, ctx.events);

    const { reader, controller } = await openStream(ctx, cookie, {
      'last-event-id': String(before),
    });
    const body = await readUntil(reader, 'run.event');
    expect(body).toContain('run.event');
    expect(body).not.toContain('run.created');
    controller.abort();
    await closeApp(ctx);
  });

  it('does not deliver a run event for a factory the caller cannot see', async () => {
    const ctx = await makeApp();
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');
    ctx.sqlite
      .prepare('delete from factory_members where factory_id=? and user_id=?')
      .run('fac_demo_docs', 'usr_ada');
    ctx.sqlite
      .prepare(
        'delete from team_memberships where user_id=? and team_id=(select team_id from factories where id=?)',
      )
      .run('usr_ada', 'fac_demo_docs');
    const { reader, controller } = await openStream(ctx, cookie);

    const item = createWorkItem(ctx.db, {
      factoryId: 'fac_demo_docs',
      requesterUserId: 'usr_ada',
      title: 'Hidden',
      prompt: 'hidden',
    });
    const run = enqueueRun(ctx.db, ctx.events, {
      factoryId: 'fac_demo_docs',
      workItemId: item.id,
      agentId: agentId(ctx, 'fac_demo_docs', 'REVIEW'),
      stage: 'REVIEW',
      title: 'Review',
      prompt: item.prompt,
    });
    recordRunEvent(ctx.db, run.id, { type: 'log', title: 'Hidden work' }, ctx.events);

    // A visible event follows, so the assertion cannot pass just by arriving first.
    ctx.events.publish({
      type: 'work_item.updated',
      factoryId: 'fac_demo_payments',
      factoryUid: 'demo-payments',
      data: { marker: 'visible-after-hidden' },
    });
    const body = await readUntil(reader, 'visible-after-hidden');
    expect(body).not.toContain('demo-docs');
    controller.abort();
    await closeApp(ctx);
  });
});
