import { describe, expect, it } from 'vitest';
import { createDb } from '../../src/db/client';
import { migrate } from '../../src/db/migrate';

function fresh() {
  const { sqlite } = createDb(':memory:');
  migrate(sqlite);
  sqlite.prepare(
    "insert into teams (id, name, slug, created_at) values ('team_demo','Acme','acme','2026-01-01T00:00:00.000Z')",
  ).run();
  sqlite.prepare(
    `insert into factories (id, uid, team_id, name, alias, created_at, updated_at)
     values ('fac_1','factory-1','team_demo','Payments','payments','2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z')`,
  ).run();
  return sqlite;
}

const agent = (id: string, name: string, type = 'CUSTOM', model = 'auto', harness: string | null = null) =>
  `insert into agents (id, uid, factory_id, name, display_name, agent_type, model, harness, created_at, updated_at)
   values ('${id}','${id}','fac_1','${name}','${name}','${type}',${model ? `'${model}'` : 'null'},${harness ? `'${harness}'` : 'null'},'2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z')`;

describe('domain migration', () => {
  it('creates every Phase 2 table', () => {
    const sqlite = fresh();
    const names = sqlite
      .prepare("select name from sqlite_master where type = 'table'")
      .all()
      .map((row) => (row as { name: string }).name);
    expect(names).toEqual(
      expect.arrayContaining([
        'repositories', 'runners', 'environments', 'secrets', 'agents', 'agent_secrets',
        'mcp_servers', 'agent_mcp_servers', 'routers', 'skills', 'integrations',
        'work_items', 'conversations', 'factory_files', 'config_checks',
      ]),
    );
    sqlite.close();
  });

  it('enforces one foreman per factory', () => {
    const sqlite = fresh();
    sqlite.exec(agent('agt_1', 'foreman', 'FOREMAN'));
    expect(() => sqlite.exec(agent('agt_2', 'other', 'FOREMAN'))).toThrow(/UNIQUE/);
    sqlite.close();
  });

  it('rejects model and harness together', () => {
    const sqlite = fresh();
    expect(() => sqlite.exec(agent('agt_1', 'agent', 'CUSTOM', 'auto', 'oz'))).toThrow(/CHECK/);
    sqlite.close();
  });

  it('allows one primary repository and one file per path', () => {
    const sqlite = fresh();
    const repo = (id: string, primary: number) =>
      `insert into repositories (id, factory_id, owner, name, is_primary, created_at)
       values ('${id}','fac_1','acme','${id}',${primary},'2026-01-01T00:00:00.000Z')`;
    sqlite.exec(repo('repo_1', 1));
    expect(() => sqlite.exec(repo('repo_2', 1))).toThrow(/UNIQUE/);
    sqlite.exec(repo('repo_2', 0));

    sqlite.exec(
      `insert into factory_files (id, factory_id, path, content, sha256, updated_at)
       values ('ff_1','fac_1','factory.yaml','schemaVersion: v1alpha1','x','2026-01-01T00:00:00.000Z')`,
    );
    expect(() =>
      sqlite.exec(
        `insert into factory_files (id, factory_id, path, content, sha256, updated_at)
         values ('ff_2','fac_1','factory.yaml','again','y','2026-01-01T00:00:00.000Z')`,
      ),
    ).toThrow(/UNIQUE/);
    sqlite.close();
  });

  it('cascades factory deletion through the domain tables', () => {
    const sqlite = fresh();
    sqlite.exec(agent('agt_1', 'foreman', 'FOREMAN'));
    sqlite.exec(
      `insert into work_items (id, uid, factory_id, title, prompt, created_at, updated_at)
       values ('wi_1','11111111-1111-4111-8111-111111111111','fac_1','t','p','2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z')`,
    );
    sqlite.prepare("delete from factories where id = 'fac_1'").run();
    expect((sqlite.prepare('select count(*) as n from agents').get() as { n: number }).n).toBe(0);
    expect((sqlite.prepare('select count(*) as n from work_items').get() as { n: number }).n).toBe(0);
    sqlite.close();
  });
});
