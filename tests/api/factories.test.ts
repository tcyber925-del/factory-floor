import { afterEach, describe, expect, it } from 'vitest';
import { hashUserPassword } from '../../src/core/auth';
import { factoryMembers, users } from '../../src/db/schema';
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

  it('lists a factory the user can only reach through an explicit membership', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const userId = 'usr_outsider';
    const now = new Date().toISOString();
    ctx.db
      .insert(users)
      .values({
        id: userId,
        name: 'Olive Outsider',
        email: 'olive@acme.dev',
        passwordHash: hashUserPassword('factory'),
        avatarColor: '#374151',
        isAgent: false,
        isSynthetic: true,
        createdAt: now,
      })
      .run();
    ctx.db
      .insert(factoryMembers)
      .values({ factoryId: 'fac_demo_payments', userId, role: 'FACTORY_USER' })
      .run();

    const cookie = await loginAs(ctx.app, 'olive@acme.dev');
    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/app/factories',
      headers: { cookie },
    });
    expect(response.statusCode).toBe(200);
    const factories = response.json().factories as Array<{ uid: string; role: string }>;
    expect(factories).toHaveLength(1);
    expect(factories[0]).toMatchObject({ uid: 'demo-payments', role: 'FACTORY_USER' });

    const detail = await ctx.app.inject({
      method: 'GET',
      url: '/api/app/factories/demo-payments',
      headers: { cookie },
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.json()).toMatchObject({ role: 'FACTORY_USER' });
  });

  it('resolves a factory to the summary fields inside authorizeFactory', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    // The probe route has to exist before the first request starts the server.
    ctx.app.get<{ Params: { uid: string } }>(
      '/probe/factories/:uid',
      { preHandler: ctx.app.authenticate },
      async (request) => {
        const { factory, role } = await ctx.app.authorizeFactory(request, request.params.uid, 'VIEWER');
        return { factory, role };
      },
    );
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');

    const response = await ctx.app.inject({
      method: 'GET',
      url: '/probe/factories/demo-payments',
      headers: { cookie },
    });
    expect(response.statusCode).toBe(200);
    const payload = response.json() as { factory: Record<string, unknown>; role: string };
    expect(payload.role).toBe('ADMIN');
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
      'analysisModel',
      'avatar',
      'createdAt',
      'credentialStrategy',
      'definitionBranch',
      'definitionMode',
      'definitionPath',
      'definitionRepo',
      'description',
      'id',
      'name',
      'settings',
      'teamId',
      'uid',
      'updatedAt',
    ]);
  });
});
