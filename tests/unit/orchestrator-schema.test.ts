import { describe, expect, it } from 'vitest';
import { createDb } from '../../src/db/client';
import { migrate } from '../../src/db/migrate';

function tableNames(sqlite: ReturnType<typeof createDb>['sqlite']): string[] {
  return sqlite
    .prepare("select name from sqlite_master where type='table'")
    .all()
    .map((r) => (r as { name: string }).name);
}

describe('orchestrator schema', () => {
  it('creates the run, event, artifact, PR, review, question, and attention tables', () => {
    const { sqlite } = createDb(':memory:');
    migrate(sqlite);
    const names = tableNames(sqlite);
    for (const t of [
      'runs',
      'run_events',
      'artifacts',
      'pull_requests',
      'spec_reviews',
      'questions',
      'attention_items',
    ]) {
      expect(names).toContain(t);
    }
  });

  it('gives conversations.run_id a foreign key to runs', () => {
    const { sqlite } = createDb(':memory:');
    migrate(sqlite);
    const sql = sqlite
      .prepare("select sql from sqlite_master where name='conversations'")
      .get() as { sql: string };
    expect(sql.sql).toContain('run_id');
    expect(sql.sql).toMatch(/run_id text references runs\(id\)/);
  });

  it('rejects an invalid run status', () => {
    const { sqlite } = createDb(':memory:');
    migrate(sqlite);
    // Seed the referenced rows so the CHECK constraint, not a foreign key,
    // is what rejects the insert.
    sqlite
      .prepare(
        "insert into teams (id,name,slug,created_at) values ('t1','T','t','now')",
      )
      .run();
    sqlite
      .prepare(
        "insert into factories (id,uid,team_id,name,alias,created_at,updated_at) values ('f1','fu1','t1','F','f','now','now')",
      )
      .run();
    sqlite
      .prepare(
        "insert into work_items (id,uid,factory_id,title,prompt,created_at,updated_at) values ('w1','wu1','f1','W','p','now','now')",
      )
      .run();
    sqlite
      .prepare(
        "insert into agents (id,uid,factory_id,name,display_name,created_at,updated_at) values ('a1','au1','f1','A','A','now','now')",
      )
      .run();
    expect(() =>
      sqlite
        .prepare(
          "insert into runs (id,uid,factory_id,work_item_id,agent_id,title,prompt,stage,status,source,harness,queued_at,created_at,updated_at) values ('r1','u1','f1','w1','a1','t','p','IMPLEMENT','BOGUS','MANUAL','demo','now','now','now')",
        )
        .run(),
    ).toThrow(/CHECK|constraint/i);
  });

  it('enforces the conversations.run_id foreign key', () => {
    const { sqlite } = createDb(':memory:');
    migrate(sqlite);
    sqlite
      .prepare(
        "insert into teams (id,name,slug,created_at) values ('t1','T','t','now')",
      )
      .run();
    sqlite
      .prepare(
        "insert into factories (id,uid,team_id,name,alias,created_at,updated_at) values ('f1','fu1','t1','F','f','now','now')",
      )
      .run();
    sqlite
      .prepare(
        "insert into work_items (id,uid,factory_id,title,prompt,created_at,updated_at) values ('w1','wu1','f1','W','p','now','now')",
      )
      .run();
    expect(() =>
      sqlite
        .prepare(
          "insert into conversations (id,work_item_id,run_id,role,content,created_at) values ('c1','w1','run_missing','USER','hi','now')",
        )
        .run(),
    ).toThrow(/FOREIGN KEY/i);
  });
});
