import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import { afterEach, describe, expect, it } from 'vitest';
import { createDb } from '../../src/db/client';
import { migrate } from '../../src/db/migrate';
import { registerAuth } from '../../src/server/plugins/auth';

const apps: Array<ReturnType<typeof Fastify>> = [];

afterEach(async () => {
  while (apps.length) {
    const app = apps.pop();
    if (app) await app.close();
  }
});

describe('getSessionToken', () => {
  it('returns null instead of throwing when no cookie secret is configured', async () => {
    const { sqlite, db } = createDb(':memory:');
    migrate(sqlite);

    const app = Fastify();
    // @fastify/cookie only decorates `unsignCookie` when a secret is provided.
    await app.register(cookie);
    registerAuth(app, db);
    apps.push(app);

    app.get('/me', { preHandler: app.authenticate }, async (request) => ({ user: request.auth }));

    const response = await app.inject({
      method: 'GET',
      url: '/me',
      headers: { cookie: 'wf_session=whatever.signature' },
    });
    expect(response.statusCode).toBe(401);
    expect(response.json().code).toBe('authentication_required');

    sqlite.close();
  });
});
