import cookie from '@fastify/cookie';
import Fastify, { type FastifyInstance } from 'fastify';
import type { Db, Sqlite } from '../db/client';
import type { RuntimeConfig } from '../shared/config';
import { registerAuth } from './plugins/auth';
import { registerErrorHandling } from './plugins/errors';
import { registerSecurity } from './plugins/security';
import { createApiKeyRoutes } from './routes/api-keys';
import { createAuthRoutes } from './routes/auth';
import { createFactoryRoutes } from './routes/factories';
import { createHealthRoutes } from './routes/health';

export interface AppDeps {
  db: Db;
  sqlite: Sqlite;
  config: RuntimeConfig;
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({
    logger: deps.config.env !== 'test',
    // The client address drives the login rate limit, so a client-supplied
    // `X-Forwarded-For` header is only trusted when the deployment says so.
    trustProxy: deps.config.trustProxy,
  });

  await app.register(cookie, { secret: deps.config.sessionSecret });
  registerErrorHandling(app);
  registerSecurity(app, deps.config.appUrl);
  registerAuth(app, deps.db);

  await app.register(createHealthRoutes({ sqlite: deps.sqlite, config: deps.config }));
  await app.register(createAuthRoutes(deps));
  await app.register(createApiKeyRoutes(deps));
  await app.register(createFactoryRoutes(deps));

  return app;
}
