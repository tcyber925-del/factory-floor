import { describe, expect, it } from 'vitest';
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
