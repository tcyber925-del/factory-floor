import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  computeScorerMetrics,
  createScorer,
  dispatchScorer,
  listScorerResults,
  maybeSample,
  samplingBucket,
  shouldSample,
  validateScorerLabels,
} from '../../src/core/scorers';
import { getRun } from '../../src/core/runs';
import { createDb } from '../../src/db/client';
import { migrate } from '../../src/db/migrate';
import { auditLog } from '../../src/db/schema';
import type { ScorerDto } from '../../src/shared/types';

const START = '2026-01-01T00:00:00.000Z';

function fixture() {
  const { sqlite, db } = createDb(':memory:');
  migrate(sqlite);
  sqlite.exec(`
    insert into teams (id,name,slug,created_at) values ('team_demo','Acme','acme','${START}');
    insert into users (id,name,email,password_hash,avatar_color,created_at)
      values ('usr_1','Ada','ada@acme.dev','x','#000','${START}');
    insert into factories (id,uid,team_id,name,alias,created_at,updated_at) values
      ('fac_1','factory-1','team_demo','Payments','payments','${START}','${START}');
    insert into agents (id,uid,factory_id,name,display_name,agent_type,created_at,updated_at) values
      ('agt_impl','${randomUUID()}','fac_1','implementer','Implementer','IMPLEMENT','${START}','${START}'),
      ('agt_rev','${randomUUID()}','fac_1','reviewer','Reviewer','REVIEW','${START}','${START}');
    insert into work_items (id,uid,factory_id,title,prompt,created_at,updated_at)
      values ('wi_1','${randomUUID()}','fac_1','Work','Do the work','${START}','${START}');
  `);

  function addRun(input: {
    id: string;
    status?: string;
    agentId?: string;
    metadata?: string;
    queuedAt?: string;
  }): string {
    const queuedAt = input.queuedAt ?? START;
    sqlite
      .prepare(
        `insert into runs (id,uid,factory_id,work_item_id,agent_id,title,prompt,stage,status,
           source,harness,model,cost_cents,queued_at,finished_at,created_at,updated_at,metadata)
         values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        input.id,
        randomUUID(),
        'fac_1',
        'wi_1',
        input.agentId ?? 'agt_impl',
        input.id,
        input.id,
        'IMPLEMENT',
        input.status ?? 'SUCCEEDED',
        'MANUAL',
        'demo',
        'gpt-5',
        10,
        queuedAt,
        queuedAt,
        queuedAt,
        queuedAt,
        input.metadata ?? '{}',
      );
    return getRun(db, input.id)!.id;
  }

  function addArtifact(runId: string, kind: string, name: string, content: string): void {
    sqlite
      .prepare(
        `insert into artifacts (id,uid,run_id,work_item_id,kind,name,content,mime,sha256,created_at)
         values (?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(`art_${randomUUID()}`, randomUUID(), runId, 'wi_1', kind, name, content, 'text/plain', '0'.repeat(64), START);
  }

  return { sqlite, db, addRun, addArtifact };
}

const LABELS = [
  { value: 'poor', description: '', score: 0 },
  { value: 'fair', description: '', score: 0.5 },
  { value: 'good', description: '', score: 0.75 },
  { value: 'excellent', description: '', score: 1 },
];

function baseScorer(overrides: Partial<Parameters<typeof createScorer>[1]> = {}) {
  return {
    factoryId: 'fac_1',
    name: `Quality ${randomUUID()}`,
    labels: LABELS,
    passingScore: 0.5,
    samplingRate: 100,
    agentNames: ['implementer'],
    ...overrides,
  };
}

function makeScorer(db: ReturnType<typeof fixture>['db'], overrides: Partial<Parameters<typeof createScorer>[1]> = {}): ScorerDto {
  return createScorer(db, baseScorer(overrides));
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('scorer label validation', () => {
  it('rejects empty and oversized label sets', () => {
    expect(() => validateScorerLabels([], 0.5)).toThrow(/at least one label/);
    const many = Array.from({ length: 21 }, (_, index) => ({ value: `l${index}`, description: '', score: index / 20 }));
    expect(() => validateScorerLabels(many, 0.5)).toThrow(/at most 20 labels/);
  });

  it('rejects duplicate values, out-of-range scores, and bad passing scores', () => {
    expect(() =>
      validateScorerLabels(
        [
          { value: 'same', description: '', score: 0.1 },
          { value: 'same', description: '', score: 0.9 },
        ],
        0.5,
      ),
    ).toThrow(/unique/);
    expect(() => validateScorerLabels([{ value: 'bad', description: '', score: 1.1 }], 0.5)).toThrow(
      /between 0 and 1/,
    );
    expect(() => validateScorerLabels(LABELS, 2)).toThrow(/passingScore/);
  });

  it('requires a label on each side of the passing score', () => {
    expect(() =>
      validateScorerLabels(
        [
          { value: 'low', description: '', score: 0.2 },
          { value: 'also-low', description: '', score: 0.3 },
        ],
        0.5,
      ),
    ).toThrow(/at or above passingScore/);
    expect(() =>
      validateScorerLabels(
        [
          { value: 'high', description: '', score: 0.6 },
          { value: 'higher', description: '', score: 0.9 },
        ],
        0.5,
      ),
    ).toThrow(/below passingScore/);
  });

  it('reports each violation as a 400 invalid_request', () => {
    expect(() => validateScorerLabels([], 0.5)).toThrow(
      expect.objectContaining({ statusCode: 400, code: 'invalid_request' }),
    );
  });
});

describe('deterministic sampling', () => {
  it('never selects at 0 and always selects at 100', () => {
    expect(shouldSample('sc_1', 'run_1', 0)).toBe(false);
    expect(shouldSample('sc_1', 'run_1', 100)).toBe(true);
  });

  it('is stable for the same pair and follows the bucket threshold', () => {
    const bucket = samplingBucket('sc_1', 'run_1');
    expect(samplingBucket('sc_1', 'run_1')).toBe(bucket);
    expect(shouldSample('sc_1', 'run_1', bucket)).toBe(false);
    expect(shouldSample('sc_1', 'run_1', bucket + 1)).toBe(true);
  });
});

describe('maybeSample', () => {
  it('creates one result for a terminal run whose agent is selected', () => {
    const { sqlite, db, addRun } = fixture();
    const scorer = makeScorer(db);
    const runId = addRun({ id: 'run_1' });

    const results = maybeSample(db, getRun(db, runId)!);
    expect(results).toHaveLength(1);
    expect(results[0]?.classification).toBe('poor');
    expect(listScorerResults(db, scorer.id).total).toBe(1);
    sqlite.close();
  });

  it('reuses the persisted result and writes no second audit when called again', () => {
    const { sqlite, db, addRun } = fixture();
    const scorer = makeScorer(db);
    const runId = addRun({ id: 'run_1' });

    const first = maybeSample(db, getRun(db, runId)!);
    const second = maybeSample(db, getRun(db, runId)!);
    expect(first).toHaveLength(1);
    expect(second).toHaveLength(1);
    expect(second[0]?.id).toBe(first[0]?.id);
    expect(second[0]).toEqual(first[0]);

    const { results, total } = listScorerResults(db, scorer.id);
    expect(total).toBe(1);
    expect(results[0]?.id).toBe(first[0]?.id);
    const audits = db.select().from(auditLog).where(eq(auditLog.action, 'scorer.results_sampled')).all();
    expect(audits).toHaveLength(1);
    sqlite.close();
  });

  it('does nothing for an in-progress run', () => {
    const { sqlite, db, addRun } = fixture();
    const scorer = makeScorer(db);
    const runId = addRun({ id: 'run_1', status: 'INPROGRESS' });

    expect(maybeSample(db, getRun(db, runId)!)).toEqual([]);
    expect(listScorerResults(db, scorer.id).total).toBe(0);
    sqlite.close();
  });

  it('adds a scorer created after the first sampling pass', () => {
    const { sqlite, db, addRun } = fixture();
    makeScorer(db, { name: 'First' });
    const runId = addRun({ id: 'run_1' });

    expect(maybeSample(db, getRun(db, runId)!)).toHaveLength(1);
    makeScorer(db, { name: 'Second' });
    const secondPass = maybeSample(db, getRun(db, runId)!);
    expect(secondPass).toHaveLength(2);
    expect(new Set(secondPass.map((result) => result.id)).size).toBe(2);
    const audits = db.select().from(auditLog).where(eq(auditLog.action, 'scorer.results_sampled')).all();
    expect(audits).toHaveLength(2);
    sqlite.close();
  });

  it('skips a disabled scorer and a scorer whose agent list excludes the run agent', () => {
    const { sqlite, db, addRun } = fixture();
    const disabled = makeScorer(db, { enabled: false });
    const otherAgent = makeScorer(db, { agentNames: ['reviewer'] });
    const runId = addRun({ id: 'run_1' });

    expect(maybeSample(db, getRun(db, runId)!)).toEqual([]);
    expect(listScorerResults(db, disabled.id).total).toBe(0);
    expect(listScorerResults(db, otherAgent.id).total).toBe(0);
    sqlite.close();
  });

  it('bypasses a benchmark trial run', () => {
    const { sqlite, db, addRun } = fixture();
    const scorer = makeScorer(db);
    const runId = addRun({ id: 'run_1', metadata: JSON.stringify({ benchmarkRunId: 'bmr_1' }) });

    expect(maybeSample(db, getRun(db, runId)!)).toEqual([]);
    expect(listScorerResults(db, scorer.id).total).toBe(0);
    sqlite.close();
  });

  it('records the sampling projection once for every selected scorer', () => {
    const { sqlite, db, addRun } = fixture();
    makeScorer(db, { name: 'First' });
    makeScorer(db, { name: 'Second' });
    const runId = addRun({ id: 'run_1' });

    const results = maybeSample(db, getRun(db, runId)!);
    expect(results).toHaveLength(2);
    const audits = db.select().from(auditLog).where(eq(auditLog.action, 'scorer.results_sampled')).all();
    expect(audits).toHaveLength(1);
    expect(JSON.parse(audits[0]?.detail ?? '{}')).toMatchObject({
      projection: 'scorer_results',
      trigger: 'run_finished',
    });
    sqlite.close();
  });

  it('keeps other results when one scorer row is malformed', () => {
    const { sqlite, db, addRun } = fixture();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const good = makeScorer(db);
    sqlite
      .prepare(
        `insert into scorers (id,uid,factory_id,name,labels,passing_score,sampling_rate,agent_names)
         values (?,?,?,?,?,?,?,?)`,
      )
      .run('sc_bad', randomUUID(), 'fac_1', 'Broken', 'not-json', 0.5, 100, '["implementer"]');
    const runId = addRun({ id: 'run_1' });

    const results = maybeSample(db, getRun(db, runId)!);
    expect(results).toHaveLength(1);
    expect(listScorerResults(db, good.id).total).toBe(1);
    expect(listScorerResults(db, 'sc_bad').total).toBe(0);
    expect(getRun(db, runId)?.status).toBe('SUCCEEDED');
    sqlite.close();
  });
});

describe('dispatchScorer', () => {
  it('replaces the prior sampled result for the same scorer and run', () => {
    const { sqlite, db, addRun, addArtifact } = fixture();
    const scorer = makeScorer(db);
    const runId = addRun({ id: 'run_1' });

    const sampled = maybeSample(db, getRun(db, runId)!)[0];
    expect(sampled?.score).toBe(0);

    addArtifact(runId, 'TEST_OUTPUT', 'test-output.txt', '$ npm test\nAll tests passed');
    addArtifact(runId, 'DIFF', 'change.diff', 'diff --git a/src/a.ts b/src/a.ts\n+++ b/src/a.ts');

    const dispatched = dispatchScorer(db, scorer.id, runId, 'usr_1');
    expect(dispatched.score).toBeGreaterThan(sampled?.score ?? 0);
    const { results, total } = listScorerResults(db, scorer.id);
    expect(total).toBe(1);
    expect(results[0]?.score).toBe(dispatched.score);
    sqlite.close();
  });

  it('refuses to score a non-terminal run', () => {
    const { sqlite, db, addRun } = fixture();
    const scorer = makeScorer(db);
    const runId = addRun({ id: 'run_1', status: 'INPROGRESS' });

    expect(() => dispatchScorer(db, scorer.id, runId)).toThrow(
      expect.objectContaining({ statusCode: 409 }),
    );
    sqlite.close();
  });

  it('writes an audit row for a user-initiated dispatch', () => {
    const { sqlite, db, addRun } = fixture();
    const scorer = makeScorer(db);
    const runId = addRun({ id: 'run_1' });

    dispatchScorer(db, scorer.id, runId, 'usr_1');
    const audits = db.select().from(auditLog).where(eq(auditLog.action, 'scorer.dispatched')).all();
    expect(audits).toHaveLength(1);
    expect(audits[0]?.actorUserId).toBe('usr_1');
    sqlite.close();
  });

  it('returns the persisted result id on repeated dispatch and audits that id', () => {
    const { sqlite, db, addRun } = fixture();
    const scorer = makeScorer(db);
    const runId = addRun({ id: 'run_1' });

    const first = dispatchScorer(db, scorer.id, runId, 'usr_1');
    const second = dispatchScorer(db, scorer.id, runId, 'usr_1');
    expect(second.id).toBe(first.id);

    const { results, total } = listScorerResults(db, scorer.id);
    expect(total).toBe(1);
    expect(results[0]?.id).toBe(first.id);

    const audits = db.select().from(auditLog).where(eq(auditLog.action, 'scorer.dispatched')).all();
    expect(audits).toHaveLength(2);
    expect(audits[0]?.subjectId).toBe(first.id);
    expect(audits[1]?.subjectId).toBe(first.id);
    sqlite.close();
  });

  it('does not touch the run row', () => {
    const { sqlite, db, addRun } = fixture();
    const scorer = makeScorer(db);
    const runId = addRun({ id: 'run_1' });

    dispatchScorer(db, scorer.id, runId);
    expect(getRun(db, runId)?.status).toBe('SUCCEEDED');
    sqlite.close();
  });
});

describe('computeScorerMetrics', () => {
  it('aggregates classifications and excludes benchmark trial runs', () => {
    const { sqlite, db, addRun } = fixture();
    const scorer = makeScorer(db);
    addRun({ id: 'run_1' });
    addRun({ id: 'run_2' });
    addRun({ id: 'run_trial', metadata: JSON.stringify({ benchmarkRunId: 'bmr_1' }) });

    for (const id of ['run_1', 'run_2', 'run_trial']) {
      dispatchScorer(db, scorer.id, id);
    }
    const metrics = computeScorerMetrics(db, scorer);
    expect(metrics.total).toBe(2);
    expect(metrics.classifications).toEqual({ poor: 2 });
    expect(metrics.medianScore).toBe(0);
    sqlite.close();
  });
});
