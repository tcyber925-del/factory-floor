import { mkdirSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import { loadConfig } from '../shared/config';
import { createDb } from './client';
import { migrate } from './migrate';

try {
  loadEnvFile();
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
}

const config = loadConfig();
mkdirSync(config.dataDir, { recursive: true });
const { sqlite } = createDb(config.dbPath);
migrate(sqlite);
sqlite.close();
console.log(`migrations applied to ${config.dbPath}`);
