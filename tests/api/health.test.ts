import { afterEach, describe, expect, it } from 'vitest';
import { closeApp, loginAs, makeApp, type TestContext } from './helpers';

const apps: TestContext[] = [];

afterEach(async () => {
  while (apps.length) {
    const ctx = apps.pop();
    if (ctx) await closeApp(ctx);
  }
});

describe('health and security', () => {
  it('reports database and worker health', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const response = await ctx.app.inject({ method: 'GET', url: '/api/health' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      status: 'ok',
      db: 'ok',
      worker: 'idle',
      scheduler: 'idle',
      demoMode: true,
    });
  });

  it('returns the error envelope for unknown routes', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const response = await ctx.app.inject({ method: 'GET', url: '/api/nope' });
    expect(response.statusCode).toBe(404);
    expect(response.json().error.code).toBe('resource_not_found');
  });

  it('reports a malformed payload as a client error in the error envelope', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/login',
      headers: { 'content-type': 'application/json' },
      payload: '{not json',
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('invalid_request');
  });

  it('rejects a cookie mutation from a foreign origin without deleting the session', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');
    const blocked = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/logout',
      headers: { cookie, origin: 'https://evil.example' },
    });
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().error.code).toBe('not_authorized');

    const me = await ctx.app.inject({
      method: 'GET',
      url: '/api/app/me',
      headers: { cookie },
    });
    expect(me.statusCode).toBe(200);
  });
});
