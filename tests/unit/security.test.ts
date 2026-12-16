import cookie from '@fastify/cookie';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { registerErrorHandling } from '../../src/server/plugins/errors';
import { registerSecurity } from '../../src/server/plugins/security';
import { loadConfig } from '../../src/shared/config';

const testKey = Buffer.alloc(32, 7).toString('base64');
const sessionCookie = 'wf_session=test-session';

const apps: FastifyInstance[] = [];

afterEach(async () => {
  while (apps.length) {
    const app = apps.pop();
    if (app) await app.close();
  }
});

function productionConfig(env: Record<string, string> = {}) {
  return loadConfig({
    NODE_ENV: 'production',
    DEMO_MODE: 'false',
    SESSION_SECRET: 'x'.repeat(16),
    FACTORY_SECRET_KEY: testKey,
    ...env,
  });
}

async function build(env: Record<string, string> = {}): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  await app.register(cookie, { secret: 'test-session-secret-1234' });
  registerErrorHandling(app);
  registerSecurity(app, productionConfig(env));
  app.post('/mutate', async () => ({ ok: true }));
  apps.push(app);
  return app;
}

describe('cross-origin guard', () => {
  it('reports a loopback APP_URL as a configuration error instead of a bare 403', async () => {
    const app = await build();
    const response = await app.inject({
      method: 'POST',
      url: '/mutate',
      headers: { cookie: sessionCookie, origin: 'https://work-1.example' },
    });

    expect(response.statusCode).toBe(500);
    const body = response.json();
    expect(body.error.code).toBe('internal_error');
    expect(body.error.message).toContain('APP_URL is loopback');
    expect(body.error.message).toContain('https://work-1.example');
    expect(body.error.details).toMatchObject({
      appUrl: 'http://localhost:3000',
      origin: 'https://work-1.example',
    });
  });

  it('accepts the configured loopback origin on the same misconfigured deployment', async () => {
    const app = await build();
    const response = await app.inject({
      method: 'POST',
      url: '/mutate',
      headers: { cookie: sessionCookie, origin: 'http://localhost:3000' },
    });
    expect(response.statusCode).toBe(200);
  });

  it('reports a loopback APP_URL in a production demo deployment too', async () => {
    const app = await build({ DEMO_MODE: 'true' });
    const response = await app.inject({
      method: 'POST',
      url: '/mutate',
      headers: { cookie: sessionCookie, origin: 'https://work-1.example' },
    });
    expect(response.statusCode).toBe(500);
    expect(response.json().error.message).toContain('APP_URL is loopback');
  });

  it('keeps a foreign origin a 403 when APP_URL names a public origin', async () => {
    const app = await build({ APP_URL: 'https://public.example' });
    const response = await app.inject({
      method: 'POST',
      url: '/mutate',
      headers: { cookie: sessionCookie, origin: 'https://evil.example' },
    });

    expect(response.statusCode).toBe(403);
    expect(response.json().error.message).toBe('Cross-origin request rejected');
  });

  it('accepts the origin a trusted proxy forwards', async () => {
    const app = await build({ TRUST_PROXY: 'true' });
    const response = await app.inject({
      method: 'POST',
      url: '/mutate',
      headers: {
        cookie: sessionCookie,
        origin: 'https://work-1.example',
        'x-forwarded-proto': 'https',
        'x-forwarded-host': 'work-1.example',
      },
    });
    expect(response.statusCode).toBe(200);
  });

  it('ignores forwarded headers that do not describe the browser origin', async () => {
    const app = await build({ APP_URL: 'https://public.example', TRUST_PROXY: 'true' });
    const cases = [
      { 'x-forwarded-proto': 'ftp', 'x-forwarded-host': 'work-1.example' },
      { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'work-1.example/evil' },
      { 'x-forwarded-proto': 'https' },
    ];

    for (const headers of cases) {
      const response = await app.inject({
        method: 'POST',
        url: '/mutate',
        headers: { cookie: sessionCookie, origin: 'https://work-1.example', ...headers },
      });
      expect(response.statusCode, JSON.stringify(headers)).toBe(403);
    }
  });
});
