import cookie from '@fastify/cookie';
import Fastify, { type FastifyInstance } from 'fastify';
import type { Db, Sqlite } from '../db/client';
import type { RuntimeConfig } from '../shared/config';
import { registerAuth } from './plugins/auth';
import { registerErrorHandling } from './plugins/errors';
import { registerSecurity } from './plugins/security';
import { createApiKeyRoutes } from './routes/api-keys';
import { createAuthRoutes } from './routes/auth';
import { createDefinitionRoutes } from './routes/definitions';
import { createFactoryConfigRoutes } from './routes/factory-config';
import { createFactoryRoutes } from './routes/factories';
import { createHealthRoutes } from './routes/health';
import { createMcpRoutes } from './routes/mcp';
import { createSecretRoutes } from './routes/secrets';
import { registerStatic } from './static';

export interface AppDeps {
  db: Db;
  sqlite: Sqlite;
  config: RuntimeConfig;
  /**
   * Directory holding the built SPA. When it is set and holds a build, the app
   * serves the app shell and falls back to it for unknown page routes.
   */
  webRoot?: string;
  /**
   * Root directory of the on-disk definition mirror. When it is set, an applied
   * definition is mirrored to `<definitionsDir>/<factoryUid>/` after commit.
   */
  definitionsDir?: string;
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
  await app.register(createFactoryConfigRoutes({ db: deps.db, config: deps.config }));
  await app.register(createSecretRoutes({ db: deps.db, config: deps.config }));
  await app.register(createMcpRoutes({ db: deps.db }));
  await app.register(
    createDefinitionRoutes({
      db: deps.db,
      config: deps.config,
      definitionsDir: deps.definitionsDir,
    }),
  );

  if (deps.webRoot) await registerStatic(app, deps.webRoot);

  return app;
}
