#!/usr/bin/env tsx
import { Command } from 'commander';
import { mkdirSync, realpathSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import { fileURLToPath } from 'node:url';
import { createDb } from '../db/client';
import { migrate } from '../db/migrate';
import { loadConfig } from '../shared/config';
import { markUserReal } from './operator';

export async function main(argv: string[]): Promise<number> {
  const program = new Command();
  program
    .name('operator:mark-real')
    .description(
      'Flip an existing human account back to real (is_synthetic=0) after the demo-email fallback misclassified it',
    )
    .requiredOption('--email <email>', 'account email');
  program.parse(argv, { from: 'user' });
  const options = program.opts<{ email: string }>();

  try {
    loadEnvFile();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }

  const config = loadConfig();
  mkdirSync(config.dataDir, { recursive: true });
  const { sqlite, db } = createDb(config.dbPath);
  try {
    migrate(sqlite);
    const result = markUserReal(db, options.email);
    console.log(
      result.wasSynthetic
        ? `Marked ${result.email} (${result.userId}) real.`
        : `${result.email} (${result.userId}) was already real; provenance audit row written.`,
    );
    return 0;
  } finally {
    sqlite.close();
  }
}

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
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      process.stderr.write(`operator:mark-real: ${(error as Error).message}\n`);
      process.exitCode = 1;
    },
  );
}
