import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uuid } from '../../src/core/ids';
import { createDb, type Db } from '../../src/db/client';
import { migrate } from '../../src/db/migrate';
import {
  agents,
  attentionItems,
  auditLog,
  factories,
  runEvents,
  runs,
  teams,
  users,
  workItems,
} from '../../src/db/schema';

const require = createRequire(import.meta.url);
const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const serverEntry = join(repoRoot, 'src/server/index.ts');
const tsxCli = require.resolve('tsx/cli');

const TEST_SESSION_SECRET = 'restart-recovery-session-secret';
const TEST_FACTORY_SECRET = Buffer.alloc(32, 7).toString('base64');

const TEAM_ID = 'team_restart_recovery';
const USER_ID = 'usr_restart_recovery';
const FACTORY_ID = 'fac_restart_recovery';
const AGENT_ID = 'agt_restart_recovery';
const WORK_ITEM_ID = 'wi_restart_recovery';
const RUN_ID = 'run_restart_recovery';

const HEALTH_TIMEOUT_MS = 30_000;
const EXIT_TIMEOUT_MS = 20_000;

interface ServerHandle {
  child: ChildProcess;
  logs: () => string;
}

let tempDir = '';
let dbPath = '';
let server: ServerHandle | null = null;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function freeLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      if (!address || typeof address === 'string') {
        probe.close(() => reject(new Error('could not allocate a loopback port')));
        return;
      }
      probe.close(() => resolve(address.port));
    });
  });
}

/** The run and its side effects, read through a connection independent of the child. */
interface RunSnapshot {
  run: typeof runs.$inferSelect | undefined;
  workItem: typeof workItems.$inferSelect | undefined;
  recoveryAudits: number;
  recoveryEvents: number;
  failedAttention: number;
}

function readSnapshot(): RunSnapshot {
  const { sqlite, db } = createDb(dbPath);
  try {
    return snapshotOf(db);
  } finally {
    sqlite.close();
  }
}

function snapshotOf(db: Db): RunSnapshot {
  return {
    run: db.select().from(runs).where(eq(runs.id, RUN_ID)).get(),
    workItem: db.select().from(workItems).where(eq(workItems.id, WORK_ITEM_ID)).get(),
    recoveryAudits: db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.action, 'run.recovered'), eq(auditLog.subjectId, RUN_ID)))
      .all().length,
    recoveryEvents: db
      .select()
      .from(runEvents)
      .where(and(eq(runEvents.runId, RUN_ID), eq(runEvents.type, 'recovery')))
      .all().length,
    failedAttention: db
      .select()
      .from(attentionItems)
      .where(and(eq(attentionItems.runId, RUN_ID), eq(attentionItems.kind, 'FAILED')))
      .all().length,
  };
}

function prepareDatabase(): void {
  const { sqlite, db } = createDb(dbPath);
  try {
    migrate(sqlite);
    const createdAt = '2026-01-01T00:00:00.000Z';
    // Two hours back: stale under both the demo (15 min) and live (60 min) run
    // timeout, so the test does not depend on which mode it drives.
    const startedAt = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();

    db.insert(teams).values({ id: TEAM_ID, name: 'Restart Recovery', slug: 'restart-recovery', createdAt }).run();
    db.insert(users)
      .values({
        id: USER_ID,
        name: 'Restart Operator',
        email: 'restart@example.test',
        passwordHash: 'x',
        avatarColor: '#000',
        isSynthetic: true,
        createdAt,
      })
      .run();
    db.insert(factories)
      .values({
        id: FACTORY_ID,
        uid: uuid(),
        teamId: TEAM_ID,
        name: 'Restart Recovery',
        alias: 'restart-recovery',
        createdAt,
        updatedAt: createdAt,
      })
      .run();
    db.insert(agents)
      .values({
        id: AGENT_ID,
        uid: uuid(),
        factoryId: FACTORY_ID,
        name: 'restart-implement',
        displayName: 'Restart Implement',
        agentType: 'IMPLEMENT',
        createdAt,
        updatedAt: createdAt,
      })
      .run();
    db.insert(workItems)
      .values({
        id: WORK_ITEM_ID,
        uid: uuid(),
        factoryId: FACTORY_ID,
        title: 'Recover after restart',
        prompt: 'prove startup recovery',
        stage: 'IMPLEMENT',
        status: 'ACTIVE',
        checkpoint: 'NONE',
        requesterUserId: USER_ID,
        createdAt,
        updatedAt: createdAt,
      })
      .run();
    db.insert(runs)
      .values({
        id: RUN_ID,
        uid: uuid(),
        factoryId: FACTORY_ID,
        workItemId: WORK_ITEM_ID,
        agentId: AGENT_ID,
        title: 'Stale in-flight run',
        prompt: 'leave this INPROGRESS',
        stage: 'IMPLEMENT',
        status: 'INPROGRESS',
        source: 'MANUAL',
        createdByUserId: USER_ID,
        harness: 'demo',
        queuedAt: startedAt,
        startedAt,
        metadata: '{}',
        createdAt: startedAt,
        updatedAt: startedAt,
      })
      .run();
  } finally {
    sqlite.close();
  }
}

async function startServer(): Promise<{ handle: ServerHandle; baseUrl: string }> {
  const port = await freeLoopbackPort();
  const chunks: string[] = [];
  const child = spawn(process.execPath, [tsxCli, serverEntry], {
    // Run from the temp directory so the entrypoint cannot read a developer's
    // `.env` or write `dist/web`/data paths inside the repository.
    cwd: tempDir,
    env: {
      PATH: process.env.PATH ?? '',
      HOME: process.env.HOME ?? tempDir,
      NODE_ENV: 'test',
      DEMO_MODE: 'false',
      LIVE_MODE: 'false',
      ALLOW_AGENT_COMMANDS: 'false',
      DATABASE_URL: `file:${dbPath}`,
      SESSION_SECRET: TEST_SESSION_SECRET,
      FACTORY_SECRET_KEY: TEST_FACTORY_SECRET,
      PORT: String(port),
      HOST: '127.0.0.1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const capture = (chunk: Buffer | string) => chunks.push(chunk.toString());
  child.stdout?.on('data', capture);
  child.stderr?.on('data', capture);
  const handle: ServerHandle = { child, logs: () => chunks.join('') };
  server = handle;
  return { handle, baseUrl: `http://127.0.0.1:${port}` };
}

async function waitForHealth(handle: ServerHandle, baseUrl: string): Promise<void> {
  const deadline = Date.now() + HEALTH_TIMEOUT_MS;
  let lastError = 'no response yet';
  while (Date.now() < deadline) {
    if (handle.child.exitCode !== null || handle.child.signalCode !== null) {
      throw new Error(
        `server exited before becoming healthy (code=${handle.child.exitCode}, signal=${handle.child.signalCode})\n${handle.logs()}`,
      );
    }
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      if (response.status === 200) {
        const body = (await response.json()) as { status?: string };
        if (body.status === 'ok') return;
        lastError = `health returned 200 with status ${body.status}`;
      } else {
        lastError = `health returned ${response.status}`;
      }
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await delay(100);
  }
  throw new Error(`server did not report 200 ok within ${HEALTH_TIMEOUT_MS}ms: ${lastError}\n${handle.logs()}`);
}

function waitForExit(handle: ServerHandle): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  if (handle.child.exitCode !== null || handle.child.signalCode !== null) {
    return Promise.resolve({ code: handle.child.exitCode, signal: handle.child.signalCode });
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`server did not exit within ${EXIT_TIMEOUT_MS}ms\n${handle.logs()}`));
    }, EXIT_TIMEOUT_MS);
    handle.child.once('exit', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal });
    });
  });
}

async function stopServer(handle: ServerHandle): Promise<void> {
  if (handle.child.exitCode === null && handle.child.signalCode === null) {
    handle.child.kill('SIGTERM');
    await waitForExit(handle).catch(() => {
      handle.child.kill('SIGKILL');
      return waitForExit(handle).catch(() => undefined);
    });
  }
  if (server === handle) server = null;
}

beforeAll(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'factory-restart-recovery-'));
  dbPath = join(tempDir, 'factory.db');
  prepareDatabase();
}, 60_000);

afterAll(async () => {
  if (server) await stopServer(server);
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
}, 60_000);

describe('process restart recovery', () => {
  it(
    'recovers a stale INPROGRESS run across a real restart without duplicating the audit or event',
    async () => {
      const first = await startServer();
      await waitForHealth(first.handle, first.baseUrl);

      const afterFirstStart = readSnapshot();
      expect(afterFirstStart.run?.status).toBe('FAILED');
      expect(afterFirstStart.run?.error).toBe('run timed out and was recovered on startup');
      expect(afterFirstStart.workItem?.status).toBe('FAILED');
      expect(afterFirstStart.recoveryAudits).toBe(1);
      expect(afterFirstStart.recoveryEvents).toBe(1);
      expect(afterFirstStart.failedAttention).toBe(1);

      first.handle.child.kill('SIGTERM');
      const firstExit = await waitForExit(first.handle);
      expect(firstExit).toEqual({ code: 0, signal: null });
      server = null;

      const second = await startServer();
      await waitForHealth(second.handle, second.baseUrl);

      const afterSecondStart = readSnapshot();
      expect(afterSecondStart.run?.status).toBe('FAILED');
      expect(afterSecondStart.recoveryAudits).toBe(1);
      expect(afterSecondStart.recoveryEvents).toBe(1);
      expect(afterSecondStart.failedAttention).toBe(1);

      second.handle.child.kill('SIGTERM');
      const secondExit = await waitForExit(second.handle);
      expect(secondExit).toEqual({ code: 0, signal: null });
      server = null;
    },
    180_000,
  );
});
