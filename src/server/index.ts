import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadEnvFile } from 'node:process';
import { ensureRuntimeSecrets, loadConfig, loopbackAppUrlWarning } from '../shared/config';
import { createDb } from '../db/client';
import { migrate } from '../db/migrate';
import { deriveKey } from '../core/crypto';
import { seed } from '../core/seed';
import { recoverStaleRuns } from '../core/runs';
import { startWorker, stopWorker, whenWorkerIdle } from '../core/orchestrator';
import { startScheduler, type SchedulerHandle } from '../core/scheduler';
import { buildApp } from './app';
import { buildServerWorkerDeps } from './worker-deps';

const WORKER_DRAIN_TIMEOUT_MS = 5_000;

try {
  loadEnvFile();
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
}

async function main() {
  const config = ensureRuntimeSecrets(loadConfig());
  mkdirSync(config.dataDir, { recursive: true });

  const { sqlite, db } = createDb(config.dbPath);
  migrate(sqlite);
  if (config.demoMode) {
    seed(db, { secretKey: deriveKey(config.secretKey), dataDir: config.dataDir });
  }

  let scheduler: SchedulerHandle | null = null;
  const app = await buildApp({
    db,
    sqlite,
    config,
    // The built SPA lives next to the server sources. When there is no build
    // yet, the API keeps working on its own.
    webRoot: join(process.cwd(), 'dist/web'),
    // The scheduler starts below, after the app is built. Read its handle rather
    // than the module default so health follows this instance.
    schedulerStatus: () => scheduler?.status() ?? 'stopped',
    schedulerLastTickAt: () => scheduler?.lastTickAt() ?? null,
  });

  const appUrlWarning = loopbackAppUrlWarning(config);
  if (appUrlWarning) {
    app.log.warn({ appUrlHost: new URL(config.appUrl).hostname }, appUrlWarning);
  }

  // §9.1: fail runs left INPROGRESS by a previous crash before claiming new work.
  recoverStaleRuns(db, app.domainEvents, { timeoutMs: config.runTimeoutMs });
  // Use the shared builder so the live settings cannot drift from the routes.
  const workerDeps = buildServerWorkerDeps({ db, events: app.domainEvents, config });
  startWorker(workerDeps);

  // §11.4: fires due cron schedules. Stopped on shutdown so a test that starts
  // the app does not leave a timer behind.
  scheduler = startScheduler(db, {
    dataDir: config.dataDir,
    worker: workerDeps,
    logger: app.log,
  });

  const shutdown = async () => {
    scheduler?.stop();
    stopWorker();
    const drained = await Promise.race([
      whenWorkerIdle().then(() => true),
      new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), WORKER_DRAIN_TIMEOUT_MS);
        timer.unref?.();
      }),
    ]);
    if (!drained) app.log.warn('worker did not finish unwinding before shutdown');
    await app.close();
    sqlite.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  await app.listen({ port: config.port, host: config.host });
  app.log.info(
    { port: config.port, host: config.host, db: config.dbPath, demoMode: config.demoMode },
    'factory api started',
  );
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
