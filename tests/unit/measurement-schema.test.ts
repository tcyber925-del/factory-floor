import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createDb } from '../../src/db/client';
import { migrate } from '../../src/db/migrate';
import { newId } from '../../src/core/ids';

const migrationsDir = fileURLToPath(new URL('../../src/db/migrations', import.meta.url));
const tempDirs: string[] = [];

/** Copies only the named migrations into a temp dir so migrate can stop partway. */
function partialMigrationsDir(names: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), 'mig-'));
  tempDirs.push(dir);
  for (const name of names) copyFileSync(join(migrationsDir, name), join(dir, name));
  return dir;
}

type Sqlite = ReturnType<typeof createDb>['sqlite'];

function tableNames(sqlite: Sqlite): string[] {
  return sqlite
    .prepare("select name from sqlite_master where type='table'")
    .all()
    .map((row) => (row as { name: string }).name);
}

/** Seed the Phase 1-4 rows the eight new tables point at. */
function seedBase(sqlite: Sqlite): void {
  sqlite.prepare("insert into teams (id,name,slug,created_at) values ('t1','T','t','now')").run();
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
  sqlite
    .prepare(
      "insert into work_items (id,uid,factory_id,title,prompt,created_at,updated_at) values ('w1','wu1','f1','W','p','now','now')",
    )
    .run();
  sqlite
    .prepare(
      "insert into runs (id,uid,factory_id,work_item_id,agent_id,title,prompt,stage,harness,queued_at,created_at,updated_at) values ('r1','ru1','f1','w1','a1','t','p','IMPLEMENT','demo','now','now','now')",
    )
    .run();
}

function insertScorer(sqlite: Sqlite, id = 'sc1'): void {
  sqlite
    .prepare(
      'insert into scorers (id,uid,factory_id,name,passing_score) values (?,?,?,?,?)',
    )
    .run(id, `${id}-uid`, 'f1', id, 0.5);
}

function insertScorerResult(
  sqlite: Sqlite,
  values: { id: string; classification?: string; score: number },
): void {
  insertScorer(sqlite);
  sqlite
    .prepare(
      'insert into scorer_results (id,scorer_id,run_id,classification,score,passing,reasoning,created_at) values (?,?,?,?,?,?,?,?)',
    )
    .run(
      values.id,
      'sc1',
      'r1',
      values.classification ?? 'GOOD',
      values.score,
      1,
      'ok',
      '2026-01-01T00:00:00.000Z',
    );
}

function insertBenchmarkRun(sqlite: Sqlite, id: string, status = 'QUEUED'): void {
  sqlite
    .prepare("insert into benchmarks (id,uid,factory_id,name,agent_id) values ('bm1','bm1-uid','f1','B','a1')")
    .run();
  sqlite
    .prepare(
      'insert into benchmark_runs (id,uid,benchmark_id,status) values (?,?,?,?)',
    )
    .run(id, `${id}-uid`, 'bm1', status);
}

describe('measurement schema', () => {
  it('creates the eight Phase 5 tables', () => {
    const { sqlite } = createDb(':memory:');
    migrate(sqlite);
    const names = tableNames(sqlite);
    for (const table of [
      'scorers',
      'scorer_results',
      'benchmarks',
      'benchmark_tasks',
      'benchmark_runs',
      'benchmark_trials',
      'self_improvement_proposals',
      'metrics_daily',
    ]) {
      expect(names).toContain(table);
    }
  });

  it('stores scorer_results.score as a real constrained to 0..1', () => {
    const { sqlite } = createDb(':memory:');
    migrate(sqlite);
    seedBase(sqlite);

    insertScorerResult(sqlite, { id: 'sr1', score: 0.5 });
    const row = sqlite
      .prepare("select score, typeof(score) as kind from scorer_results where id='sr1'")
      .get() as { score: number; kind: string };
    expect(row.score).toBe(0.5);
    expect(row.kind).toBe('real');

    expect(() => insertScorerResult(sqlite, { id: 'sr2', score: 1.01 })).toThrow(/CHECK|constraint/i);
    expect(() => insertScorerResult(sqlite, { id: 'sr3', score: -0.01 })).toThrow(/CHECK|constraint/i);
  });

  it('leaves scorer_results.classification with no database enum', () => {
    const { sqlite } = createDb(':memory:');
    migrate(sqlite);
    seedBase(sqlite);

    // Classification is validated in the application against the owning
    // scorer's label set, so any text value is accepted by the database.
    insertScorerResult(sqlite, { id: 'sr1', classification: 'NOT_A_LABEL', score: 0.4 });
    const row = sqlite
      .prepare("select classification from scorer_results where id='sr1'")
      .get() as { classification: string };
    expect(row.classification).toBe('NOT_A_LABEL');

    const tableSql = sqlite
      .prepare("select sql from sqlite_master where name='scorer_results'")
      .get() as { sql: string };
    expect(tableSql.sql).not.toMatch(/classification[^,]*check/i);
  });

  it('rejects a benchmark_runs status outside the enum', () => {
    const { sqlite } = createDb(':memory:');
    migrate(sqlite);
    seedBase(sqlite);

    insertBenchmarkRun(sqlite, 'br1', 'RUNNING');
    expect(() => insertBenchmarkRun(sqlite, 'br2', 'BOGUS')).toThrow(/CHECK|constraint/i);
  });

  it('rejects a benchmark_trials status outside the enum and allows a null error', () => {
    const { sqlite } = createDb(':memory:');
    migrate(sqlite);
    seedBase(sqlite);
    insertBenchmarkRun(sqlite, 'br1');
    sqlite
      .prepare(
        "insert into benchmark_tasks (id,benchmark_id,name,prompt) values ('bt1','bm1','T','P')",
      )
      .run();

    sqlite
      .prepare(
        "insert into benchmark_trials (id,benchmark_run_id,task_id,status) values ('trl1','br1','bt1','PENDING')",
      )
      .run();
    const row = sqlite
      .prepare("select error from benchmark_trials where id='trl1'")
      .get() as { error: string | null };
    expect(row.error).toBeNull();

    expect(() =>
      sqlite
        .prepare(
          "insert into benchmark_trials (id,benchmark_run_id,task_id,status) values ('trl2','br1','bt1','BOGUS')",
        )
        .run(),
    ).toThrow(/CHECK|constraint/i);
  });

  it('rejects a self_improvement_proposals status outside the enum', () => {
    const { sqlite } = createDb(':memory:');
    migrate(sqlite);
    seedBase(sqlite);

    const insert = (id: string, status: string, groupKey: string) =>
      sqlite
        .prepare(
          'insert into self_improvement_proposals (id,uid,factory_id,status,summary,created_at,group_key) values (?,?,?,?,?,?,?)',
        )
        .run(id, `${id}-uid`, 'f1', status, 's', 'now', groupKey);

    insert('sip1', 'OPEN', 'k1');
    expect(() => insert('sip2', 'BOGUS', 'k2')).toThrow(/CHECK|constraint/i);
  });

  it('enforces a unique group_key per factory', () => {
    const { sqlite } = createDb(':memory:');
    migrate(sqlite);
    seedBase(sqlite);

    const insert = (id: string, groupKey: string) =>
      sqlite
        .prepare(
          'insert into self_improvement_proposals (id,uid,factory_id,status,summary,created_at,group_key) values (?,?,?,?,?,?,?)',
        )
        .run(id, `${id}-uid`, 'f1', 'OPEN', 's', 'now', groupKey);

    insert('sip1', 'scorer:agent:pattern');
    expect(() => insert('sip2', 'scorer:agent:pattern')).toThrow(/UNIQUE|constraint/i);
    insert('sip3', 'other-group');
  });

  it('enforces a unique metrics_daily row per factory and date', () => {
    const { sqlite } = createDb(':memory:');
    migrate(sqlite);
    seedBase(sqlite);

    const insert = (id: string, date: string) =>
      sqlite
        .prepare(
          'insert into metrics_daily (id,factory_id,date,updated_at) values (?,?,?,?)',
        )
        .run(id, 'f1', date, 'now');

    insert('md1', '2026-01-01');
    expect(() => insert('md2', '2026-01-01')).toThrow(/UNIQUE|constraint/i);
    insert('md3', '2026-01-02');
  });

  it('enforces one scorer_result per scorer and run', () => {
    const { sqlite } = createDb(':memory:');
    migrate(sqlite);
    seedBase(sqlite);

    insertScorerResult(sqlite, { id: 'sr1', score: 0.5 });
    // A second row for the same (scorer, run) would break dispatch idempotency.
    expect(() => insertScorerResult(sqlite, { id: 'sr2', score: 0.9 })).toThrow(/UNIQUE|constraint/i);
  });

  it('defaults benchmark_runs.concurrency to 1', () => {
    const { sqlite } = createDb(':memory:');
    migrate(sqlite);
    seedBase(sqlite);
    insertBenchmarkRun(sqlite, 'br1');
    const row = sqlite
      .prepare("select concurrency from benchmark_runs where id='br1'")
      .get() as { concurrency: number };
    expect(row.concurrency).toBe(1);
  });

  it('upgrades a 0005-era database without losing data', () => {
    const { sqlite } = createDb(':memory:');
    const early = partialMigrationsDir([
      '0001_foundation.sql',
      '0002_domain.sql',
      '0003_orchestrator.sql',
      '0004_intake.sql',
      '0005_webhook_source.sql',
    ]);
    migrate(sqlite, early);
    seedBase(sqlite);
    sqlite
      .prepare(
        "insert into webhook_endpoints (id,uid,factory_id,name,token_hash,auth_mode,created_at,updated_at) values ('we1','we1-uid','f1','github','h','token','now','now')",
      )
      .run();

    migrate(sqlite);

    expect(tableNames(sqlite)).toContain('scorers');
    const run = sqlite.prepare("select * from runs where id='r1'").get() as Record<string, unknown> | undefined;
    expect(run?.uid).toBe('ru1');
    const endpoint = sqlite
      .prepare("select * from webhook_endpoints where id='we1'")
      .get() as Record<string, unknown> | undefined;
    expect(endpoint?.source).toBe('UI');
    sqlite.close();
  });
});

describe('measurement id prefixes', () => {
  it('adds the new prefixed ULIDs without changing the existing ones', () => {
    expect(newId.scorer().startsWith('sc_')).toBe(true);
    expect(newId.benchmark().startsWith('bm_')).toBe(true);
    expect(newId.scorerResult().startsWith('scr_')).toBe(true);
    expect(newId.benchmarkTask().startsWith('bmt_')).toBe(true);
    expect(newId.benchmarkRun().startsWith('bmr_')).toBe(true);
    expect(newId.benchmarkTrial().startsWith('bmtl_')).toBe(true);
    expect(newId.selfImprovementProposal().startsWith('sip_')).toBe(true);
    expect(newId.metricsDaily().startsWith('md_')).toBe(true);
  });
});

afterEach(() => {
  while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});
