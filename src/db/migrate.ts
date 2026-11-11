import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Sqlite } from './client';

const defaultDir = fileURLToPath(new URL('./migrations', import.meta.url));

export function migrate(sqlite: Sqlite, migrationsDir = defaultDir): void {
  sqlite.exec(`
    create table if not exists _migrations (
      name text primary key,
      applied_at text not null
    );
  `);
  if (!existsSync(migrationsDir)) return;
  const files = readdirSync(migrationsDir)
    .filter((file) => file.endsWith('.sql'))
    .sort();
  for (const file of files) {
    const applied = sqlite.prepare('select 1 from _migrations where name = ?').get(file);
    if (applied) continue;
    const sql = readFileSync(join(migrationsDir, file), 'utf8');
    sqlite.transaction(() => {
      sqlite.exec(sql);
      sqlite
        .prepare('insert into _migrations (name, applied_at) values (?, ?)')
        .run(file, new Date().toISOString());
    })();
  }
}
