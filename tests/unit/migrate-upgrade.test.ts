import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDb } from '../../src/db/client';
import { migrate } from '../../src/db/migrate';

const migrationsDir = new URL('../../src/db/migrations/', import.meta.url).pathname;

/**
 * A temp dir holding the migrations the intake core branch shipped: everything
 * up to `last`, with `webhook_endpoints.source` stripped from 0004 so this
 * fixture does not move when the working tree does.
 */
function coreMigrationsUpTo(last: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'mig-'));
  for (const file of readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort()) {
    if (file > last) break;
    const target = join(dir, file);
    copyFileSync(join(migrationsDir, file), target);
    const sql = readFileSync(target, 'utf8');
    writeFileSync(target, sql.replace(/^\s*--[^\n]*\n(?=\s*source text)/gm, '')
      .replace(/^\s*source text not null default.*\n/gm, ''));
  }
  return dir;
}

const hasColumn = (sqlite: { prepare: (sql: string) => { get: () => unknown } }): boolean =>
  (sqlite
    .prepare("select count(*) c from pragma_table_info('webhook_endpoints') where name='source'")
    .get() as { c: number }).c > 0;

const hasUserSynthetic = (sqlite: { prepare: (sql: string) => { get: () => unknown } }): boolean =>
  (sqlite
    .prepare("select count(*) c from pragma_table_info('users') where name='is_synthetic'")
    .get() as { c: number }).c > 0;

describe('migrate: upgrading an existing database', () => {
  let dir: string | undefined;

  afterEach(() => {
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it('adds webhook_endpoints.source to a database that already applied 0004', () => {
    // `migrate()` records filenames only, so a database created before the
    // column existed has `0004_intake.sql` marked applied. Editing that file
    // would never reach it, and every webhook query would fail with
    // `no such column: source`; only a new migration can add the column.
    const { sqlite } = createDb(':memory:');

    // Stage 1 is a database built from the intake core branch: 0004 without
    // the column, exactly what a running deployment has.
    dir = coreMigrationsUpTo('0004_intake.sql');
    migrate(sqlite, dir);
    expect(hasColumn(sqlite)).toBe(false);

    // Stage 2 is deploying the surface branch. If it had added the column by
    // editing 0004, the applied-filename record would skip that file and the
    // column would still be missing here.
    migrate(sqlite, migrationsDir);
    expect(hasColumn(sqlite)).toBe(true);
  });

  it('backfills canonical, audited, and legacy demo rows but not real operator ULIDs', () => {
    const { sqlite } = createDb(':memory:');
    dir = coreMigrationsUpTo('0011_v1_inbox_user_created_idx.sql');
    migrate(sqlite, dir);
    expect(hasUserSynthetic(sqlite)).toBe(false);

    // A pre-audit database: canonical ids and legacy non-ULID demo fixtures
    // are marked. A demo-email row with a 30-character `usr_` ULID is a real
    // operator and stays real. The audit-backed row covers a demo user seeded
    // under another identifier.
    sqlite.exec(`
      insert into users (id,name,email,password_hash,avatar_color,is_agent,created_at)
      values ('usr_ada','Ada','ada@acme.dev','h','#fff',0,'t'),
             ('usr_legacy_sam','Sam','sam@acme.dev','h','#fff',0,'t'),
             ('usr_01ARZ3NDEKTSV4RRFFQ69G5FAV','Real Lin','lin@acme.dev','h','#fff',0,'t'),
             ('usr_seeded','Seeded','seeded@acme.dev','h','#fff',0,'t'),
             ('usr_other','Other','other@example.com','h','#fff',0,'t');
      insert into audit_log (id,actor_user_id,action,subject_type,subject_id,detail,created_at)
      values ('aud_1',null,'seed.user.created','user','usr_seeded','{}','t');
    `);

    migrate(sqlite, migrationsDir);
    expect(hasUserSynthetic(sqlite)).toBe(true);
    const rows = sqlite
      .prepare('select id, is_synthetic from users order by id')
      .all() as Array<{ id: string; is_synthetic: number }>;
    expect(rows).toEqual([
      { id: 'usr_01ARZ3NDEKTSV4RRFFQ69G5FAV', is_synthetic: 0 },
      { id: 'usr_ada', is_synthetic: 1 },
      { id: 'usr_legacy_sam', is_synthetic: 1 },
      { id: 'usr_other', is_synthetic: 0 },
      { id: 'usr_seeded', is_synthetic: 1 },
    ]);
    const audited = sqlite
      .prepare(
        "select subject_id from audit_log where action='migration.0012.user.synthetic' order by subject_id",
      )
      .all() as Array<{ subject_id: string }>;
    expect(audited.map((row) => row.subject_id)).toEqual([
      'usr_ada',
      'usr_legacy_sam',
      'usr_seeded',
    ]);
  });

  it('defaults an existing endpoint to UI so operator-owned rows survive', () => {
    const { sqlite } = createDb(':memory:');
    dir = coreMigrationsUpTo('0004_intake.sql');
    migrate(sqlite, dir);

    sqlite.exec("insert into teams (id,name,slug,created_at) values ('t1','T','t1','t')");
    sqlite.exec(
      `insert into factories (id,uid,team_id,name,alias,created_at,updated_at)
       values ('f1','u-f1','t1','F','f1','t','t')`,
    );
    sqlite.exec(
      `insert into webhook_endpoints (id,uid,factory_id,name,token_hash,auth_mode,created_at,updated_at)
       values ('w1','u-w1','f1','custom','h','token','t','t')`,
    );

    migrate(sqlite, migrationsDir);

    const row = sqlite.prepare("select source from webhook_endpoints where id='w1'").get() as {
      source: string;
    };
    // A row that predates the column cannot be definition-owned, so `UI` is
    // the only safe default: the tree must never delete an operator's endpoint.
    expect(row.source).toBe('UI');
  });
});
