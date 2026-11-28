import { describe, expect, it } from 'vitest';
import {
  attributeCostToPrs,
  costPerPr,
  type CostPr,
  type CostRun,
  type CostSettings,
  estimateRunCost,
  type ModelRate,
  totalRunCostCents,
} from '../../src/core/cost';

const rate = (input: number, output: number, compute = 0): ModelRate => ({
  inputCentsPerMillionTokens: input,
  outputCentsPerMillionTokens: output,
  computeCentsPerMinute: compute,
});

const settingsWith = (over: Partial<CostSettings> = {}): CostSettings => ({
  models: {},
  defaultRates: rate(0, 0),
  platformFeeCents: 0,
  ...over,
});

const run = (over: Partial<CostRun> & { id: string }): CostRun => ({
  parentRunId: null,
  model: 'm-known',
  inputTokens: 0,
  outputTokens: 0,
  startedAt: null,
  finishedAt: null,
  ...over,
});

const pr = (id: string, runId: string): CostPr => ({ id, runId });

describe('estimateRunCost', () => {
  it('bills input and output tokens at the run model rates', () => {
    const settings = settingsWith({ models: { 'm-known': rate(300, 1500) } });
    const result = estimateRunCost(
      run({ id: 'run_a', inputTokens: 1_000_000, outputTokens: 500_000 }),
      [],
      settings,
    );

    expect(result.cents).toBe(1050);
    expect(result.breakdown).toEqual({
      inputCents: 300,
      outputCents: 750,
      computeCents: 0,
      platformFeeCents: 0,
      runCount: 1,
    });
  });

  it('rounds compute to whole cents only at the end', () => {
    const settings = settingsWith({ models: { 'm-known': rate(0, 0, 1) } });

    const below = estimateRunCost(
      run({
        id: 'run_short',
        startedAt: '2026-01-01T00:00:00.000Z',
        finishedAt: '2026-01-01T00:00:24.000Z',
      }),
      [],
      settings,
    );
    expect(below.cents).toBe(0);

    const above = estimateRunCost(
      run({
        id: 'run_long',
        startedAt: '2026-01-01T00:00:00.000Z',
        finishedAt: '2026-01-01T00:00:36.000Z',
      }),
      [],
      settings,
    );
    expect(above.cents).toBe(1);
    expect(above.breakdown.computeCents).toBe(1);
  });

  it('includes children tokens and compute in the run total', () => {
    const settings = settingsWith({
      models: { 'm-known': rate(1000, 0), 'm-cheap': rate(100, 0, 2) },
    });
    const parent = run({ id: 'run_parent', inputTokens: 1_000_000 });
    const children = [
      run({ id: 'run_child_a', parentRunId: 'run_parent', model: 'm-cheap', inputTokens: 1_000_000 }),
      run({
        id: 'run_child_b',
        parentRunId: 'run_child_a',
        model: 'm-cheap',
        startedAt: '2026-01-01T00:00:00.000Z',
        finishedAt: '2026-01-01T00:10:00.000Z',
      }),
    ];

    const result = estimateRunCost(parent, children, settings);

    // parent 1000 + child_a 100 + child_b compute 10 minutes at 2 cents
    expect(result.cents).toBe(1120);
    expect(result.breakdown.runCount).toBe(3);
  });

  it('applies each run model rates to its own tokens, not one rate to summed tokens', () => {
    const settings = settingsWith({
      models: { 'm-pricey': rate(1000, 0), 'm-cheap': rate(100, 0) },
    });
    const parent = run({ id: 'run_parent', model: 'm-pricey', inputTokens: 1_000_000 });
    const children = [
      run({ id: 'run_child', parentRunId: 'run_parent', model: 'm-cheap', inputTokens: 1_000_000 }),
    ];

    const result = estimateRunCost(parent, children, settings);

    expect(result.cents).toBe(1100);
  });

  it('charges the platform fee once per run row in the subtree', () => {
    const settings = settingsWith({ platformFeeCents: 25 });
    const parent = run({ id: 'run_parent' });
    const children = [
      run({ id: 'run_child_a', parentRunId: 'run_parent' }),
      run({ id: 'run_child_b', parentRunId: 'run_parent' }),
    ];

    const result = estimateRunCost(parent, children, settings);

    expect(result.cents).toBe(75);
    expect(result.breakdown.platformFeeCents).toBe(75);
    expect(result.breakdown.runCount).toBe(3);
    expect(estimateRunCost(parent, [], settings).cents).toBe(25);
  });

  it('rounds once at the end, not per component', () => {
    const settings = settingsWith({ defaultRates: rate(500_000, 0, 1) });
    const result = estimateRunCost(
      run({
        id: 'run_half',
        model: 'm-unknown',
        inputTokens: 1,
        startedAt: '2026-01-01T00:00:00.000Z',
        finishedAt: '2026-01-01T00:00:30.000Z',
      }),
      [],
      settings,
    );

    // 0.5 cents of input plus 0.5 cents of compute is 1 cent in total.
    // Rounding each component first would report 2.
    expect(result.breakdown.inputCents + result.breakdown.computeCents).toBe(2);
    expect(result.cents).toBe(1);
  });

  it('uses the default rates for an unknown or missing model', () => {
    const settings = settingsWith({
      models: { 'm-known': rate(1, 1) },
      defaultRates: rate(300, 1500),
    });

    for (const model of ['m-mystery', null]) {
      const result = estimateRunCost(
        run({ id: 'run_a', model, inputTokens: 1_000_000, outputTokens: 500_000 }),
        [],
        settings,
      );
      expect(result.cents).toBe(1050);
    }
  });

  it('treats missing usage and timestamps as zero', () => {
    const settings = settingsWith({
      models: { 'm-known': rate(300, 1500, 5) },
      platformFeeCents: 25,
    });

    const result = estimateRunCost(
      run({ id: 'run_empty', inputTokens: null, outputTokens: null, startedAt: null }),
      [],
      settings,
    );

    expect(result.cents).toBe(25);
  });

  it('does not charge compute for a run that has not started', () => {
    const settings = settingsWith({ models: { 'm-known': rate(0, 0, 60) } });

    const result = estimateRunCost(
      run({ id: 'run_queued', startedAt: null, finishedAt: null }),
      [],
      settings,
    );

    expect(result.breakdown.computeCents).toBe(0);
  });
});

describe('attributeCostToPrs', () => {
  it('splits a run cost evenly across its PRs and keeps the remainder deterministic', () => {
    const settings = settingsWith({ models: { 'm-known': rate(1000, 0) } });
    const runs = [run({ id: 'run_a', inputTokens: 1_051_000 })];
    const prs = [pr('pr_b', 'run_a'), pr('pr_a', 'run_a')];

    const shares = attributeCostToPrs(runs, prs, settings);

    expect(shares.get('pr_a')).toBe(526);
    expect(shares.get('pr_b')).toBe(525);
    expect([...shares.values()].reduce((sum, value) => sum + value, 0)).toBe(1051);
  });

  it('attributes a subtree once, across both root and child PRs', () => {
    const settings = settingsWith({ models: { 'm-known': rate(1000, 0) } });
    const runs = [
      run({ id: 'run_parent', inputTokens: 1_000_000 }),
      run({ id: 'run_child', parentRunId: 'run_parent', inputTokens: 500_000 }),
    ];
    const prs = [pr('pr_parent', 'run_parent'), pr('pr_child', 'run_child')];

    const shares = attributeCostToPrs(runs, prs, settings);

    expect(shares.get('pr_parent')).toBe(750);
    expect(shares.get('pr_child')).toBe(750);
    expect([...shares.values()].reduce((sum, value) => sum + value, 0)).toBe(
      totalRunCostCents(runs, settings),
    );
  });

  it('leaves a run with no PR out of per-PR attribution but inside total cost', () => {
    const settings = settingsWith({ models: { 'm-known': rate(1000, 0) } });
    const runs = [
      run({ id: 'run_with_pr', inputTokens: 1_000_000 }),
      run({ id: 'run_without_pr', inputTokens: 500_000 }),
    ];
    const prs = [pr('pr_a', 'run_with_pr')];

    const shares = attributeCostToPrs(runs, prs, settings);

    expect(shares.get('pr_a')).toBe(1000);
    expect(shares.size).toBe(1);
    expect(totalRunCostCents(runs, settings)).toBe(1500);
  });

  it('attributes nothing when no PR was produced anywhere in the subtree', () => {
    const settings = settingsWith({ models: { 'm-known': rate(1000, 0) } });
    const runs = [run({ id: 'run_a', inputTokens: 1_000_000 })];

    expect(attributeCostToPrs(runs, [], settings).size).toBe(0);
    expect(totalRunCostCents(runs, settings)).toBe(1000);
  });

  it('treats a run whose parent is not in the list as a root', () => {
    const settings = settingsWith({ models: { 'm-known': rate(1000, 0) } });
    const runs = [run({ id: 'run_orphan', parentRunId: 'run_missing', inputTokens: 1_000_000 })];

    expect(totalRunCostCents(runs, settings)).toBe(1000);
    expect(attributeCostToPrs(runs, [pr('pr_a', 'run_orphan')], settings).get('pr_a')).toBe(1000);
  });

  it('ignores PRs whose run is outside the supplied runs', () => {
    const settings = settingsWith({ models: { 'm-known': rate(1000, 0) } });
    const runs = [run({ id: 'run_a', inputTokens: 1_000_000 })];

    const shares = attributeCostToPrs(runs, [pr('pr_other', 'run_elsewhere')], settings);

    expect(shares.size).toBe(0);
  });
});

describe('costPerPr', () => {
  it('returns the median cost across PRs opened in the range', () => {
    const settings = settingsWith({ models: { 'm-known': rate(1000, 0) } });
    const runs = [
      run({ id: 'run_low', inputTokens: 100_000 }),
      run({ id: 'run_mid', inputTokens: 200_000 }),
      run({ id: 'run_high', inputTokens: 400_000 }),
    ];
    const prs = [pr('pr_low', 'run_low'), pr('pr_mid', 'run_mid'), pr('pr_high', 'run_high')];

    expect(costPerPr(runs, prs, settings)).toBe(200);
  });

  it('averages the two middle values for an even-sized set', () => {
    const settings = settingsWith({ models: { 'm-known': rate(1000, 0) } });
    const runs = [
      run({ id: 'run_a', inputTokens: 100_000 }),
      run({ id: 'run_b', inputTokens: 200_000 }),
      run({ id: 'run_c', inputTokens: 300_000 }),
      run({ id: 'run_d', inputTokens: 401_000 }),
    ];
    const prs = ['a', 'b', 'c', 'd'].map((key) => pr(`pr_${key}`, `run_${key}`));

    expect(costPerPr(runs, prs, settings)).toBe(250);
  });

  it('returns null when no PR was produced', () => {
    const settings = settingsWith({ models: { 'm-known': rate(1000, 0) } });

    expect(costPerPr([], [], settings)).toBeNull();
    expect(costPerPr([run({ id: 'run_a', inputTokens: 1_000_000 })], [], settings)).toBeNull();
  });
});
