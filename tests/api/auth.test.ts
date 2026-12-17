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
  it('publishes the demo-mode flag for the unauthenticated login page', async () => {
    const demo = await makeApp();
    apps.push(demo);
    const demoConfig = await demo.app.inject({ method: 'GET', url: '/api/app/config' });
    expect(demoConfig.statusCode).toBe(200);
    expect(demoConfig.json()).toEqual({ demoMode: true });

    const live = await makeApp({ demoMode: false, liveMode: true });
    apps.push(live);
    const liveConfig = await live.app.inject({ method: 'GET', url: '/api/app/config' });
    expect(liveConfig.statusCode).toBe(200);
    expect(liveConfig.json()).toEqual({ demoMode: false });
  });

  it('accepts a configured trusted origin for session mutations', async () => {
    const ctx = await makeApp({ env: { TRUSTED_ORIGINS: 'https://public.example' } });
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');

    const foreign = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/logout',
      headers: { cookie, origin: 'https://evil.example' },
    });
    expect(foreign.statusCode).toBe(403);
    expect(foreign.json().error.message).toBe('Cross-origin request rejected');

    const trusted = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/logout',
      headers: { cookie, origin: 'https://public.example' },
    });
    expect(trusted.statusCode).toBe(200);
  });

  it('rejects a null origin even when a trusted origin is configured', async () => {
    const ctx = await makeApp({ env: { TRUSTED_ORIGINS: 'https://public.example' } });
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');

    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/logout',
      headers: { cookie, origin: 'null' },
    });
    expect(response.statusCode).toBe(403);
  });

  it('accepts a same-origin mutation when APP_URL is the public origin', async () => {
    const ctx = await makeApp({ env: { APP_URL: 'https://public.example' } });
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');

    const sameOrigin = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/logout',
      headers: { cookie, origin: 'https://public.example' },
    });
    expect(sameOrigin.statusCode).toBe(200);

    const foreign = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/logout',
      headers: { cookie, origin: 'https://evil.example' },
    });
    expect(foreign.statusCode).toBe(403);
  });

  it('accepts the forwarded public origin only when TRUST_PROXY is on', async () => {
    const proxied = await makeApp({ env: { APP_URL: 'http://localhost:3000', TRUST_PROXY: 'true' } });
    apps.push(proxied);
    const cookie = await loginAs(proxied.app, 'ada@acme.dev');
    const accepted = await proxied.app.inject({
      method: 'POST',
      url: '/api/app/logout',
      headers: {
        cookie,
        origin: 'https://work-1.example',
        'x-forwarded-proto': 'https',
        'x-forwarded-host': 'work-1.example',
      },
    });
    expect(accepted.statusCode).toBe(200);

    const direct = await makeApp({ env: { APP_URL: 'http://localhost:3000' } });
    apps.push(direct);
    const directCookie = await loginAs(direct.app, 'ada@acme.dev');
    const rejected = await direct.app.inject({
      method: 'POST',
      url: '/api/app/logout',
      headers: {
        cookie: directCookie,
        origin: 'https://work-1.example',
        'x-forwarded-proto': 'https',
        'x-forwarded-host': 'work-1.example',
      },
    });
    expect(rejected.statusCode).toBe(403);
  });

  it('rejects a forwarded origin that differs from the browser origin', async () => {
    const ctx = await makeApp({ env: { APP_URL: 'http://localhost:3000', TRUST_PROXY: 'true' } });
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');

    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/logout',
      headers: {
        cookie,
        origin: 'https://evil.example',
        'x-forwarded-proto': 'https',
        'x-forwarded-host': 'work-1.example',
      },
    });
    expect(response.statusCode).toBe(403);
  });

  it('uses X-Forwarded-Port when the forwarded host omits it', async () => {
    const ctx = await makeApp({ env: { APP_URL: 'http://localhost:3000', TRUST_PROXY: 'true' } });
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');

    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/logout',
      headers: {
        cookie,
        origin: 'https://work-1.example:8443',
        'x-forwarded-proto': 'https',
        'x-forwarded-host': 'work-1.example',
        'x-forwarded-port': '8443',
      },
    });
    expect(response.statusCode).toBe(200);
  });

  it('marks the session cookie Secure for an HTTPS trusted host only', async () => {
    const ctx = await makeApp({ env: { TRUSTED_ORIGINS: 'https://public.example' } });
    apps.push(ctx);

    const publicLogin = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/login',
      headers: { host: 'public.example' },
      payload: { email: 'ada@acme.dev', password: 'factory' },
    });
    expect(publicLogin.statusCode).toBe(200);
    const setCookie = publicLogin.headers['set-cookie'];
    const cookie = Array.isArray(setCookie) ? setCookie.join(';') : String(setCookie ?? '');
    expect(cookie).toMatch(/; Secure/i);

    const proxiedLogin = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/login',
      headers: { host: 'internal:3000', origin: 'https://public.example' },
      payload: { email: 'ada@acme.dev', password: 'factory' },
    });
    expect(proxiedLogin.statusCode).toBe(200);
    const proxiedCookie = proxiedLogin.headers['set-cookie'];
    expect(String(proxiedCookie ?? '')).toMatch(/; Secure/i);

    const defaultPortLogin = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/login',
      headers: { host: 'public.example:443' },
      payload: { email: 'ada@acme.dev', password: 'factory' },
    });
    expect(defaultPortLogin.statusCode).toBe(200);
    expect(String(defaultPortLogin.headers['set-cookie'] ?? '')).toMatch(/; Secure/i);

    const trailingDotLogin = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/login',
      headers: { host: 'public.example.' },
      payload: { email: 'ada@acme.dev', password: 'factory' },
    });
    expect(trailingDotLogin.statusCode).toBe(200);
    expect(String(trailingDotLogin.headers['set-cookie'] ?? '')).toMatch(/; Secure/i);

    const httpOriginLogin = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/login',
      headers: { host: 'public.example', origin: 'http://public.example' },
      payload: { email: 'ada@acme.dev', password: 'factory' },
    });
    expect(httpOriginLogin.statusCode).toBe(200);
    expect(String(httpOriginLogin.headers['set-cookie'] ?? '')).not.toMatch(/; Secure/i);

    const localLogin = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/login',
      headers: { host: 'localhost:3000' },
      payload: { email: 'ada@acme.dev', password: 'factory' },
    });
    expect(localLogin.statusCode).toBe(200);
    const localCookie = localLogin.headers['set-cookie'];
    const local = Array.isArray(localCookie) ? localCookie.join(';') : String(localCookie ?? '');
    expect(local).not.toMatch(/; Secure/i);
  });

  it('does not mark the cookie Secure for an HTTP trusted origin when APP_URL is HTTPS', async () => {
    const ctx = await makeApp({
      env: { APP_URL: 'https://public.example', TRUSTED_ORIGINS: 'http://localhost:3000' },
    });
    apps.push(ctx);
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/login',
      headers: { host: 'localhost:3000', origin: 'http://localhost:3000' },
      payload: { email: 'ada@acme.dev', password: 'factory' },
    });
    expect(response.statusCode).toBe(200);
    expect(String(response.headers['set-cookie'] ?? '')).not.toMatch(/; Secure/i);
  });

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
    // Capabilities are resource-scoped on the work item, never published here.
    expect(me.json()).not.toHaveProperty('capabilities');

    const actions = ctx.db.select().from(auditLog).all().map((row) => row.action);
    expect(actions).toContain('auth.login');
    expect(ctx.db.select().from(sessions).all()).toHaveLength(1);
  });

  it('does not publish unscoped capabilities in live mode', async () => {
    const ctx = await makeApp({ demoMode: false, liveMode: true });
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');

    const me = await ctx.app.inject({
      method: 'GET',
      url: '/api/app/me',
      headers: { cookie },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json().user.isSynthetic).toBe(true);
    expect(me.json()).not.toHaveProperty('capabilities');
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
