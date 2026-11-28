import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createDb } from '../../src/db/client';
import { migrate } from '../../src/db/migrate';
import {
  autonomyRatio,
  computeMetrics,
  cycleTime,
  isBenchmarkRun,
  median,
  mostExpensivePrs,
} from '../../src/core/metrics';

const START = '2026-01-01T00:00:00.000Z';
const JANUARY = { factoryId: 'fac_1', from: '2026-01-01', to: '2026-01-31' };

interface RunInput {
  id: string;
  workItemId: string;
  agentId: string;
  queuedAt: string;
  stage?: string;
  status?: string;
  source?: string;
  harness?: string;
  model?: string | null;
  parentRunId?: string | null;
  costCents?: number | null;
  metadata?: Record<string, unknown>;
  factoryId?: string;
}

interface PrInput {
  id: string;
  workItemId: string;
  createdAt: string;
  runId?: string | null;
  firstReviewAt?: string | null;
  mergedAt?: string | null;
  humanPushCount?: number;
  factoryId?: string;
}

function fixture() {
  const { sqlite, db } = createDb(':memory:');
  migrate(sqlite);
  sqlite.exec(`
    insert into teams (id,name,slug,created_at) values ('team_demo','Acme','acme','${START}');
    insert into users (id,name,email,password_hash,avatar_color,created_at)
      values ('usr_1','Ada','ada@acme.dev','x','#000','${START}');
    insert into factories (id,uid,team_id,name,alias,created_at,updated_at) values
      ('fac_1','${randomUUID()}','team_demo','Payments','payments','${START}','${START}'),
      ('fac_2','${randomUUID()}','team_demo','Docs','docs','${START}','${START}');
    insert into repositories (id,factory_id,owner,name,code_forge,default_branch,is_primary,created_at)
      values ('repo_1','fac_1','acme','payments','GITHUB','main',1,'${START}');
    insert into agents (id,uid,factory_id,name,display_name,agent_type,created_at,updated_at) values
      ('agt_triage','${randomUUID()}','fac_1','triage','Triage','TRIAGE','${START}','${START}'),
      ('agt_impl','${randomUUID()}','fac_1','implement','Implement','IMPLEMENT','${START}','${START}'),
      ('agt_review','${randomUUID()}','fac_1','review','Review','REVIEW','${START}','${START}');
  `);

  function addWorkItem(id: string, factoryId = 'fac_1'): string {
    sqlite
      .prepare(
        `insert into work_items (id,uid,factory_id,title,prompt,created_at,updated_at)
         values (?,?,?,?,?,?,?)`,
      )
      .run(id, randomUUID(), factoryId, id, id, START, START);
    return id;
  }

  function addRun(input: RunInput): string {
    sqlite
      .prepare(
        `insert into runs (id,uid,factory_id,work_item_id,parent_run_id,agent_id,title,prompt,stage,
           status,source,harness,model,cost_cents,queued_at,created_at,updated_at,metadata)
         values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        input.id,
        randomUUID(),
        input.factoryId ?? 'fac_1',
        input.workItemId,
        input.parentRunId ?? null,
        input.agentId,
        input.id,
        input.id,
        input.stage ?? 'IMPLEMENT',
        input.status ?? 'SUCCEEDED',
        input.source ?? 'MANUAL',
        input.harness ?? 'demo',
        input.model === undefined ? 'gpt-5' : input.model,
        input.costCents ?? null,
        input.queuedAt,
        input.queuedAt,
        input.queuedAt,
        JSON.stringify(input.metadata ?? {}),
      );
    return input.id;
  }

  let prNumber = 0;
  function addPr(input: PrInput): string {
    prNumber += 1;
    const mergedAt = input.mergedAt ?? null;
    sqlite
      .prepare(
        `insert into pull_requests (id,uid,factory_id,work_item_id,run_id,repository_id,number,title,
           branch,base_branch,status,human_push_count,created_at,first_review_at,merged_at)
         values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        input.id,
        randomUUID(),
        input.factoryId ?? 'fac_1',
        input.workItemId,
        input.runId ?? null,
        'repo_1',
        prNumber,
        input.id,
        `factory/${input.id}`,
        'main',
        mergedAt ? 'MERGED' : 'OPEN',
        input.humanPushCount ?? 0,
        input.createdAt,
        input.firstReviewAt ?? null,
        mergedAt,
      );
    return input.id;
  }

  let scorerSeq = 0;
  function addScorer(name: string, factoryId = 'fac_1'): string {
    scorerSeq += 1;
    const id = `sc_${scorerSeq}`;
    sqlite
      .prepare(
        `insert into scorers (id,uid,factory_id,name,labels,passing_score) values (?,?,?,?,?,?)`,
      )
      .run(id, randomUUID(), factoryId, name, '[]', 0.5);
    return id;
  }

  function addScorerResult(input: {
    scorerId: string;
    runId: string;
    classification: string;
    score: number;
    passing: boolean;
    createdAt: string;
  }): void {
    sqlite
      .prepare(
        `insert into scorer_results (id,scorer_id,run_id,classification,score,passing,created_at)
         values (?,?,?,?,?,?,?)`,
      )
      .run(
        `scr_${randomUUID()}`,
        input.scorerId,
        input.runId,
        input.classification,
        input.score,
        input.passing ? 1 : 0,
        input.createdAt,
      );
  }

  function addProposal(input: {
    id: string;
    createdAt: string;
    status?: string;
    pullRequestId?: string | null;
    summary?: string;
  }): void {
    sqlite
      .prepare(
        `insert into self_improvement_proposals
           (id,uid,factory_id,status,summary,run_id,pull_request_id,created_at,group_key)
         values (?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        input.id,
        randomUUID(),
        'fac_1',
        input.status ?? 'OPEN',
        input.summary ?? input.id,
        null,
        input.pullRequestId ?? null,
        input.createdAt,
        input.id,
      );
  }

  return {
    sqlite,
    db,
    addWorkItem,
    addRun,
    addPr,
    addScorer,
    addScorerResult,
    addProposal,
  };
}

describe('computeMetrics — empty factory', () => {
  it('returns zero counts, null medians, null autonomy, and no NaN', () => {
    const { sqlite, db } = fixture();
    const metrics = computeMetrics(db, JANUARY);
    expect(metrics).toMatchObject({
      factoryId: 'fac_1',
      from: '2026-01-01',
      to: '2026-01-31',
      totalRuns: 0,
      prsOpened: 0,
      prsMerged: 0,
      costPerPr: null,
      autonomy: { merged: 0, autonomous: 0, ratio: null },
      cycleTime: {
        kickoffToPr: null,
        prToFirstReview: null,
        firstReviewToMerge: null,
        kickoffToMerge: null,
      },
      runBreakdown: { byAgentType: {}, byStatus: {}, bySource: {}, byModel: {}, byHarness: {} },
      mostExpensivePrs: [],
      scorerCards: [],
      selfImprovementPrs: [],
    });
    expect(JSON.stringify(metrics)).not.toContain('NaN');
    sqlite.close();
  });
});

describe('computeMetrics — run totals and the five breakdowns', () => {
  it('breaks runs down by agent type, status, source, model, and harness', () => {
    const { sqlite, db, addWorkItem, addRun } = fixture();
    const item = addWorkItem('wi_1');
    addRun({
      id: 'run_triage',
      workItemId: item,
      agentId: 'agt_triage',
      stage: 'TRIAGE',
      queuedAt: '2026-01-02T00:00:00.000Z',
    });
    addRun({ id: 'run_impl', workItemId: item, agentId: 'agt_impl', queuedAt: '2026-01-03T00:00:00.000Z' });
    addRun({
      id: 'run_failed',
      workItemId: item,
      agentId: 'agt_impl',
      status: 'FAILED',
      source: 'FOLLOWUP',
      model: 'claude-x',
      harness: 'claude-code',
      queuedAt: '2026-01-04T00:00:00.000Z',
    });
    addRun({
      id: 'run_review',
      workItemId: item,
      agentId: 'agt_review',
      stage: 'REVIEW',
      source: 'VERIFY',
      model: null,
      harness: 'codex',
      queuedAt: '2026-01-05T00:00:00.000Z',
    });
    // Outside the range and in another factory: neither may appear.
    addRun({ id: 'run_before', workItemId: item, agentId: 'agt_impl', queuedAt: '2025-12-31T23:59:59.999Z' });
    addRun({
      id: 'run_other_factory',
      workItemId: addWorkItem('wi_2', 'fac_2'),
      agentId: 'agt_impl',
      factoryId: 'fac_2',
      queuedAt: '2026-01-04T00:00:00.000Z',
    });

    const metrics = computeMetrics(db, JANUARY);
    expect(metrics.totalRuns).toBe(4);
    expect(metrics.runBreakdown.byAgentType).toEqual({ IMPLEMENT: 2, REVIEW: 1, TRIAGE: 1 });
    expect(metrics.runBreakdown.byStatus).toEqual({ FAILED: 1, SUCCEEDED: 3 });
    expect(metrics.runBreakdown.bySource).toEqual({ FOLLOWUP: 1, MANUAL: 2, VERIFY: 1 });
    expect(metrics.runBreakdown.byModel).toEqual({ 'claude-x': 1, 'gpt-5': 2, unknown: 1 });
    expect(metrics.runBreakdown.byHarness).toEqual({ 'claude-code': 1, codex: 1, demo: 2 });
    sqlite.close();
  });
});

describe('computeMetrics — PRs opened and merged', () => {
  it('counts opened by created_at and merged by merged_at independently', () => {
    const { sqlite, db, addWorkItem, addPr } = fixture();
    const item = addWorkItem('wi_1');
    addPr({ id: 'pr_opened_only', workItemId: item, createdAt: '2026-01-10T00:00:00.000Z', mergedAt: '2026-03-01T00:00:00.000Z' });
    addPr({ id: 'pr_merged_only', workItemId: item, createdAt: '2025-12-20T00:00:00.000Z', mergedAt: '2026-01-15T00:00:00.000Z' });
    addPr({ id: 'pr_both', workItemId: item, createdAt: '2026-01-20T00:00:00.000Z', mergedAt: '2026-01-25T00:00:00.000Z' });
    addPr({ id: 'pr_old_merge', workItemId: item, createdAt: '2025-12-01T00:00:00.000Z', mergedAt: '2026-01-02T00:00:00.000Z' });

    const metrics = computeMetrics(db, JANUARY);
    // Opened: pr_opened_only, pr_both. Merged: pr_merged_only, pr_both, pr_old_merge.
    // Merged may exceed opened because the two counts use different sources.
    expect(metrics.prsOpened).toBe(2);
    expect(metrics.prsMerged).toBe(3);
    sqlite.close();
  });
});

describe('computeMetrics — range boundaries', () => {
  it('treats a date-only `to` as the end of that day and includes both endpoints', () => {
    const { sqlite, db, addWorkItem, addPr, addRun } = fixture();
    const item = addWorkItem('wi_1');
    addPr({ id: 'pr_at_from', workItemId: item, createdAt: '2026-01-01T00:00:00.000Z' });
    addPr({ id: 'pr_at_to', workItemId: item, createdAt: '2026-01-31T23:59:59.999Z' });
    addPr({ id: 'pr_after', workItemId: item, createdAt: '2026-02-01T00:00:00.000Z' });
    addRun({ id: 'run_at_to', workItemId: item, agentId: 'agt_impl', queuedAt: '2026-01-31T23:59:59.999Z' });
    addRun({ id: 'run_after', workItemId: item, agentId: 'agt_impl', queuedAt: '2026-02-01T00:00:00.000Z' });

    const metrics = computeMetrics(db, JANUARY);
    expect(metrics.prsOpened).toBe(2);
    expect(metrics.totalRuns).toBe(1);

    const narrow = computeMetrics(db, {
      factoryId: 'fac_1',
      from: '2026-01-01T00:00:00.000Z',
      to: '2026-01-31T12:00:00.000Z',
    });
    // An explicit timestamp is inclusive and not widened to the end of the day.
    expect(narrow.prsOpened).toBe(1);
    expect(narrow.totalRuns).toBe(0);
    sqlite.close();
  });
});

describe('computeMetrics — autonomy', () => {
  it('is the share of merged PRs with no human push, null when nothing merged', () => {
    const { sqlite, db, addWorkItem, addPr } = fixture();
    const item = addWorkItem('wi_1');
    addPr({ id: 'pr_a', workItemId: item, createdAt: '2026-01-02T00:00:00.000Z', mergedAt: '2026-01-03T00:00:00.000Z', humanPushCount: 0 });
    addPr({ id: 'pr_b', workItemId: item, createdAt: '2026-01-04T00:00:00.000Z', mergedAt: '2026-01-05T00:00:00.000Z', humanPushCount: 0 });
    addPr({ id: 'pr_c', workItemId: item, createdAt: '2026-01-06T00:00:00.000Z', mergedAt: '2026-01-07T00:00:00.000Z', humanPushCount: 2 });
    // Merged outside the range: not part of the ratio.
    addPr({ id: 'pr_d', workItemId: item, createdAt: '2026-01-08T00:00:00.000Z', mergedAt: '2026-02-05T00:00:00.000Z', humanPushCount: 0 });

    const metrics = computeMetrics(db, JANUARY);
    expect(metrics.autonomy.merged).toBe(3);
    expect(metrics.autonomy.autonomous).toBe(2);
    expect(metrics.autonomy.ratio).toBeCloseTo(2 / 3, 10);
    sqlite.close();
  });
});

describe('median, autonomyRatio, and mostExpensivePrs helpers', () => {
  it('takes the mean of the middle two values for an even-sized set', () => {
    expect(median([])).toBeNull();
    expect(median([5])).toBe(5);
    expect(median([1, 2, 3])).toBe(2);
    expect(median([1, 2, 3, 4])).toBe(2.5);
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });

  it('returns null autonomy for an empty denominator instead of zero', () => {
    expect(autonomyRatio([])).toBeNull();
    expect(autonomyRatio([{ humanPushCount: 0 }])).toBe(1);
    expect(autonomyRatio([{ humanPushCount: 0 }, { humanPushCount: 0 }, { humanPushCount: 2 }])).toBeCloseTo(2 / 3, 10);
  });

  it('sorts by cost descending, ties by PR number, and caps the list', () => {
    const prs = [
      { uid: 'pr_a', number: 1, title: 'a', costCents: 900 },
      { uid: 'pr_b', number: 2, title: 'b', costCents: 500 },
      { uid: 'pr_c', number: 3, title: 'c', costCents: 500 },
    ];
    expect(mostExpensivePrs(prs).map((pr) => pr.number)).toEqual([1, 2, 3]);
    expect(mostExpensivePrs(prs, 2).map((pr) => pr.number)).toEqual([1, 2]);
    expect(prs.map((pr) => pr.number)).toEqual([1, 2, 3]);

    const many = Array.from({ length: 12 }, (_, index) => ({
      uid: `pr_${index}`,
      number: index + 1,
      title: `pr ${index}`,
      costCents: index,
    }));
    expect(mostExpensivePrs(many)).toHaveLength(10);
    expect(mostExpensivePrs(many)[0]?.costCents).toBe(11);
  });
});

describe('computeMetrics — cycle time', () => {
  it('measures kickoff from the work item first run and keeps stages independent', () => {
    const { sqlite, db, addWorkItem, addRun, addPr } = fixture();

    // The PR is produced by the IMPLEMENT run, but work began with TRIAGE.
    const itemA = addWorkItem('wi_a');
    addRun({ id: 'run_a_triage', workItemId: itemA, agentId: 'agt_triage', stage: 'TRIAGE', queuedAt: '2026-01-01T00:00:00.000Z' });
    addRun({ id: 'run_a_impl', workItemId: itemA, agentId: 'agt_impl', queuedAt: '2026-01-05T00:00:00.000Z' });
    addPr({
      id: 'pr_a',
      workItemId: itemA,
      runId: 'run_a_impl',
      createdAt: '2026-01-06T00:00:00.000Z',
      firstReviewAt: '2026-01-07T00:00:00.000Z',
      mergedAt: '2026-01-09T00:00:00.000Z',
    });

    // Merged without a review: counted in kickoff→PR and kickoff→merge only.
    const itemB = addWorkItem('wi_b');
    addRun({ id: 'run_b_impl', workItemId: itemB, agentId: 'agt_impl', queuedAt: '2026-01-02T00:00:00.000Z' });
    addPr({
      id: 'pr_b',
      workItemId: itemB,
      runId: 'run_b_impl',
      createdAt: '2026-01-03T00:00:00.000Z',
      mergedAt: '2026-01-04T00:00:00.000Z',
    });

    const itemC = addWorkItem('wi_c');
    addRun({ id: 'run_c_impl', workItemId: itemC, agentId: 'agt_impl', queuedAt: '2026-01-01T12:00:00.000Z' });
    addPr({
      id: 'pr_c',
      workItemId: itemC,
      runId: 'run_c_impl',
      createdAt: '2026-01-02T12:00:00.000Z',
      firstReviewAt: '2026-01-03T00:00:00.000Z',
      mergedAt: '2026-01-04T00:00:00.000Z',
    });

    const { cycleTime: cycle } = computeMetrics(db, JANUARY);
    // kickoff→PR: [7200, 1440, 1440] minutes.
    expect(cycle.kickoffToPr).toBe(1440);
    // Review stages are measured over the two PRs that had a review.
    expect(cycle.prToFirstReview).toBe(1080);
    expect(cycle.firstReviewToMerge).toBe(2160);
    // Headline kickoff→merge: [11520, 2880, 3600] minutes.
    expect(cycle.kickoffToMerge).toBe(3600);
    // Stage medians do not sum to the headline.
    expect(cycle.kickoffToMerge).not.toBe(
      (cycle.kickoffToPr ?? 0) + (cycle.prToFirstReview ?? 0) + (cycle.firstReviewToMerge ?? 0),
    );
    sqlite.close();
  });

  it('skips unmerged PRs and review-less PRs when computing the helper', () => {
    const merged = {
      createdAt: '2026-01-02T00:00:00.000Z',
      firstReviewAt: '2026-01-03T00:00:00.000Z',
      mergedAt: '2026-01-04T00:00:00.000Z',
      kickoffAt: '2026-01-01T00:00:00.000Z',
    };
    const unmerged = {
      createdAt: '2026-01-02T00:00:00.000Z',
      firstReviewAt: null,
      mergedAt: null,
      kickoffAt: '2026-01-01T00:00:00.000Z',
    };
    expect(cycleTime([merged, unmerged])).toEqual({
      kickoffToPr: 1440,
      prToFirstReview: 1440,
      firstReviewToMerge: 1440,
      kickoffToMerge: 4320,
    });
    expect(cycleTime([unmerged])).toEqual({
      kickoffToPr: null,
      prToFirstReview: null,
      firstReviewToMerge: null,
      kickoffToMerge: null,
    });
  });
});

describe('isBenchmarkRun and benchmark exclusion', () => {
  it('detects the benchmark markers in run metadata', () => {
    expect(isBenchmarkRun({ metadata: { benchmarkRunId: 'bmr_1' } })).toBe(true);
    expect(isBenchmarkRun({ metadata: '{"benchmarkRunId":"bmr_1","trialId":"bmtl_1"}' })).toBe(true);
    expect(isBenchmarkRun({ metadata: { trialId: 'bmtl_1' } })).toBe(false);
    expect(isBenchmarkRun({ metadata: '{}' })).toBe(false);
    expect(isBenchmarkRun({ metadata: 'not json' })).toBe(false);
    expect(isBenchmarkRun({})).toBe(false);
  });

  it('changes no headline number when a benchmark trial and its PR are added', () => {
    const { sqlite, db, addWorkItem, addRun, addPr } = fixture();
    const item = addWorkItem('wi_1');
    addRun({ id: 'run_real', workItemId: item, agentId: 'agt_impl', queuedAt: '2026-01-05T00:00:00.000Z', costCents: 1000 });
    addPr({
      id: 'pr_real',
      workItemId: item,
      runId: 'run_real',
      createdAt: '2026-01-06T00:00:00.000Z',
      firstReviewAt: '2026-01-07T00:00:00.000Z',
      mergedAt: '2026-01-08T00:00:00.000Z',
    });
    const before = computeMetrics(db, JANUARY);

    // A trial is a real run that can open a real PR, queued before the real work.
    addRun({
      id: 'run_trial',
      workItemId: item,
      agentId: 'agt_impl',
      queuedAt: '2025-12-01T00:00:00.000Z',
      costCents: 5000,
      metadata: { benchmarkRunId: 'bmr_1', trialId: 'bmtl_1' },
    });
    addPr({
      id: 'pr_trial',
      workItemId: item,
      runId: 'run_trial',
      createdAt: '2026-01-02T00:00:00.000Z',
      mergedAt: '2026-01-03T00:00:00.000Z',
    });

    expect(computeMetrics(db, JANUARY)).toEqual(before);
    sqlite.close();
  });
});

describe('computeMetrics — cost per PR and most expensive PRs', () => {
  it('attributes a root run whole subtree once, split across its PRs', () => {
    const { sqlite, db, addWorkItem, addRun, addPr } = fixture();
    const itemA = addWorkItem('wi_a');
    addRun({ id: 'run_root', workItemId: itemA, agentId: 'agt_impl', queuedAt: '2026-01-02T00:00:00.000Z', costCents: 1000 });
    addRun({
      id: 'run_child',
      workItemId: itemA,
      agentId: 'agt_review',
      queuedAt: '2026-01-03T00:00:00.000Z',
      costCents: 500,
      parentRunId: 'run_root',
    });
    addPr({ id: 'pr_child', workItemId: itemA, runId: 'run_child', createdAt: '2026-01-04T00:00:00.000Z' });
    addPr({ id: 'pr_parent', workItemId: itemA, runId: 'run_root', createdAt: '2026-01-05T00:00:00.000Z' });

    const itemB = addWorkItem('wi_b');
    addRun({ id: 'run_other', workItemId: itemB, agentId: 'agt_impl', queuedAt: '2026-01-02T00:00:00.000Z', costCents: 1001 });
    addPr({ id: 'pr_other', workItemId: itemB, runId: 'run_other', createdAt: '2026-01-06T00:00:00.000Z' });

    // A root with no PR anywhere in its subtree costs money but attributes none.
    const itemC = addWorkItem('wi_c');
    addRun({ id: 'run_priceless', workItemId: itemC, agentId: 'agt_impl', queuedAt: '2026-01-02T00:00:00.000Z', costCents: 9999 });

    const metrics = computeMetrics(db, JANUARY);
    expect(metrics.mostExpensivePrs.map((pr) => [pr.number, pr.costCents])).toEqual([
      [3, 1001],
      [1, 750],
      [2, 750],
    ]);
    // Median of [750, 750, 1001].
    expect(metrics.costPerPr).toBe(750);
    sqlite.close();
  });

  it('puts the split remainder on the lowest-numbered PR so the shares sum exactly', () => {
    const { sqlite, db, addWorkItem, addRun, addPr } = fixture();
    const item = addWorkItem('wi_1');
    addRun({ id: 'run_root', workItemId: item, agentId: 'agt_impl', queuedAt: '2026-01-02T00:00:00.000Z', costCents: 1000 });
    addPr({ id: 'pr_1', workItemId: item, runId: 'run_root', createdAt: '2026-01-03T00:00:00.000Z' });
    addPr({ id: 'pr_2', workItemId: item, runId: 'run_root', createdAt: '2026-01-04T00:00:00.000Z' });
    addPr({ id: 'pr_3', workItemId: item, runId: 'run_root', createdAt: '2026-01-05T00:00:00.000Z' });

    const metrics = computeMetrics(db, JANUARY);
    const shares = metrics.mostExpensivePrs.map((pr) => pr.costCents);
    expect(shares).toEqual([334, 333, 333]);
    expect(shares.reduce((total, cents) => total + cents, 0)).toBe(1000);
    sqlite.close();
  });
});

describe('computeMetrics — scorer cards', () => {
  it('reports the recent classification distribution per scorer', () => {
    const { sqlite, db, addWorkItem, addRun, addScorer, addScorerResult } = fixture();
    const item = addWorkItem('wi_1');
    addRun({ id: 'run_1', workItemId: item, agentId: 'agt_impl', queuedAt: '2026-01-02T00:00:00.000Z' });
    addRun({ id: 'run_2', workItemId: item, agentId: 'agt_impl', queuedAt: '2026-01-02T00:10:00.000Z' });
    addRun({ id: 'run_3', workItemId: item, agentId: 'agt_impl', queuedAt: '2026-01-02T00:20:00.000Z' });
    addRun({
      id: 'run_trial',
      workItemId: item,
      agentId: 'agt_impl',
      queuedAt: '2026-01-02T00:30:00.000Z',
      metadata: { benchmarkRunId: 'bmr_1', trialId: 'bmtl_1' },
    });
    const quality = addScorer('quality');
    addScorerResult({ scorerId: quality, runId: 'run_1', classification: 'pass', score: 0.9, passing: true, createdAt: '2026-01-10T00:00:00.000Z' });
    addScorerResult({ scorerId: quality, runId: 'run_2', classification: 'pass', score: 0.7, passing: true, createdAt: '2026-01-11T00:00:00.000Z' });
    addScorerResult({ scorerId: quality, runId: 'run_3', classification: 'fail', score: 0.2, passing: false, createdAt: '2026-01-12T00:00:00.000Z' });
    // Trial runs are synthetic: their scores must not reach a card.
    addScorerResult({ scorerId: quality, runId: 'run_trial', classification: 'fail', score: 0, passing: false, createdAt: '2026-01-13T00:00:00.000Z' });
    const risk = addScorer('risk');
    addScorerResult({ scorerId: risk, runId: 'run_1', classification: 'good', score: 0.6, passing: true, createdAt: '2026-01-09T00:00:00.000Z' });

    const metrics = computeMetrics(db, JANUARY);
    expect(metrics.scorerCards).toEqual([
      {
        scorerUid: expect.any(String),
        name: 'quality',
        classifications: { fail: 1, pass: 2 },
        total: 3,
        passing: 2,
        medianScore: 0.7,
        latestAt: '2026-01-12T00:00:00.000Z',
      },
      {
        scorerUid: expect.any(String),
        name: 'risk',
        classifications: { good: 1 },
        total: 1,
        passing: 1,
        medianScore: 0.6,
        latestAt: '2026-01-09T00:00:00.000Z',
      },
    ]);
    sqlite.close();
  });

  it('keeps only the twenty most recent results per scorer', () => {
    const { sqlite, db, addWorkItem, addRun, addScorer, addScorerResult } = fixture();
    const item = addWorkItem('wi_1');
    const scorer = addScorer('quality');
    for (let index = 0; index < 21; index += 1) {
      const minute = String(index).padStart(2, '0');
      const runId = `run_${index}`;
      addRun({
        id: runId,
        workItemId: item,
        agentId: 'agt_impl',
        queuedAt: `2026-01-02T00:${minute}:00.000Z`,
      });
      addScorerResult({
        scorerId: scorer,
        runId,
        classification: index === 20 ? 'new' : 'old',
        score: 0.5,
        passing: true,
        createdAt: `2026-01-10T00:${minute}:00.000Z`,
      });
    }

    const [card] = computeMetrics(db, JANUARY).scorerCards;
    expect(card?.total).toBe(20);
    expect(card?.classifications).toEqual({ new: 1, old: 19 });
    sqlite.close();
  });
});

describe('computeMetrics — self-improvement PRs', () => {
  it('returns the three newest proposals regardless of the requested range', () => {
    const { sqlite, db, addWorkItem, addPr, addProposal } = fixture();
    const item = addWorkItem('wi_1');
    addPr({ id: 'pr_1', workItemId: item, createdAt: '2025-11-05T00:00:00.000Z' });
    addProposal({ id: 'sip_1', createdAt: '2025-11-01T00:00:00.000Z' });
    addProposal({ id: 'sip_2', createdAt: '2025-11-02T00:00:00.000Z' });
    addProposal({ id: 'sip_3', createdAt: '2025-11-03T00:00:00.000Z', pullRequestId: 'pr_1' });
    addProposal({ id: 'sip_4', createdAt: '2025-11-04T00:00:00.000Z', status: 'MERGED' });

    const metrics = computeMetrics(db, JANUARY);
    expect(metrics.selfImprovementPrs.map((proposal) => proposal.summary)).toEqual([
      'sip_4',
      'sip_3',
      'sip_2',
    ]);
    expect(metrics.selfImprovementPrs[0]?.status).toBe('MERGED');
    expect(metrics.selfImprovementPrs[1]?.pullRequest).toMatchObject({ number: 1, status: 'OPEN' });
    expect(metrics.selfImprovementPrs[2]?.pullRequest).toBeNull();
    sqlite.close();
  });
});
