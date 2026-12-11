import { afterEach, describe, expect, it } from 'vitest';
import { auditLog, sessions } from '../../src/db/schema';
import { closeApp, loginAs, makeApp, type TestContext } from './helpers';

const apps: TestContext[] = [];

afterEach(async () => {
  while (apps.length) {
    const ctx = apps.pop();
    if (ctx) await closeApp(ctx);
  }
});

describe('auth API', () => {
  it('logs in with a demo user and returns the current user', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');

    const me = await ctx.app.inject({
      method: 'GET',
      url: '/api/app/me',
      headers: { cookie },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json().user).toMatchObject({
      email: 'ada@acme.dev',
      actorType: 'USER',
      isAgent: false,
    });
    expect(me.json().user.roles).toContain('ADMIN');
    expect(me.json().user.isSynthetic).toBe(true);
    // Demo mode is explicit, so the seeded user can exercise the gates.
    expect(me.json().capabilities).toEqual({
      approveSpec: true,
      merge: true,
      answer: true,
      cancel: true,
    });

    const actions = ctx.db.select().from(auditLog).all().map((row) => row.action);
    expect(actions).toContain('auth.login');
    expect(ctx.db.select().from(sessions).all()).toHaveLength(1);
  });

  it('reports no gate capabilities to a synthetic user in live mode', async () => {
    const ctx = await makeApp({ demoMode: false });
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');

    const me = await ctx.app.inject({
      method: 'GET',
      url: '/api/app/me',
      headers: { cookie },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json().user.isSynthetic).toBe(true);
    expect(me.json().capabilities).toEqual({
      approveSpec: false,
      merge: false,
      answer: false,
      cancel: false,
    });
  });

  it('rejects invalid credentials and missing sessions', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const bad = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/login',
      payload: { email: 'ada@acme.dev', password: 'wrong' },
    });
    expect(bad.statusCode).toBe(401);
    expect(bad.json().error.code).toBe('authentication_required');

    const me = await ctx.app.inject({ method: 'GET', url: '/api/app/me' });
    expect(me.statusCode).toBe(401);
    expect(me.json().error.code).toBe('authentication_required');
  });

  it('rate limits the sixth failed login in a minute', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    for (let index = 0; index < 5; index += 1) {
      const response = await ctx.app.inject({
        method: 'POST',
        url: '/api/app/login',
        payload: { email: 'ada@acme.dev', password: 'wrong' },
      });
      expect(response.statusCode).toBe(401);
    }

    const blocked = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/login',
      payload: { email: 'ada@acme.dev', password: 'wrong' },
    });
    expect(blocked.statusCode).toBe(429);
    expect(blocked.headers['retry-after']).toBeDefined();
    expect(blocked.json().error.message).toMatch(/too many/i);
  });

  it('rate limits failed logins that spoof the forwarded address', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    for (let index = 0; index < 5; index += 1) {
      const response = await ctx.app.inject({
        method: 'POST',
        url: '/api/app/login',
        headers: { 'x-forwarded-for': `10.0.0.${index + 1}` },
        payload: { email: 'ada@acme.dev', password: 'wrong' },
      });
      expect(response.statusCode).toBe(401);
    }

    const blocked = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/login',
      headers: { 'x-forwarded-for': '10.0.0.6' },
      payload: { email: 'ada@acme.dev', password: 'wrong' },
    });
    expect(blocked.statusCode).toBe(429);
    expect(blocked.headers['retry-after']).toBeDefined();
  });

  it('creates, authenticates, and revokes an agent API key', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');

    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/api-keys',
      headers: { cookie },
      payload: { name: 'ci-agent', actorType: 'AGENT' },
    });
    expect(created.statusCode).toBe(201);
    const body = created.json() as { id: string; key: string };
    expect(body.key).toMatch(/^wf_/);

    const me = await ctx.app.inject({
      method: 'GET',
      url: '/api/app/me',
      headers: { authorization: `Bearer ${body.key}` },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json().user).toMatchObject({
      email: 'ada@acme.dev',
      actorType: 'AGENT',
      isAgent: true,
    });

    const revoked = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/app/api-keys/${body.id}`,
      headers: { cookie },
    });
    expect(revoked.statusCode).toBe(200);

    const rejected = await ctx.app.inject({
      method: 'GET',
      url: '/api/app/me',
      headers: { authorization: `Bearer ${body.key}` },
    });
    expect(rejected.statusCode).toBe(401);

    const actions = ctx.db.select().from(auditLog).all().map((row) => row.action);
    expect(actions).toEqual(expect.arrayContaining(['api_key.create', 'api_key.revoke']));
  });

  it('revokes the session on logout', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');

    const logout = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/logout',
      headers: { cookie },
    });
    expect(logout.statusCode).toBe(200);

    const me = await ctx.app.inject({
      method: 'GET',
      url: '/api/app/me',
      headers: { cookie },
    });
    expect(me.statusCode).toBe(401);

    const actions = ctx.db.select().from(auditLog).all().map((row) => row.action);
    expect(actions).toContain('auth.logout');
    expect(ctx.db.select().from(sessions).all()).toHaveLength(0);
  });

  it('rejects an expired session', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');

    ctx.db.update(sessions).set({ expiresAt: new Date(0).toISOString() }).run();

    const me = await ctx.app.inject({
      method: 'GET',
      url: '/api/app/me',
      headers: { cookie },
    });
    expect(me.statusCode).toBe(401);
    expect(me.json().error.code).toBe('authentication_required');
  });
});
