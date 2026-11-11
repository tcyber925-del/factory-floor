import { afterEach, describe, expect, it } from 'vitest';
import { closeApp, loginAs, makeApp, type TestContext } from './helpers';

const apps: TestContext[] = [];

afterEach(async () => {
  while (apps.length) {
    const ctx = apps.pop();
    if (ctx) await closeApp(ctx);
  }
});

describe('factories API', () => {
  it('lists factories with the resolved role', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');

    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/app/factories',
      headers: { cookie },
    });
    expect(response.statusCode).toBe(200);
    const factories = response.json().factories as Array<{
      uid: string;
      name: string;
      role: string;
    }>;
    expect(factories).toHaveLength(3);
    expect(factories.find((factory) => factory.uid === 'demo-payments')).toMatchObject({
      name: 'Payments',
      role: 'ADMIN',
    });
  });

  it('returns factory detail and hides unknown factories', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');

    const detail = await ctx.app.inject({
      method: 'GET',
      url: '/api/app/factories/demo-payments',
      headers: { cookie },
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.json()).toMatchObject({ factory: { name: 'Payments' }, role: 'ADMIN' });

    const missing = await ctx.app.inject({
      method: 'GET',
      url: '/api/app/factories/nope',
      headers: { cookie },
    });
    expect(missing.statusCode).toBe(404);
  });

  it('returns the viewer role for Vic and requires authentication', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'vic@acme.dev');

    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/app/factories',
      headers: { cookie },
    });
    const factories = response.json().factories as Array<{ role: string }>;
    expect(factories.every((factory) => factory.role === 'VIEWER')).toBe(true);

    const anonymous = await ctx.app.inject({ method: 'GET', url: '/api/app/factories' });
    expect(anonymous.statusCode).toBe(401);
  });

  it('serializes only the public factory summary fields', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');

    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/app/factories',
      headers: { cookie },
    });
    const factories = response.json().factories as Array<Record<string, unknown>>;
    for (const factory of factories) {
      expect(Object.keys(factory).sort()).toEqual([
        'alias',
        'avatar',
        'definitionMode',
        'description',
        'id',
        'name',
        'role',
        'teamId',
        'uid',
      ]);
    }

    const detail = await ctx.app.inject({
      method: 'GET',
      url: '/api/app/factories/demo-payments',
      headers: { cookie },
    });
    const payload = detail.json() as { factory: Record<string, unknown> };
    expect(Object.keys(payload.factory).sort()).toEqual([
      'alias',
      'avatar',
      'definitionMode',
      'description',
      'id',
      'name',
      'teamId',
      'uid',
    ]);
  });
});
