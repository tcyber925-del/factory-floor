import { describe, expect, it } from 'vitest';
import { createDb } from '../../src/db/client';
import { migrate } from '../../src/db/migrate';
import type { Sqlite } from '../../src/db/client';

function migrated(): Sqlite {
  const { sqlite } = createDb(':memory:');
  migrate(sqlite);
  return sqlite;
}

function tableNames(sqlite: Sqlite): string[] {
  return sqlite
    .prepare("select name from sqlite_master where type='table'")
    .all()
    .map((r) => (r as { name: string }).name);
}

function columns(sqlite: Sqlite, table: string): string[] {
  return sqlite
    .prepare(`pragma table_info(${table})`)
    .all()
    .map((r) => (r as { name: string }).name);
}

/** Seeds the factory and agent rows so CHECK constraints, not foreign keys, reject. */
function seedFactory(sqlite: Sqlite): void {
  sqlite
    .prepare("insert into teams (id,name,slug,created_at) values ('t1','T','t','now')")
    .run();
  sqlite
    .prepare(
      "insert into factories (id,uid,team_id,name,alias,created_at,updated_at) values ('f1','fu1','t1','F','f','now','now')",
    )
    .run();
  sqlite
    .prepare(
      "insert into agents (id,uid,factory_id,name,display_name,created_at,updated_at) values ('a1','au1','f1','A','A','now','now')",
    )
    .run();
}

const automationColumns = `id,uid,factory_id,name,provider,event,filters,prompt,enabled,source,created_at,updated_at`;

function insertAutomation(sqlite: Sqlite, provider: string): void {
  sqlite
    .prepare(
      `insert into automations (${automationColumns}) values ('au1','auu1','f1','n',?, 'issues','{}','p',1,'UI','now','now')`,
    )
    .run(provider);
}

describe('intake schema', () => {
  it('creates the five intake tables', () => {
    const names = tableNames(migrated());
    for (const table of [
      'automations',
      'automation_schedules',
      'webhook_endpoints',
      'webhook_deliveries',
      'outbox_messages',
    ]) {
      expect(names).toContain(table);
    }
  });

  it('rejects an invalid automation provider', () => {
    const sqlite = migrated();
    seedFactory(sqlite);
    expect(() => insertAutomation(sqlite, 'BOGUS')).toThrow(/CHECK|constraint/i);
  });

  it('accepts every documented automation provider', () => {
    const sqlite = migrated();
    seedFactory(sqlite);
    for (const provider of [
      'github',
      'slack',
      'linear',
      'jira',
      'gitlab',
      'azure_devops',
      'teams',
      'webhook',
      'schedule',
      'factory',
    ]) {
      expect(() => insertAutomation(sqlite, provider)).not.toThrow();
      sqlite.prepare('delete from automations').run();
    }
  });

  it('rejects an invalid webhook delivery outcome', () => {
    const sqlite = migrated();
    seedFactory(sqlite);
    sqlite
      .prepare(
        `insert into webhook_endpoints (id,uid,factory_id,name,token_hash,auth_mode,created_at,updated_at)
         values ('wh1','whu1','f1','n','hash','token','now','now')`,
      )
      .run();
    expect(() =>
      sqlite
        .prepare(
          `insert into webhook_deliveries (id,uid,endpoint_id,delivery_id,outcome,received_at)
           values ('del1','delu1','wh1','d1','BOGUS','now')`,
        )
        .run(),
    ).toThrow(/CHECK|constraint/i);
  });

  it('rejects an invalid outbox status', () => {
    const sqlite = migrated();
    seedFactory(sqlite);
    sqlite
      .prepare(
        `insert into work_items (id,uid,factory_id,title,prompt,created_at,updated_at)
         values ('w1','wu1','f1','W','p','now','now')`,
      )
      .run();
    expect(() =>
      sqlite
        .prepare(
          `insert into outbox_messages (id,uid,work_item_id,provider,body,status,created_at)
           values ('obx1','obxu1','w1','slack','b','BOGUS','now')`,
        )
        .run(),
    ).toThrow(/CHECK|constraint/i);
  });

  it('rejects an auth mode the webhook schema does not define', () => {
    const sqlite = migrated();
    seedFactory(sqlite);
    expect(() =>
      sqlite
        .prepare(
          `insert into webhook_endpoints (id,uid,factory_id,name,token_hash,auth_mode,created_at,updated_at)
           values ('wh2','whu2','f1','n','hash','BEARER','now','now')`,
        )
        .run(),
    ).toThrow(/CHECK|constraint/i);
  });

  it('rejects a signature scheme the webhook schema does not define', () => {
    const sqlite = migrated();
    seedFactory(sqlite);
    expect(() =>
      sqlite
        .prepare(
          `insert into webhook_endpoints (id,uid,factory_id,name,token_hash,auth_mode,signature_scheme,created_at,updated_at)
           values ('wh3','whu3','f1','n','hash','signature','nonsense','now','now')`,
        )
        .run(),
    ).toThrow(/CHECK|constraint/i);
  });

  it('stores only a webhook token hash, never a plaintext token', () => {
    const cols = columns(migrated(), 'webhook_endpoints');
    expect(cols).toContain('token_hash');
    expect(cols).not.toContain('token');
  });

  it('enforces one inline schedule per automation', () => {
    const sqlite = migrated();
    seedFactory(sqlite);
    insertAutomation(sqlite, 'schedule');
    const insert = () =>
      sqlite
        .prepare(
          `insert into automation_schedules (id,uid,automation_id,cron,next_run_at,created_at,updated_at)
           values (?,?,'au1','0 9 * * *','now','now','now')`,
        )
        .run(`sched_${Math.random()}`, `sched_u_${Math.random()}`);
    insert();
    expect(insert).toThrow(/UNIQUE|constraint/i);
  });
});
