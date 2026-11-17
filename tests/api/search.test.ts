import { describe, expect, it } from 'vitest';
import { closeApp, loginAs, makeApp } from './helpers';

describe('search', () => {
  it('searches visible factories, work items, and agents with hrefs', async () => {
    const ctx = await makeApp();
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');
    const item = await ctx.app.inject({
      method: 'POST', url: '/api/app/factories/demo-payments/work-items', headers: { cookie },
      payload: { title: 'Refund idempotency', prompt: 'Add keys.' },
    });
    expect(item.statusCode).toBe(201);

    const response = await ctx.app.inject({ method: 'GET', url: '/api/app/search?q=refund', headers: { cookie } });
    expect(response.statusCode).toBe(200);
    const results = response.json().results;
    expect(results.some((row: { type: string; title: string }) => row.type === 'work_item' && row.title === 'Refund idempotency')).toBe(true);
    expect(results.every((row: { href: string }) => row.href.startsWith('/'))).toBe(true);
    await closeApp(ctx);
  });

  it('rejects an empty query', async () => {
    const ctx = await makeApp();
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');
    const response = await ctx.app.inject({ method: 'GET', url: '/api/app/search?q=', headers: { cookie } });
    expect(response.statusCode).toBe(400);
    await closeApp(ctx);
  });
});
