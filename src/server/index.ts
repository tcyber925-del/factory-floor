import { mkdirSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import { ensureRuntimeSecrets, loadConfig } from '../shared/config';
import { createDb } from '../db/client';
import { migrate } from '../db/migrate';
import { seed } from '../core/seed';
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
  if (config.demoMode) seed(db);

  const app = await buildApp({ db, sqlite, config });
  const shutdown = async () => {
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
