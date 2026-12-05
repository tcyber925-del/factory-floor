import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { judgeLive } from '../../src/core/live/judge';
import { eq } from 'drizzle-orm';
import { createArtifact, listArtifactsForRun } from '../../src/core/artifacts';
import { cancelBenchmarkRun, handleTrialRunFinished } from '../../src/core/benchmarks';
import { getRun } from '../../src/core/runs';
import {
  assertScorerVerdict,
  createScorer,
  dispatchScorer,
  listScorerResults,
  maybeSample,
  updateScorer,
  type ScorerJudgeConfig,
} from '../../src/core/scorers';
import type { Db } from '../../src/db/client';
import { createDb } from '../../src/db/client';
import { scorerResults } from '../../src/db/schema';
import { migrate } from '../../src/db/migrate';
import type { ScorerDto } from '../../src/shared/types';

const START = '2026-01-01T00:00:00.000Z';
const SECRET = 'sk-live-judge-secret';

const LABELS = [
  { value: 'poor', description: '', score: 0 },
  { value: 'fair', description: '', score: 0.5 },
  { value: 'good', description: '', score: 0.75 },
  { value: 'excellent', description: '', score: 1 },
];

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
      ('agt_impl','${randomUUID()}','fac_1','implementer','Implementer','IMPLEMENT','${START}','${START}');
    insert into work_items (id,uid,factory_id,title,prompt,created_at,updated_at)
      values ('wi_1','${randomUUID()}','fac_1','Work','Do the work','${START}','${START}');
  `);

  function addRun(id: string): string {
    sqlite
      .prepare(
        `insert into runs (id,uid,factory_id,work_item_id,agent_id,title,prompt,stage,status,
           source,harness,model,cost_cents,queued_at,finished_at,created_at,updated_at,metadata)
         values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        id,
        randomUUID(),
        'fac_1',
        'wi_1',
        'agt_impl',
        id,
        id,
        'IMPLEMENT',
        'SUCCEEDED',
        'MANUAL',
        'demo',
        'gpt-5',
        10,
        START,
        START,
        START,
        START,
        '{}',
      );
    return getRun(db, id)!.id;
  }

  return { sqlite, db, addRun };
}

function makeScorer(
  db: Db,
  overrides: Partial<Parameters<typeof createScorer>[1]> = {},
): ScorerDto {
  return createScorer(db, {
    factoryId: 'fac_1',
    name: `Quality ${randomUUID()}`,
    labels: LABELS,
    passingScore: 0.5,
    samplingRate: 100,
    agentNames: ['implementer'],
    model: 'judge-model',
    instructions: 'Grade strictly against the labels.',
    ...overrides,
  });
}

function judgeConfig(overrides: Partial<ScorerJudgeConfig> = {}): ScorerJudgeConfig {
  return {
    liveMode: true,
    openaiBaseUrl: 'https://judge.test/v1',
    openaiApiKey: SECRET,
    ...overrides,
  };
}

interface CapturedRequest {
  url: string;
  body: unknown;
  headers: Record<string, string>;
}

function stubFetch(reply: (request: CapturedRequest) => Response): {
  requests: CapturedRequest[];
} {
  const requests: CapturedRequest[] = [];
  const stub = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    const captured: CapturedRequest = {
      url: String(input),
      body,
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
    };
    requests.push(captured);
    return reply(captured);
  });
  vi.stubGlobal('fetch', stub);
  return { requests };
}

function completion(content: string): Response {
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** Records transaction boundaries so a test can prove where the provider call ran. */
function trackTransactions(db: Db, timeline: string[]): Db {
  return new Proxy(db, {
    get(target, property, receiver) {
      if (property === 'transaction') {
        return (callback: (tx: Tx) => unknown): unknown => {
          timeline.push('transaction:begin');
          const value = target.transaction((tx) => callback(tx));
          timeline.push('transaction:commit');
          return value;
        };
      }
      const value = Reflect.get(target, property, receiver) as unknown;
      return typeof value === 'function'
        ? (value as (...args: unknown[]) => unknown).bind(target)
        : value;
    },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('judgeLive', () => {
  it('sends the scorer instructions as the system prompt and the scorer model', async () => {
    const { sqlite, db, addRun } = fixture();
    const scorer = makeScorer(db, {
      model: 'judge-model-7',
      instructions: 'You are a strict release reviewer.',
    });
    const run = getRun(db, addRun('run_1'))!;
    const { requests } = stubFetch(() =>
      completion(JSON.stringify({ classification: 'good', reasoning: 'Tests pass and the diff is small.' })),
    );

    const verdict = await judgeLive({
      scorer,
      run,
      artifacts: [],
      secrets: [],
      config: judgeConfig(),
    });

    expect(verdict).toEqual({
      classification: 'good',
      score: 0.75,
      passing: true,
      reasoning: 'Tests pass and the diff is small.',
    });
    // The live verdict is the deterministic judge's contract, unchanged.
    assertScorerVerdict(scorer, verdict);

    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe('https://judge.test/v1/chat/completions');
    expect(requests[0]?.headers.authorization).toBe(`Bearer ${SECRET}`);
    const body = requests[0]?.body as {
      model?: string;
      messages?: Array<{ role?: string; content?: string }>;
    };
    expect(body.model).toBe('judge-model-7');
    expect(body.messages?.[0]).toEqual({
      role: 'system',
      content: 'You are a strict release reviewer.',
    });
    sqlite.close();
  });

  it('redacts a key the provider echoes back inside a successful reasoning', async () => {
    const { sqlite, db, addRun } = fixture();
    const scorer = makeScorer(db);
    const run = getRun(db, addRun('run_1'))!;
    stubFetch(() =>
      completion(
        JSON.stringify({ classification: 'good', reasoning: `checked with key ${SECRET}` }),
      ),
    );

    const verdict = await judgeLive({
      scorer,
      run,
      artifacts: [],
      secrets: [],
      config: judgeConfig(),
    });

    // The verdict is persisted and served by the results route, so a leaked key
    // here is a leaked key everywhere.
    expect(verdict.reasoning).toContain('***');
    expect(verdict.reasoning).not.toContain(SECRET);
    sqlite.close();
  });

  it('caps the total evidence sent to the provider', async () => {
    const { sqlite, db, addRun } = fixture();
    const scorer = makeScorer(db);
    const runId = addRun('run_1');
    const run = getRun(db, runId)!;
    for (let index = 0; index < 8; index += 1) {
      createArtifact(db, {
        runId,
        kind: 'LOG',
        name: `log-${index}.txt`,
        content: 'x'.repeat(20_000),
        dataDir: mkdtempSync(join(tmpdir(), 'judge-artifacts-')),
      });
    }
    const { requests } = stubFetch(() =>
      completion(JSON.stringify({ classification: 'good', reasoning: 'fine' })),
    );

    await judgeLive({
      scorer,
      run,
      artifacts: listArtifactsForRun(db, runId),
      secrets: [],
      config: judgeConfig(),
    });

    const body = requests[0]?.body as { messages?: Array<{ content?: string }> };
    const prompt = body.messages?.[1]?.content ?? '';
    // Eight artifacts of 20k each would be 160k without a total bound.
    expect(prompt.length).toBeLessThan(80_000);
    expect(prompt).toContain('[evidence truncated]');
    sqlite.close();
  });

  it('drops a verdict whose label score the scorer changed during the call', async () => {
    const { sqlite, db, addRun } = fixture();
    const scorer = makeScorer(db);
    const runId = addRun('run_1');
    let edited = false;
    stubFetch(() => {
      // A legal edit: scores stay within 0..1, so the update really lands.
      updateScorer(db, scorer.id, {
        labels: LABELS.map((label) => (label.value === 'good' ? { ...label, score: 0.9 } : label)),
      });
      edited = true;
      return completion(JSON.stringify({ classification: 'good', reasoning: 'fine' }));
    });

    const results = await maybeSample(db, getRun(db, runId)!, judgeConfig());

    // The verdict was computed from score 1; the scorer now says 0.9.
    expect(edited).toBe(true);
    expect(results).toHaveLength(0);
    expect(
      db.select().from(scorerResults).where(eq(scorerResults.runId, runId)).all(),
    ).toHaveLength(0);
    sqlite.close();
  });

  it('drops a verdict whose scorer was disabled during the call', async () => {
    const { sqlite, db, addRun } = fixture();
    const scorer = makeScorer(db);
    const runId = addRun('run_1');
    stubFetch(() => {
      updateScorer(db, scorer.id, { enabled: false });
      return completion(JSON.stringify({ classification: 'good', reasoning: 'fine' }));
    });

    const results = await maybeSample(db, getRun(db, runId)!, judgeConfig());

    expect(results).toHaveLength(0);
    sqlite.close();
  });

  it('bounds the reasoning a provider can store', async () => {
    const { sqlite, db, addRun } = fixture();
    makeScorer(db);
    const runId = addRun('run_1');
    stubFetch(() =>
      completion(JSON.stringify({ classification: 'good', reasoning: 'x'.repeat(50_000) })),
    );

    const results = await maybeSample(db, getRun(db, runId)!, judgeConfig());

    expect(results).toHaveLength(1);
    expect(results[0]!.reasoning.length).toBeLessThanOrEqual(4_001);
    sqlite.close();
  });

  it('redacts a config credential the judge does not itself use', async () => {
    const { sqlite, db, addRun } = fixture();
    makeScorer(db);
    const runId = addRun('run_1');
    stubFetch(() =>
      completion(JSON.stringify({ classification: 'good', reasoning: 'checked with ln-key-123' })),
    );

    const results = await maybeSample(db, getRun(db, runId)!, {
      ...judgeConfig(),
      linearApiKey: 'ln-key-123',
    });

    expect(results).toHaveLength(1);
    expect(results[0]!.reasoning).not.toContain('ln-key-123');
    expect(results[0]!.reasoning).toContain('***');
    sqlite.close();
  });

  it('fails instead of coercing a label the scorer does not declare', async () => {
    const { sqlite, db, addRun } = fixture();
    const scorer = makeScorer(db);
    const run = getRun(db, addRun('run_1'))!;
    stubFetch(() =>
      completion(JSON.stringify({ classification: 'amazing', reasoning: 'best run ever' })),
    );

    await expect(
      judgeLive({ scorer, run, artifacts: [], secrets: [], config: judgeConfig() }),
    ).rejects.toThrow(/does not declare/);
    sqlite.close();
  });

  it('redacts a provider error body before surfacing the reason', async () => {
    const { sqlite, db, addRun } = fixture();
    const scorer = makeScorer(db);
    const run = getRun(db, addRun('run_1'))!;
    stubFetch(() => new Response(`invalid key ${SECRET}`, { status: 401 }));

    const caught: unknown = await judgeLive({
      scorer,
      run,
      artifacts: [],
      secrets: [],
      config: judgeConfig(),
    }).catch((error: unknown) => error);

    expect(caught).toBeInstanceOf(Error);
    const message = (caught as Error).message;
    expect(message).toContain('HTTP 401');
    expect(message).toContain('***');
    expect(message).not.toContain(SECRET);
    sqlite.close();
  });
});

describe('scorer judge selection', () => {
  it('runs the deterministic judge with no HTTP call when live mode is off', async () => {
    const { sqlite, db, addRun } = fixture();
    const scorer = makeScorer(db);
    const runId = addRun('run_1');
    const { requests } = stubFetch(() => {
      throw new Error('the live judge must not be called');
    });

    const results = await maybeSample(db, getRun(db, runId)!, judgeConfig({ liveMode: false }));

    expect(requests).toHaveLength(0);
    expect(results).toHaveLength(1);
    expect(results[0]?.classification).toBe('poor');
    expect(listScorerResults(db, scorer.id).total).toBe(1);
    sqlite.close();
  });

  it('runs the deterministic judge for a scorer without a model even in live mode', async () => {
    const { sqlite, db, addRun } = fixture();
    const scorer = makeScorer(db, { model: null });
    const runId = addRun('run_1');
    const { requests } = stubFetch(() => {
      throw new Error('the live judge must not be called');
    });

    const results = await maybeSample(db, getRun(db, runId)!, judgeConfig());

    expect(requests).toHaveLength(0);
    expect(results[0]?.classification).toBe('poor');
    expect(listScorerResults(db, scorer.id).total).toBe(1);
    sqlite.close();
  });

  it('calls the provider after the first transaction commits and before the second begins', async () => {
    const { sqlite, db, addRun } = fixture();
    const scorer = makeScorer(db);
    const runId = addRun('run_1');
    const timeline: string[] = [];
    const tracked = trackTransactions(db, timeline);
    stubFetch(() => {
      timeline.push('provider');
      return completion(JSON.stringify({ classification: 'good', reasoning: 'Solid change.' }));
    });

    const results = await maybeSample(tracked, getRun(db, runId)!, judgeConfig());

    expect(timeline).toEqual([
      'transaction:begin',
      'transaction:commit',
      'provider',
      'transaction:begin',
      'transaction:commit',
    ]);
    expect(results).toHaveLength(1);
    expect(results[0]?.classification).toBe('good');
    expect(listScorerResults(db, scorer.id).total).toBe(1);
    sqlite.close();
  });

  it('writes no result row on a provider error, records the redacted reason, and leaves the run alone', async () => {
    const { sqlite, db, addRun } = fixture();
    const scorer = makeScorer(db);
    const runId = addRun('run_1');
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { requests } = stubFetch(
      () => new Response(`provider rejected ${SECRET}`, { status: 500 }),
    );

    const results = await maybeSample(db, getRun(db, runId)!, judgeConfig());

    expect(results).toEqual([]);
    expect(requests).toHaveLength(1);
    expect(listScorerResults(db, scorer.id).total).toBe(0);
    expect(getRun(db, runId)?.status).toBe('SUCCEEDED');
    const reason = logged.mock.calls.flat().map(String).join(' ');
    expect(reason).toContain('***');
    expect(reason).not.toContain(SECRET);
    sqlite.close();
  });

  it('keeps a trial cancelled when the cancel lands during the judge call', async () => {
    const { sqlite, db, addRun } = fixture();
    const scorer = makeScorer(db);
    const runId = addRun('run_1');
    sqlite.exec(`
      insert into benchmarks (id,uid,factory_id,name) values ('bm_1','bench-1','fac_1','Bench');
      insert into benchmark_tasks (id,benchmark_id,name,prompt)
        values ('bt_1','bm_1','Task','Do the work');
      insert into benchmark_runs (id,uid,benchmark_id,status,scorer_ids,started_at)
        values ('br_1','benchrun-1','bm_1','RUNNING','${JSON.stringify([scorer.id])}','${START}');
      insert into benchmark_trials (id,benchmark_run_id,task_id,run_id,status)
        values ('btrial_1','br_1','bt_1','${runId}','RUNNING');
      update runs set metadata = '{"trialId":"btrial_1"}' where id = '${runId}';
    `);
    const run = getRun(db, runId)!;
    // The operator cancels while the judge is still waiting on the provider.
    stubFetch(() => {
      cancelBenchmarkRun(db, 'br_1', null);
      return completion(JSON.stringify({ classification: 'good', reasoning: 'fine' }));
    });

    await handleTrialRunFinished(db, { publish: () => undefined }, run, judgeConfig());

    const trial = sqlite
      .prepare("select status, score, cost_cents as costCents from benchmark_trials where id = 'btrial_1'")
      .get() as { status: string; score: number | null; costCents: number };
    expect(trial.status).toBe('CANCELLED');
    expect(trial.score).toBeNull();
    const finished = sqlite
      .prepare("select count(*) as n from audit_log where action = 'benchmark.trial_finished'")
      .get() as { n: number };
    expect(finished.n).toBe(0);
    // The trial's spend is still real and must not be dropped with the score.
    expect(trial.costCents).toBe(10);
    // And it is not scored: the provider answered after the cancel, so the
    // verdict must not land in scorer_results.
    expect(
      db.select().from(scorerResults).where(eq(scorerResults.runId, 'run_1')).all(),
    ).toHaveLength(0);
    const costAudit = sqlite
      .prepare("select count(*) as n from audit_log where action = 'benchmark.trial_cost_recorded'")
      .get() as { n: number };
    expect(costAudit.n).toBe(1);
    sqlite.close();
  });

  it('refuses an on-demand dispatch whose scorer changed during the call', async () => {
    const { sqlite, db, addRun } = fixture();
    const scorer = makeScorer(db);
    const runId = addRun('run_1');
    stubFetch(() => {
      updateScorer(db, scorer.id, { labels: LABELS.filter((label) => label.value !== 'good') });
      return completion(JSON.stringify({ classification: 'good', reasoning: 'fine' }));
    });

    await expect(dispatchScorer(db, scorer.id, runId, null, judgeConfig())).rejects.toThrow(
      /not one of the scorer labels/,
    );
    expect(
      db.select().from(scorerResults).where(eq(scorerResults.runId, runId)).all(),
    ).toHaveLength(0);
    sqlite.close();
  });

  it('drops a verdict whose label the scorer retired during the call', async () => {
    const { sqlite, db, addRun } = fixture();
    const scorer = makeScorer(db);
    const runId = addRun('run_1');
    stubFetch(() => {
      // The operator edits the scorer while the provider is thinking.
      updateScorer(db, scorer.id, { labels: LABELS.filter((label) => label.value !== 'good') });
      return completion(JSON.stringify({ classification: 'good', reasoning: 'fine' }));
    });

    const results = await maybeSample(db, getRun(db, runId)!, judgeConfig());

    // The verdict no longer matches the scorer, so it is not persisted.
    expect(results).toHaveLength(0);
    expect(
      db.select().from(scorerResults).where(eq(scorerResults.runId, runId)).all(),
    ).toHaveLength(0);
    sqlite.close();
  });

  it('awaits the live provider on an on-demand dispatch', async () => {
    const { sqlite, db, addRun } = fixture();
    const scorer = makeScorer(db);
    const runId = addRun('run_1');
    const { requests } = stubFetch(() =>
      completion(JSON.stringify({ classification: 'excellent', reasoning: 'Excellent work.' })),
    );

    const result = await dispatchScorer(db, scorer.id, runId, 'usr_1', judgeConfig());

    expect(requests).toHaveLength(1);
    expect(result.classification).toBe('excellent');
    expect(result.score).toBe(1);
    expect(listScorerResults(db, scorer.id).total).toBe(1);
    sqlite.close();
  });
});
