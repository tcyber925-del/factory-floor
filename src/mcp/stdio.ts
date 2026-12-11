import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { realpathSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import { fileURLToPath } from 'node:url';
import { validateApiKey } from '../core/auth';
import { buildWorkerDeps } from '../core/orchestrator/worker';
import { createDb } from '../db/client';
import { EventBus } from '../server/events';
import { ensureRuntimeSecrets, loadConfig } from '../shared/config';
import { createFactoryMcpServer } from './server';

const MISSING_KEY =
  'FACTORY_API_KEY is required. Create an API key in Factory Floor and export it as FACTORY_API_KEY before running `npm run mcp`.';

/**
 * stdio entry point. The process speaks MCP on stdout, so every diagnostic
 * goes to stderr; a stray `console.log` would corrupt the protocol stream.
 */
export async function main(): Promise<void> {
  try {
    loadEnvFile();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }

  const apiKey = process.env.FACTORY_API_KEY?.trim();
  if (!apiKey) {
    console.error(MISSING_KEY);
    process.exitCode = 1;
    return;
  }

  const config = ensureRuntimeSecrets(loadConfig());
  const { sqlite, db } = createDb(config.dbPath);

  try {
    const auth = validateApiKey(db, apiKey);
    if (!auth) {
      console.error(
        'FACTORY_API_KEY is not valid for this database. Create a new key in Factory Floor and export it as FACTORY_API_KEY.',
      );
      process.exitCode = 1;
      sqlite.close();
      return;
    }

    const events = new EventBus();
    const workerDeps = buildWorkerDeps({ db, events, config });
    const server = createFactoryMcpServer({
      db,
      auth,
      baseUrl: process.env.FACTORY_BASE_URL?.trim() || config.appUrl,
      workerDeps,
      demoMode: config.demoMode,
      liveMode: config.liveMode,
    });

    const transport = new StdioServerTransport();
    transport.onclose = () => sqlite.close();
    await server.connect(transport);
  } catch (error) {
    sqlite.close();
    throw error;
  }
}

/**
 * Only start when this file is the entry point. `factory mcp` imports `main`
 * and calls it itself; without this guard the import would start a second
 * server on the same stdio stream.
 */
function isEntryPoint(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
