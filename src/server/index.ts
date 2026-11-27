import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadEnvFile } from 'node:process';
import { ensureRuntimeSecrets, loadConfig } from '../shared/config';
import { createDb } from '../db/client';
import { migrate } from '../db/migrate';
import { deriveKey } from '../core/crypto';
import { seed } from '../core/seed';
import { recoverStaleRuns } from '../core/runs';
import { startWorker, stopWorker } from '../core/orchestrator';
import { startScheduler } from '../core/scheduler';
import { buildApp } from './app';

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

  const app = await buildApp({
    db,
    sqlite,
    config,
    // The built SPA lives next to the server sources. When there is no build
    // yet, the API keeps working on its own.
    webRoot: join(process.cwd(), 'dist/web'),
  });

  // §9.1: fail runs left INPROGRESS by a previous crash before claiming new work.
  recoverStaleRuns(db, app.domainEvents, { timeoutMs: config.runTimeoutMs });
  const workerDeps = {
    db,
    events: app.domainEvents,
    dataDir: config.dataDir,
    secretKey: config.secretKey,
    allowCommands: config.allowAgentCommands,
    demoSpeed: config.demoSpeed,
    keepWorkspaces: config.keepWorkspaces,
    runTimeoutMs: config.runTimeoutMs,
  };
  startWorker(workerDeps);

  // §11.4: fires due cron schedules. Stopped on shutdown so a test that starts
  // the app does not leave a timer behind.
  const scheduler = startScheduler(db, {
    dataDir: config.dataDir,
    worker: workerDeps,
    logger: app.log,
  });

  const shutdown = async () => {
    scheduler.stop();
    stopWorker();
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
