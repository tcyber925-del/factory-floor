import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { dispatchNextRun } from '../../src/core/orchestrator/worker';
import { finishRun } from '../../src/core/runs';
import {
  agents,
  benchmarkRuns,
  benchmarkTrials,
  factories,
  pullRequests,
  repositories,
  runs,
  scorerResults,
  selfImprovementProposals,
  workItems,
} from '../../src/db/schema';
import { closeApp, loginAs, loginAsRealHuman, makeApp, type TestContext } from './helpers';

const FACTORY_UID = 'demo-payments';
const apps: TestContext[] = [];

afterEach(async () => {
  while (apps.length) {
    const ctx = apps.pop();
    if (ctx) await closeApp(ctx);
  }
});

const LABELS = [
  { value: 'poor', score: 0 },
  { value: 'fair', score: 0.5 },
  { value: 'good', score: 0.75 },
  { value: 'excellent', score: 1 },
];

function factoryIdOf(ctx: TestContext): string {
  const factory = ctx.db.select().from(factories).where(eq(factories.uid, FACTORY_UID)).get();
  if (!factory) throw new Error('seed is missing the demo factory');
  return factory.id;
}

function agentNamed(ctx: TestContext, name: string): { id: string; agentType: string } {
  const factoryId = factoryIdOf(ctx);
  const agent = ctx.db
    .select()
    .from(agents)
    .where(and(eq(agents.factoryId, factoryId), eq(agents.name, name)))
    .get();
  if (!agent) throw new Error(`seed is missing the ${name} agent`);
  return { id: agent.id, agentType: agent.agentType };
}

function benchUrl(suffix = ''): string {
  return `/api/app/factories/${FACTORY_UID}/benchmarks${suffix}`;
}

async function createScorerApi(ctx: TestContext, cookie: string): Promise<{ id: string; uid: string }> {
  const response = await ctx.app.inject({
    method: 'POST',
    url: `/api/app/factories/${FACTORY_UID}/scorers`,
    headers: { cookie },
    payload: {
      name: `Quality ${randomUUID().slice(0, 8)}`,
      labels: LABELS,
      passingScore: 0.5,
      samplingRate: 100,
      agentNames: ['implementer'],
    },
  });
  expect(response.statusCode).toBe(201);
  return response.json().scorer;
}

async function createSuiteApi(
  ctx: TestContext,
  cookie: string,
  overrides: Record<string, unknown> = {},
): Promise<{ id: string; uid: string; tasks: { id: string; name: string }[] }> {
  const response = await ctx.app.inject({
    method: 'POST',
    url: benchUrl(),
    headers: { cookie },
    payload: {
      name: `Bench ${randomUUID().slice(0, 8)}`,
      agentId: agentNamed(ctx, 'implementer').id,
      tasks: [{ name: 'Refund bug', prompt: 'Fix the refund rounding bug.' }],
      ...overrides,
    },
  });
  expect(response.statusCode).toBe(201);
  return response.json().benchmark;
}

async function launchApi(
  ctx: TestContext,
  cookie: string,
  suiteUid: string,
  payload: Record<string, unknown>,
): Promise<{
  statusCode: number;
  body: {
    run?: { id: string; uid: string; status: string };
    trials?: { id: string; status: string; runId: string | null }[];
    error?: { code: string; message: string; details?: unknown };
  };
}> {
  const response = await ctx.app.inject({
    method: 'POST',
    url: benchUrl(`/${suiteUid}/runs`),
    headers: { cookie },
    payload,
  });
  return { statusCode: response.statusCode, body: response.json() };
}

function runningTrial(
  ctx: TestContext,
  benchmarkRunId: string,
): { id: string; runId: string } {
  const trial = ctx.db
    .select()
    .from(benchmarkTrials)
    .where(and(eq(benchmarkTrials.benchmarkRunId, benchmarkRunId), eq(benchmarkTrials.status, 'RUNNING')))
    .get();
  if (!trial?.runId) throw new Error('no running trial with a run');
  return { id: trial.id, runId: trial.runId };
}

function insertArtifact(
  ctx: TestContext,
  runId: string,
  kind: string,
  name: string,
  content: string,
): void {
  const now = new Date().toISOString();
  ctx.sqlite
    .prepare(
      `insert into artifacts (id,uid,run_id,work_item_id,kind,name,content,mime,sha256,created_at)
       values (?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(`art_${randomUUID()}`, randomUUID(), runId, null, kind, name, content, 'text/plain', '0'.repeat(64), now);
}

function completeTrial(ctx: TestContext, runId: string, costCents = 120): void {
  finishRun(ctx.db, ctx.events, runId, {
    status: 'SUCCEEDED',
    costCents,
    advanceTo: 'REVIEW',
  });
}

describe('benchmark API', () => {
  it('requires authentication', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const response = await ctx.app.inject({ method: 'GET', url: benchUrl() });
    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe('authentication_required');
  });

  it('reports cancel capability only when the human gate would allow it', async () => {
    const demo = await makeApp();
    apps.push(demo);
    const demoCookie = await loginAs(demo.app, 'ada@acme.dev');
    const demoSuite = await createSuiteApi(demo, demoCookie);
    const demoDetail = await demo.app.inject({
      method: 'GET',
      url: benchUrl(`/${demoSuite.uid}`),
      headers: { cookie: demoCookie },
    });
    expect(demoDetail.statusCode).toBe(200);
    expect(demoDetail.json().capabilities).toEqual({ cancelRun: true });

    const live = await makeApp({ demoMode: false, liveMode: true });
    apps.push(live);
    const liveCookie = await loginAs(live.app, 'ada@acme.dev');
    const liveSuite = await createSuiteApi(live, liveCookie);
    const liveDetail = await live.app.inject({
      method: 'GET',
      url: benchUrl(`/${liveSuite.uid}`),
      headers: { cookie: liveCookie },
    });
    expect(liveDetail.statusCode).toBe(200);
    expect(liveDetail.json().capabilities).toEqual({ cancelRun: false });
  });

  it('returns 404 for an unknown factory', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');
    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/app/factories/nope/benchmarks',
      headers: { cookie },
    });
    expect(response.statusCode).toBe(404);
  });

  it('rejects a launch with fewer than two configurations', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');
    const suite = await createSuiteApi(ctx, cookie);

    const launched = await launchApi(ctx, cookie, suite.uid, {
      configurations: [{ harness: 'demo' }],
    });
    expect(launched.statusCode).toBe(400);
    expect(launched.body.error?.code).toBe('invalid_request');
    // The route schema and `normalizeConfigurations` both enforce the minimum.
    expect(JSON.stringify(launched.body.error?.details)).toContain('configurations');
  });

  it('rejects configurations that differ only by model or runner', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');
    const suite = await createSuiteApi(ctx, cookie);

    const launched = await launchApi(ctx, cookie, suite.uid, {
      configurations: [
        { harness: 'demo', model: 'gpt-5' },
        { harness: 'demo', model: 'claude-sonnet' },
      ],
    });
    expect(launched.statusCode).toBe(400);
    expect(launched.body.error?.message).toContain('configurations must differ by harness');
  });

  it('rejects a suite whose agent cannot run the IMPLEMENT stage', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');
    const reviewer = agentNamed(ctx, 'reviewer');

    // Create refuses it, so the API cannot produce an unlaunchable suite.
    const created = await ctx.app.inject({
      method: 'POST',
      url: benchUrl(),
      headers: { cookie },
      payload: {
        name: `Bench ${randomUUID().slice(0, 8)}`,
        agentId: reviewer.id,
        tasks: [{ name: 'Refund bug', prompt: 'Fix it.' }],
      },
    });
    expect(created.statusCode).toBe(400);
    expect(created.json().error.message).toContain('IMPLEMENT');

    // Defence in depth: a row written around the API is still refused at launch.
    const suite = await createSuiteApi(ctx, cookie);
    ctx.sqlite.prepare('update benchmarks set agent_id = ? where id = ?').run(reviewer.id, suite.id);
    const launched = await launchApi(ctx, cookie, suite.uid, {
      configurations: [{ harness: 'demo' }, { harness: 'openai' }],
    });
    expect(launched.statusCode).toBe(400);
    expect(launched.body.error?.message).toContain('cannot run an IMPLEMENT stage');
  });

  it('creates tasks x configurations x repetitions trials and starts one', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');
    const suite = await createSuiteApi(ctx, cookie, {
      tasks: [
        { name: 'Refund bug', prompt: 'Fix the refund rounding bug.' },
        { name: 'Docs typo', prompt: 'Fix the typo in the docs.' },
      ],
    });

    const launched = await launchApi(ctx, cookie, suite.uid, {
      configurations: [{ harness: 'demo' }, { harness: 'openai' }],
      repetitions: 2,
    });
    expect(launched.statusCode).toBe(201);
    const trials = launched.body.trials ?? [];
    expect(trials).toHaveLength(2 * 2 * 2);

    const statuses = trials.map((trial) => trial.status);
    // Sequential by default: exactly one trial is in flight after launch.
    expect(statuses.filter((status) => status === 'RUNNING')).toHaveLength(1);
    expect(statuses.filter((status) => status === 'PENDING')).toHaveLength(7);
  });

  it('executes a trial as a real run through enqueueRun', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');
    const suite = await createSuiteApi(ctx, cookie);

    const launched = await launchApi(ctx, cookie, suite.uid, {
      configurations: [{ harness: 'demo' }, { harness: 'openai' }],
    });
    expect(launched.statusCode).toBe(201);
    const trial = runningTrial(ctx, launched.body.run!.id);
    const run = ctx.db.select().from(runs).where(eq(runs.id, trial.runId)).get();
    expect(run).toBeDefined();
    expect(run?.stage).toBe('IMPLEMENT');
    expect(run?.harness).toBe('demo');
    const metadata = JSON.parse(run?.metadata ?? '{}') as Record<string, unknown>;
    expect(metadata.benchmarkRunId).toBe(launched.body.run!.id);
    expect(metadata.trialId).toBe(trial.id);

    const item = ctx.db.select().from(workItems).where(eq(workItems.id, run!.workItemId)).get();
    expect(item?.stage).toBe('IMPLEMENT');
    expect(JSON.parse(item?.labels ?? '[]')).toContain('benchmark');
  });

  it('fails an unavailable harness without creating a run', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');
    const suite = await createSuiteApi(ctx, cookie);

    const launched = await launchApi(ctx, cookie, suite.uid, {
      configurations: [{ harness: 'demo' }, { harness: 'openai' }],
    });
    const benchmarkRunId = launched.body.run!.id;
    completeTrial(ctx, runningTrial(ctx, benchmarkRunId).runId);

    const openaiTrial = ctx.db
      .select()
      .from(benchmarkTrials)
      .where(eq(benchmarkTrials.benchmarkRunId, benchmarkRunId))
      .all()
      .find((trial) => (JSON.parse(trial.configuration) as { harness: string }).harness === 'openai');
    expect(openaiTrial?.status).toBe('FAILED');
    expect(openaiTrial?.error).toBe('harness unavailable: openai');
    expect(openaiTrial?.runId).toBeNull();

    const created = ctx.db
      .select()
      .from(runs)
      .where(eq(runs.factoryId, factoryIdOf(ctx)))
      .all()
      .filter((run) => (JSON.parse(run.metadata) as Record<string, unknown>).benchmarkRunId === benchmarkRunId);
    expect(created).toHaveLength(1);
  });

  it('scores a trial with only the selected scorer and advances to the next trial', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');
    const selected = await createScorerApi(ctx, cookie);
    const unselected = await createScorerApi(ctx, cookie);
    const suite = await createSuiteApi(ctx, cookie, {
      tasks: [
        { name: 'Refund bug', prompt: 'Fix the refund rounding bug.' },
        { name: 'Docs typo', prompt: 'Fix the typo in the docs.' },
      ],
    });

    const launched = await launchApi(ctx, cookie, suite.uid, {
      configurations: [{ harness: 'demo' }, { harness: 'openai' }],
      scorerIds: [selected.id],
    });
    const benchmarkRunId = launched.body.run!.id;
    const first = runningTrial(ctx, benchmarkRunId);
    completeTrial(ctx, first.runId);

    const results = ctx.db
      .select()
      .from(scorerResults)
      .where(eq(scorerResults.runId, first.runId))
      .all();
    // Automatic sampling skips a benchmark trial, so the unselected scorer
    // leaves no row even at 100% sampling.
    expect(results).toHaveLength(1);
    expect(results[0]?.scorerId).toBe(selected.id);
    expect(unselected.id).not.toBe(selected.id);

    const finished = ctx.db.select().from(benchmarkTrials).where(eq(benchmarkTrials.id, first.id)).get();
    expect(finished?.status).toBe('SUCCEEDED');
    expect(finished?.score).toBe(results[0]?.score);

    // Progression: the next trial is already in flight.
    const next = ctx.db
      .select()
      .from(benchmarkTrials)
      .where(eq(benchmarkTrials.benchmarkRunId, benchmarkRunId))
      .all()
      .filter((trial) => trial.status === 'RUNNING');
    expect(next).toHaveLength(1);
    expect(next[0]?.id).not.toBe(first.id);
  });

  it('cancels pending trials and preserves a finished trial and its score', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAsRealHuman(ctx);
    const scorer = await createScorerApi(ctx, cookie);
    const suite = await createSuiteApi(ctx, cookie, {
      tasks: [
        { name: 'Refund bug', prompt: 'Fix the refund rounding bug.' },
        { name: 'Docs typo', prompt: 'Fix the typo in the docs.' },
      ],
    });

    const launched = await launchApi(ctx, cookie, suite.uid, {
      configurations: [{ harness: 'demo' }, { harness: 'openai' }],
      scorerIds: [scorer.id],
    });
    const benchmarkRunId = launched.body.run!.id;
    const finished = runningTrial(ctx, benchmarkRunId);
    completeTrial(ctx, finished.runId, 250);

    const cancelled = await ctx.app.inject({
      method: 'POST',
      url: benchUrl(`/${suite.uid}/runs/${launched.body.run!.uid}/cancel`),
      headers: { cookie },
    });
    expect(cancelled.statusCode).toBe(200);
    expect(cancelled.json().run.status).toBe('CANCELLED');

    const trials = ctx.db
      .select()
      .from(benchmarkTrials)
      .where(eq(benchmarkTrials.benchmarkRunId, benchmarkRunId))
      .all();
    const preserved = trials.find((trial) => trial.id === finished.id);
    expect(preserved?.status).toBe('SUCCEEDED');
    expect(preserved?.score).not.toBeNull();
    expect(preserved?.costCents).toBe(250);
    // Nothing is left waiting or running, and at least one pending trial was
    // stopped by the cancel itself.
    expect(trials.some((trial) => trial.status === 'PENDING' || trial.status === 'RUNNING')).toBe(false);
    expect(trials.filter((trial) => trial.status === 'CANCELLED').length).toBeGreaterThan(0);
  });

  it('summarizes a recommendation and the totals across configurations', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');
    const scorer = await createScorerApi(ctx, cookie);
    const suite = await createSuiteApi(ctx, cookie);

    const launched = await launchApi(ctx, cookie, suite.uid, {
      configurations: [{ harness: 'demo' }, { harness: 'openai' }],
      scorerIds: [scorer.id],
    });
    const benchmarkRunId = launched.body.run!.id;
    const trial = runningTrial(ctx, benchmarkRunId);
    // Evidence for the deterministic judge, so the trial passes rather than
    // scoring zero for having no artifacts.
    insertArtifact(ctx, trial.runId, 'TEST_OUTPUT', 'tests.txt', '3 passed, 0 failed');
    insertArtifact(
      ctx,
      trial.runId,
      'DIFF',
      'diff.patch',
      'diff --git a/src/refunds.ts b/src/refunds.ts\n--- a/src/refunds.ts\n+++ b/src/refunds.ts\n',
    );
    completeTrial(ctx, trial.runId, 300);

    const results = await ctx.app.inject({
      method: 'GET',
      url: benchUrl(`/${suite.uid}/runs/${launched.body.run!.uid}/results`),
      headers: { cookie },
    });
    expect(results.statusCode).toBe(200);
    const summary = results.json().results;
    expect(summary.recommendation.label).toBe('demo');
    expect(summary.recommendation.meanScore).toBeGreaterThanOrEqual(0.5);
    expect(summary.mostEfficient.label).toBe('demo');
    expect(summary.lowestCost.label).toBe('demo');
    expect(summary.configurations).toHaveLength(2);
    expect(summary.totals.trials).toBe(2);
    expect(summary.totals.completed).toBe(1);
    expect(summary.totals.totalCostCents).toBe(300);
    expect(summary.tasks).toHaveLength(1);
  });

  it('never dispatches a follow-on run for a benchmark trial work item', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');
    const suite = await createSuiteApi(ctx, cookie);

    const launched = await launchApi(ctx, cookie, suite.uid, {
      configurations: [{ harness: 'demo' }, { harness: 'openai' }],
    });
    const trial = runningTrial(ctx, launched.body.run!.id);
    const run = ctx.db.select().from(runs).where(eq(runs.id, trial.runId)).get()!;
    completeTrial(ctx, trial.runId);

    const item = ctx.db.select().from(workItems).where(eq(workItems.id, run.workItemId)).get()!;
    // A successful IMPLEMENT run hands the item to REVIEW, where an ordinary
    // item would queue a review run. The benchmark guard refuses it.
    expect(item.stage).toBe('REVIEW');

    const dispatched = dispatchNextRun(
      {
        db: ctx.db,
        events: ctx.events,
        dataDir: ctx.dataDir,
        secretKey: '',
        allowCommands: false,
        demoSpeed: 0,
        keepWorkspaces: false,
        runTimeoutMs: 60_000,
      },
      {
        factoryId: item.factoryId,
        workItemId: item.id,
        title: item.title,
        prompt: item.prompt,
        requesterUserId: null,
      },
    );
    expect(dispatched).toBeNull();
    const runsForItem = ctx.db.select().from(runs).where(eq(runs.workItemId, item.id)).all();
    expect(runsForItem).toHaveLength(1);
  });

  it('does not change a headline metric or count a trial PR', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');

    const metricsBefore = await ctx.app.inject({
      method: 'GET',
      url: `/api/app/factories/${FACTORY_UID}/metrics`,
      headers: { cookie },
    });
    expect(metricsBefore.statusCode).toBe(200);
    const before = metricsBefore.json().metrics;

    const suite = await createSuiteApi(ctx, cookie);
    const launched = await launchApi(ctx, cookie, suite.uid, {
      configurations: [{ harness: 'demo' }, { harness: 'openai' }],
    });
    const trial = runningTrial(ctx, launched.body.run!.id);
    completeTrial(ctx, trial.runId, 900);

    // A trial can open a real PR; metrics must exclude it through the run.
    const run = ctx.db.select().from(runs).where(eq(runs.id, trial.runId)).get()!;
    const repository = ctx.db
      .select()
      .from(repositories)
      .where(eq(repositories.factoryId, factoryIdOf(ctx)))
      .get()!;
    const now = new Date().toISOString();
    ctx.sqlite
      .prepare(
        `insert into pull_requests
           (id,uid,factory_id,work_item_id,run_id,repository_id,number,title,body,branch,
            base_branch,status,author_type,created_at)
         values (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        `pr_${randomUUID()}`,
        randomUUID(),
        factoryIdOf(ctx),
        run.workItemId,
        trial.runId,
        repository.id,
        9001,
        'Benchmark trial PR',
        '',
        'benchmark/trial',
        'main',
        'OPEN',
        'AGENT',
        now,
      );

    const metricsAfter = await ctx.app.inject({
      method: 'GET',
      url: `/api/app/factories/${FACTORY_UID}/metrics`,
      headers: { cookie },
    });
    const after = metricsAfter.json().metrics;
    expect(after.totalRuns).toBe(before.totalRuns);
    expect(after.prsOpened).toBe(before.prsOpened);
    expect(after.costPerPr).toBe(before.costPerPr);

    const prs = ctx.db.select().from(pullRequests).where(eq(pullRequests.runId, trial.runId)).all();
    expect(prs).toHaveLength(1);
  });

  it('does not create a self-improvement proposal when a trial run finishes', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');
    const before = ctx.db
      .select()
      .from(selfImprovementProposals)
      .where(eq(selfImprovementProposals.factoryId, factoryIdOf(ctx)))
      .all().length;

    const suite = await createSuiteApi(ctx, cookie);
    const launched = await launchApi(ctx, cookie, suite.uid, {
      configurations: [{ harness: 'demo' }, { harness: 'openai' }],
    });
    expect(launched.statusCode).toBe(201);
    const trial = runningTrial(ctx, launched.body.run!.id);
    completeTrial(ctx, trial.runId, 900);

    // The demo seed already holds eligible failing groups, so a trial that ran
    // proposal generation would create one here and open its PR.
    const after = ctx.db
      .select()
      .from(selfImprovementProposals)
      .where(eq(selfImprovementProposals.factoryId, factoryIdOf(ctx)))
      .all().length;
    expect(after).toBe(before);
  });

  it('refuses to cancel a benchmark run as an agent identity', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');
    const suite = await createSuiteApi(ctx, cookie);
    const launched = await launchApi(ctx, cookie, suite.uid, {
      configurations: [{ harness: 'demo' }, { harness: 'openai' }],
    });

    const key = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/api-keys',
      headers: { cookie },
      payload: { name: 'cancel-bot', actorType: 'AGENT' },
    });
    expect(key.statusCode).toBe(201);
    const agentCookie = `Bearer ${(key.json() as { key: string }).key}`;

    const cancelled = await ctx.app.inject({
      method: 'POST',
      url: benchUrl(`/${suite.uid}/runs/${launched.body.run!.uid}/cancel`),
      headers: { authorization: agentCookie },
    });
    expect(cancelled.statusCode).toBe(403);
    expect(cancelled.json().error.code).toBe('not_authorized');

    const run = ctx.db.select().from(benchmarkRuns).where(eq(benchmarkRuns.id, launched.body.run!.id)).get();
    expect(run?.status).toBe('RUNNING');
  });

  it('refuses to cancel a benchmark run that already finished', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAsRealHuman(ctx);
    const suite = await createSuiteApi(ctx, cookie);

    const launched = await launchApi(ctx, cookie, suite.uid, {
      configurations: [{ harness: 'demo' }, { harness: 'openai' }],
    });
    const benchmarkRunId = launched.body.run!.id;
    // Finish the demo trial; the openai trial fails at once, so the run finalizes.
    completeTrial(ctx, runningTrial(ctx, benchmarkRunId).runId);
    const finished = ctx.db.select().from(benchmarkRuns).where(eq(benchmarkRuns.id, benchmarkRunId)).get();
    expect(finished?.status).toBe('SUCCEEDED');

    const cancel = await ctx.app.inject({
      method: 'POST',
      url: benchUrl(`/${suite.uid}/runs/${launched.body.run!.uid}/cancel`),
      headers: { cookie },
    });
    expect(cancel.statusCode).toBe(409);
    const unchanged = ctx.db.select().from(benchmarkRuns).where(eq(benchmarkRuns.id, benchmarkRunId)).get();
    expect(unchanged?.status).toBe('SUCCEEDED');
  });

  it('refuses to delete a task or a suite that already has results', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');
    const suite = await createSuiteApi(ctx, cookie);

    const launched = await launchApi(ctx, cookie, suite.uid, {
      configurations: [{ harness: 'demo' }, { harness: 'openai' }],
    });
    const taskId = suite.tasks[0]!.id;

    const deleteTask = await ctx.app.inject({
      method: 'DELETE',
      url: benchUrl(`/${suite.uid}/tasks/${taskId}`),
      headers: { cookie },
    });
    expect(deleteTask.statusCode).toBe(409);
    expect(deleteTask.json().error.message).toContain('trials');

    const deleteSuite = await ctx.app.inject({
      method: 'DELETE',
      url: benchUrl(`/${suite.uid}`),
      headers: { cookie },
    });
    expect(deleteSuite.statusCode).toBe(409);
    expect(deleteSuite.json().error.message).toContain('runs');
    expect(launched.statusCode).toBe(201);
  });

  it('rejects a task whose sourceRunId is not a run in this factory', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');

    const response = await ctx.app.inject({
      method: 'POST',
      url: benchUrl(),
      headers: { cookie },
      payload: {
        name: `Bench ${randomUUID().slice(0, 8)}`,
        agentId: agentNamed(ctx, 'implementer').id,
        tasks: [{ name: 'Refund bug', prompt: 'Fix it.', sourceRunId: 'run_missing' }],
      },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.message).toContain('sourceRunId');
  });

  it('rejects two configurations that share a label', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');
    const suite = await createSuiteApi(ctx, cookie);

    const launched = await launchApi(ctx, cookie, suite.uid, {
      configurations: [
        { harness: 'demo', label: 'same' },
        { harness: 'openai', label: 'same' },
      ],
    });
    expect(launched.statusCode).toBe(400);
    expect(launched.body.error?.message).toContain('distinct label');
  });

  it('rejects an update that names an agent from outside the factory', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');
    const suite = await createSuiteApi(ctx, cookie);

    const response = await ctx.app.inject({
      method: 'PATCH',
      url: benchUrl(`/${suite.uid}`),
      headers: { cookie },
      payload: { agentId: 'agt_does_not_exist' },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.message).toContain('agent');
  });

  it('refuses a follow-up on a benchmark trial run', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');
    const suite = await createSuiteApi(ctx, cookie);

    const launched = await launchApi(ctx, cookie, suite.uid, {
      configurations: [{ harness: 'demo' }, { harness: 'openai' }],
    });
    const trial = runningTrial(ctx, launched.body.run!.id);
    const run = ctx.db.select().from(runs).where(eq(runs.id, trial.runId)).get()!;

    const followup = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/runs/${run.uid}/followups`,
      headers: { cookie },
      payload: { prompt: 'Try again with more care.' },
    });
    expect(followup.statusCode).toBe(409);
    expect(followup.json().error.message).toContain('Benchmark trial');

    const runsForItem = ctx.db.select().from(runs).where(eq(runs.workItemId, run.workItemId)).all();
    expect(runsForItem).toHaveLength(1);
  });

  it('keeps an in-flight trial cost when a benchmark run is cancelled', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAsRealHuman(ctx);
    const suite = await createSuiteApi(ctx, cookie, {
      tasks: [
        { name: 'Refund bug', prompt: 'Fix the refund rounding bug.' },
        { name: 'Docs typo', prompt: 'Fix the typo in the docs.' },
      ],
    });

    const launched = await launchApi(ctx, cookie, suite.uid, {
      configurations: [{ harness: 'demo' }, { harness: 'openai' }],
    });
    const benchmarkRunId = launched.body.run!.id;
    const inFlight = runningTrial(ctx, benchmarkRunId);

    const cancelled = await ctx.app.inject({
      method: 'POST',
      url: benchUrl(`/${suite.uid}/runs/${launched.body.run!.uid}/cancel`),
      headers: { cookie },
    });
    expect(cancelled.statusCode).toBe(200);

    // The worker stops the run and reports what it spent; the trial is already
    // CANCELLED, so that cost has to be recorded by the hook itself.
    finishRun(ctx.db, ctx.events, inFlight.runId, {
      status: 'CANCELLED',
      costCents: 700,
      error: 'cancelled by request',
    });

    const trial = ctx.db.select().from(benchmarkTrials).where(eq(benchmarkTrials.id, inFlight.id)).get();
    expect(trial?.status).toBe('CANCELLED');
    expect(trial?.costCents).toBe(700);
    const benchmarkRun = ctx.db.select().from(benchmarkRuns).where(eq(benchmarkRuns.id, benchmarkRunId)).get();
    expect(benchmarkRun?.totalCostCents).toBe(700);
  });

  it('adopts a run whose trial never reached RUNNING, and still scores it', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');
    const scorer = await createScorerApi(ctx, cookie);
    const suite = await createSuiteApi(ctx, cookie);

    const launched = await launchApi(ctx, cookie, suite.uid, {
      configurations: [{ harness: 'demo' }, { harness: 'openai' }],
      scorerIds: [scorer.id],
    });
    const benchmarkRunId = launched.body.run!.id;
    const inFlight = runningTrial(ctx, benchmarkRunId);

    // A crash between enqueueing the run and marking the trial RUNNING leaves
    // the trial PENDING with no runId; the run still finishes.
    ctx.sqlite
      .prepare(`update benchmark_trials set status = 'PENDING', run_id = null where id = ?`)
      .run(inFlight.id);
    completeTrial(ctx, inFlight.runId, 90);

    const trial = ctx.db.select().from(benchmarkTrials).where(eq(benchmarkTrials.id, inFlight.id)).get();
    expect(trial?.status).toBe('SUCCEEDED');
    expect(trial?.runId).toBe(inFlight.runId);
    // The adopted trial must be scored, not just marked successful: the scorer
    // guard resolves the trial by run id, so the id has to be written first.
    expect(trial?.score).not.toBeNull();
    const scored = ctx.db
      .select()
      .from(scorerResults)
      .where(eq(scorerResults.runId, inFlight.runId))
      .all();
    expect(scored).toHaveLength(1);
    expect(scored[0]?.scorerId).toBe(scorer.id);
    const benchmarkRun = ctx.db.select().from(benchmarkRuns).where(eq(benchmarkRuns.id, benchmarkRunId)).get();
    expect(benchmarkRun?.status).toBe('SUCCEEDED');
    expect(benchmarkRun?.totalCostCents).toBe(90);
  });

  it('refuses a non-IMPLEMENT agent and an agent change mid-run', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');
    const suite = await createSuiteApi(ctx, cookie);

    const wrongType = await ctx.app.inject({
      method: 'PATCH',
      url: benchUrl(`/${suite.uid}`),
      headers: { cookie },
      payload: { agentId: agentNamed(ctx, 'reviewer').id },
    });
    expect(wrongType.statusCode).toBe(400);
    expect(wrongType.json().error.message).toContain('IMPLEMENT');

    const now = new Date().toISOString();
    ctx.sqlite
      .prepare(
        `insert into agents (id,uid,factory_id,name,display_name,agent_type,enabled,created_at,updated_at)
         values ('agt_second_impl',?,?,'implementer-2','Implementer Two','IMPLEMENT',1,?,?)`,
      )
      .run(randomUUID(), factoryIdOf(ctx), now, now);

    await launchApi(ctx, cookie, suite.uid, {
      configurations: [{ harness: 'demo' }, { harness: 'openai' }],
    });
    const midRun = await ctx.app.inject({
      method: 'PATCH',
      url: benchUrl(`/${suite.uid}`),
      headers: { cookie },
      payload: { agentId: 'agt_second_impl' },
    });
    expect(midRun.statusCode).toBe(409);
    expect(midRun.json().error.message).toContain('active');

    // Clearing the agent mid-run is just as bad: later trials would fail.
    const cleared = await ctx.app.inject({
      method: 'PATCH',
      url: benchUrl(`/${suite.uid}`),
      headers: { cookie },
      payload: { agentId: null },
    });
    expect(cleared.statusCode).toBe(409);
    expect(cleared.json().error.message).toContain('active');

    // With no active run the same patch is allowed.
    const idle = await createSuiteApi(ctx, cookie);
    const clearedIdle = await ctx.app.inject({
      method: 'PATCH',
      url: benchUrl(`/${idle.uid}`),
      headers: { cookie },
      payload: { agentId: null },
    });
    expect(clearedIdle.statusCode).toBe(200);
    expect(clearedIdle.json().benchmark.agentId).toBeNull();
  });

  it('lets a viewer read results but not launch or cancel', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const admin = await loginAs(ctx.app, 'ada@acme.dev');
    const viewer = await loginAs(ctx.app, 'vic@acme.dev');
    const suite = await createSuiteApi(ctx, admin);

    const denied = await launchApi(ctx, viewer, suite.uid, {
      configurations: [{ harness: 'demo' }, { harness: 'openai' }],
    });
    expect(denied.statusCode).toBe(403);

    const launched = await launchApi(ctx, admin, suite.uid, {
      configurations: [{ harness: 'demo' }, { harness: 'openai' }],
    });
    const cancel = await ctx.app.inject({
      method: 'POST',
      url: benchUrl(`/${suite.uid}/runs/${launched.body.run!.uid}/cancel`),
      headers: { cookie: viewer },
    });
    expect(cancel.statusCode).toBe(403);

    const read = await ctx.app.inject({
      method: 'GET',
      url: benchUrl(`/${suite.uid}/runs/${launched.body.run!.uid}/results`),
      headers: { cookie: viewer },
    });
    expect(read.statusCode).toBe(200);
  });
});
