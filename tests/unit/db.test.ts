import { describe, expect, it } from 'vitest';
import { createDb } from '../../src/db/client';
import { migrate } from '../../src/db/migrate';

describe('migrations', () => {
  it('creates the foundation tables and enforces foreign keys', () => {
    const { sqlite } = createDb(':memory:');
    migrate(sqlite);
    const names = sqlite
      .prepare("select name from sqlite_master where type = 'table'")
      .all()
      .map((row) => (row as { name: string }).name);
    expect(names).toEqual(
      expect.arrayContaining([
        'teams',
        'users',
        'team_memberships',
        'sessions',
        'api_keys',
        'factories',
        'factory_members',
        'audit_log',
        '_migrations',
      ]),
    );
    expect(sqlite.pragma('foreign_keys', { simple: true })).toBe(1);
    sqlite.close();
  });

  it('applies the v1 pull-request factory index migration', () => {
    const { sqlite } = createDb(':memory:');
    migrate(sqlite);
    const applied = sqlite
      .prepare('select 1 from _migrations where name = ?')
      .get('0008_v1_pull_requests_factory_idx.sql');
    expect(applied).toBeTruthy();
    const index = sqlite
      .prepare("select name from sqlite_master where type = 'index' and name = ?")
      .get('pull_requests_factory_created_idx');
    expect(index).toBeTruthy();
    sqlite.close();
  });

  it('applies the v1 work-item paging index migration', () => {
    const { sqlite } = createDb(':memory:');
    migrate(sqlite);
    const applied = sqlite
      .prepare('select 1 from _migrations where name = ?')
      .get('0009_v1_tasks_factory_created_idx.sql');
    expect(applied).toBeTruthy();
    const index = sqlite
      .prepare("select name from sqlite_master where type = 'index' and name = ?")
      .get('work_items_factory_created_idx');
    expect(index).toBeTruthy();
    sqlite.close();
  });

  it('applies the v1 inbox paging index migration', () => {
    const { sqlite } = createDb(':memory:');
    migrate(sqlite);
    const applied = sqlite
      .prepare('select 1 from _migrations where name = ?')
      .get('0011_v1_inbox_user_created_idx.sql');
    expect(applied).toBeTruthy();
    const index = sqlite
      .prepare("select name from sqlite_master where type = 'index' and name = ?")
      .get('attention_user_created_idx');
    expect(index).toBeTruthy();
    sqlite.close();
  });
});
