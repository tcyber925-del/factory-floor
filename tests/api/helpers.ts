import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { hashUserPassword } from '../../src/core/auth';
import { newId } from '../../src/core/ids';
import { demoTeamId, seed } from '../../src/core/seed';
import { createDb, type Db, type Sqlite } from '../../src/db/client';
import { migrate } from '../../src/db/migrate';
import { teamMemberships, users } from '../../src/db/schema';
import { buildApp } from '../../src/server/app';
import { EventBus } from '../../src/server/events';
import type { WorkerStatus } from '../../src/core/orchestrator/worker';
import type { SchedulerStatus } from '../../src/core/scheduler';
import { deriveKey } from '../../src/core/crypto';
import { loadConfig, type RuntimeConfig } from '../../src/shared/config';
import type { Role } from '../../src/shared/types';

const testKey = Buffer.alloc(32, 7).toString('base64');

/**
 * Config for API tests. `dataDir` must be passed in: `file::memory:` maps to the
 * repository's real `./data`, so leaving it unset would let a route that reads
 * `config.dataDir` write into the developer's data tree.
 */
export function testConfig(
  dataDir?: string,
  options: {
    demoMode?: boolean;
    liveMode?: boolean;
    env?: Record<string, string>;
  } = {},
): RuntimeConfig {
  const config = loadConfig({
    NODE_ENV: 'test',
    DEMO_MODE: options.demoMode === false ? 'false' : 'true',
    LIVE_MODE: options.liveMode === true ? 'true' : 'false',
    ...options.env,
    DATABASE_URL: 'file::memory:',
    SESSION_SECRET: 'test-session-secret-1234',
    FACTORY_SECRET_KEY: testKey,
  });
  if (!config.sessionSecret || !config.secretKey) throw new Error('test secrets missing');
  return {
    ...config,
    dataDir: dataDir ?? config.dataDir,
    sessionSecret: config.sessionSecret,
    secretKey: config.secretKey,
  };
}

export interface TestContext {
  app: FastifyInstance;
  db: Db;
  sqlite: Sqlite;
  events: EventBus;
  dataDir: string;
}

export async function makeApp(
  options: {
    webRoot?: string;
    definitionsDir?: string;
    demoMode?: boolean;
    liveMode?: boolean;
    seed?: boolean;
    env?: Record<string, string>;
    workerStatus?: () => WorkerStatus;
    schedulerStatus?: () => SchedulerStatus;
    schedulerLastTickAt?: () => string | null;
  } = {},
): Promise<TestContext> {
  const { sqlite, db } = createDb(':memory:');
  migrate(sqlite);
  // A per-app temp directory keeps the seed's repositories, the definition
  // mirror, and anything a route writes under `config.dataDir` out of the
  // shared working tree.
  const dataDir = mkdtempSync(join(tmpdir(), 'wf-api-'));
  const config = testConfig(dataDir, {
    demoMode: options.demoMode,
    liveMode: options.liveMode,
    env: options.env,
  });
  if (options.seed !== false) {
    seed(db, { secretKey: deriveKey(config.secretKey), dataDir });
  }
  const events = new EventBus();
  const app = await buildApp({
    db,
    sqlite,
    config,
    webRoot: options.webRoot,
    definitionsDir: options.definitionsDir,
    events,
    workerStatus: options.workerStatus,
    schedulerStatus: options.schedulerStatus,
    schedulerLastTickAt: options.schedulerLastTickAt,
  });
  return { app, db, sqlite, events, dataDir };
}

export async function loginAs(
  app: FastifyInstance,
  email: string,
  password = 'factory',
): Promise<string> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/app/login',
    payload: { email, password },
  });
  if (response.statusCode !== 200) {
    throw new Error(`login failed for ${email}: ${response.statusCode} ${response.body}`);
  }
  const setCookie = response.headers['set-cookie'];
  const cookie = setCookie ? String(setCookie).split(';')[0] : '';
  if (!cookie) throw new Error('missing session cookie');
  return cookie;
}

let realHumanCount = 0;

/**
 * Creates a real (non-synthetic) human on the demo team and logs them in.
 *
 * Seeded demo users are synthetic and may not pass a human-only gate, so a test
 * that exercises the success path of a gate needs an identity like this one.
 */
export async function loginAsRealHuman(
  ctx: TestContext,
  options: { role?: Role; email?: string } = {},
): Promise<string> {
  realHumanCount += 1;
  const email = options.email ?? `human${realHumanCount}@acme.dev`;
  // A prefixed ULID keeps this fixture distinguishable from a legacy demo row,
  // which `ensureUser` treats as synthetic when its id is not a `usr_` ULID.
  const id = newId.user();
  ctx.db
    .insert(users)
    .values({
      id,
      name: `Real Human ${realHumanCount}`,
      email,
      passwordHash: hashUserPassword('factory'),
      avatarColor: '#111111',
      isAgent: false,
      isSynthetic: false,
      createdAt: new Date().toISOString(),
    })
    .run();
  ctx.db
    .insert(teamMemberships)
    .values({ teamId: demoTeamId, userId: id, role: options.role ?? 'ADMIN' })
    .run();
  return loginAs(ctx.app, email);
}

export async function closeApp(ctx: TestContext): Promise<void> {
  await ctx.app.close();
  ctx.sqlite.close();
  rmSync(ctx.dataDir, { recursive: true, force: true });
}
