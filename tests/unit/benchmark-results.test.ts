import { describe, expect, it } from 'vitest';
import { summarizeOutcomes, trialPassing, type TrialOutcome } from '../../src/core/benchmark-results';
import type { BenchmarkConfiguration } from '../../src/core/benchmarks';

function config(harness: string, overrides: Partial<BenchmarkConfiguration> = {}): BenchmarkConfiguration {
  return { harness, model: null, runner: null, label: harness, ...overrides };
}

let trialCounter = 0;

function outcome(
  overrides: Partial<Omit<TrialOutcome, 'configuration'>> & { configuration?: BenchmarkConfiguration } = {},
): TrialOutcome {
  trialCounter += 1;
  return {
    trialId: overrides.trialId ?? `bmtl_${String(trialCounter).padStart(4, '0')}`,
    taskId: overrides.taskId ?? 'bmt_1',
    taskName: overrides.taskName ?? 'Refund bug',
    configuration: overrides.configuration ?? config('demo'),
    status: overrides.status ?? 'SUCCEEDED',
    score: overrides.score === undefined ? 0.8 : overrides.score,
    passing: overrides.passing === undefined ? true : overrides.passing,
    costCents: overrides.costCents ?? 100,
  };
}

function scored(
  label: string,
  scores: readonly number[],
  costCents: number,
  passing = true,
): TrialOutcome[] {
  return scores.map((score) =>
    outcome({ configuration: config(label), score, passing, costCents }),
  );
}

describe('trialPassing', () => {
  it('is not measured when a selected scorer produced no result', () => {
    // One of two scorers never dispatched: an infrastructure gap, not a fail.
    expect(trialPassing('SUCCEEDED', ['s1', 's2'], [{ scorerId: 's1', passing: true }])).toBeNull();
  });

  it('fails only when every selected scorer reported and one failed', () => {
    expect(
      trialPassing('SUCCEEDED', ['s1', 's2'], [
        { scorerId: 's1', passing: true },
        { scorerId: 's2', passing: false },
      ]),
    ).toBe(false);
  });

  it('passes when every selected scorer reported a pass', () => {
    expect(
      trialPassing('SUCCEEDED', ['s1', 's2'], [
        { scorerId: 's1', passing: true },
        { scorerId: 's2', passing: true },
      ]),
    ).toBe(true);
  });

  it('is not measured without selected scorers or without a successful run', () => {
    expect(trialPassing('SUCCEEDED', [], [])).toBeNull();
    expect(trialPassing('FAILED', ['s1'], [{ scorerId: 's1', passing: true }])).toBeNull();
    expect(trialPassing('CANCELLED', ['s1'], [])).toBeNull();
  });
});

describe('benchmark result summary', () => {
  it('recommends the configuration with the highest mean score', () => {
    const summary = summarizeOutcomes([
      ...scored('demo', [0.9, 0.7], 100),
      ...scored('openai', [0.5, 0.6], 100),
      ...scored('anthropic', [0.8, 0.85], 100),
    ]);
    expect(summary.recommendation?.label).toBe('anthropic');
    expect(summary.recommendation?.meanScore).toBeCloseTo(0.825);
  });

  it('keeps tasks in the order their trials were created', () => {
    // Ids are prefixed ULIDs, so a lexical sort would reorder them.
    const summary = summarizeOutcomes([
      outcome({ taskId: 'bmt_z', taskName: 'Second task' }),
      outcome({ taskId: 'bmt_a', taskName: 'First task' }),
    ]);
    expect(summary.tasks.map((task) => task.taskId)).toEqual(['bmt_z', 'bmt_a']);
  });

  it('does not let a one-of-ten configuration outrank one that completes all ten', () => {
    const flaky = [
      outcome({ configuration: config('flaky'), score: 1, passing: true }),
      ...Array.from({ length: 9 }, () =>
        outcome({ configuration: config('flaky'), status: 'FAILED', score: null, passing: null }),
      ),
    ];
    const steady = Array.from({ length: 10 }, () =>
      outcome({ configuration: config('steady'), score: 0.8, passing: true }),
    );

    const summary = summarizeOutcomes([...flaky, ...steady]);
    expect(summary.recommendation?.label).toBe('steady');

    const flakySummary = summary.configurations.find((entry) => entry.label === 'flaky');
    expect(flakySummary?.coverage).toBeCloseTo(0.1);
    expect(flakySummary?.meanScore).toBe(1);
    expect(flakySummary?.effectiveScore).toBeCloseTo(0.1);

    const steadySummary = summary.configurations.find((entry) => entry.label === 'steady');
    expect(steadySummary?.coverage).toBe(1);
    expect(steadySummary?.effectiveScore).toBeCloseTo(0.8);
  });

  it('breaks a mean-score tie in favour of the cheaper configuration', () => {
    const summary = summarizeOutcomes([
      ...scored('expensive', [0.8], 400),
      ...scored('cheap', [0.8], 100),
    ]);
    expect(summary.recommendation?.label).toBe('cheap');
  });

  it('breaks a score and cost tie by label, so the result is deterministic', () => {
    const summary = summarizeOutcomes([
      ...scored('zeta', [0.8], 100),
      ...scored('alpha', [0.8], 100),
    ]);
    expect(summary.recommendation?.label).toBe('alpha');
  });

  it('picks the highest score per cent as the most efficient configuration', () => {
    const summary = summarizeOutcomes([
      // 0.8 / 400 cents = 0.2 points per cent
      ...scored('pricey', [0.8], 400),
      // 0.4 / 100 cents = 0.4 points per cent
      ...scored('lean', [0.4], 100),
    ]);
    expect(summary.mostEfficient?.label).toBe('lean');
    expect(summary.mostEfficient?.scorePerCent).toBeCloseTo(0.4);
  });

  it('treats a free configuration as most efficient without dividing by zero', () => {
    const summary = summarizeOutcomes([
      ...scored('free', [0.9], 0),
      ...scored('paid', [0.5], 100),
    ]);
    expect(summary.mostEfficient?.label).toBe('free');
    // A per-cent figure is undefined at zero cost, so the API reports null.
    expect(summary.mostEfficient?.scorePerCent).toBeNull();
  });

  it('does not rank a free but worthless configuration as efficient', () => {
    const summary = summarizeOutcomes([
      ...scored('free', [0], 0, false),
      ...scored('paid', [0.1], 100, false),
    ]);
    expect(summary.mostEfficient?.label).toBe('paid');
  });

  it('picks the cheapest configuration that produced a passing trial', () => {
    const summary = summarizeOutcomes([
      // Cheapest overall, but nothing passed.
      ...scored('broken', [0.2, 0.1], 10, false),
      ...scored('solid', [0.7], 50),
      ...scored('gold', [0.95], 80),
    ]);
    expect(summary.lowestCost?.label).toBe('solid');
  });

  it('returns null for all three recommendations when no trial was scored', () => {
    const summary = summarizeOutcomes([
      outcome({ configuration: config('demo'), status: 'FAILED', score: null, passing: null }),
      outcome({ configuration: config('openai'), status: 'CANCELLED', score: null, passing: null }),
    ]);
    expect(summary.recommendation).toBeNull();
    expect(summary.mostEfficient).toBeNull();
    expect(summary.lowestCost).toBeNull();
    expect(summary.configurations).toHaveLength(2);
    expect(summary.totals.completed).toBe(0);
  });

  it('ignores a cancelled trial when averaging a configuration', () => {
    const summary = summarizeOutcomes([
      outcome({ configuration: config('demo'), score: 0.6, costCents: 100 }),
      outcome({ configuration: config('demo'), status: 'CANCELLED', score: null, passing: null, costCents: 0 }),
    ]);
    const demo = summary.configurations.find((entry) => entry.label === 'demo');
    expect(demo?.meanScore).toBeCloseTo(0.6);
    expect(demo?.completed).toBe(1);
    expect(demo?.trials).toBe(2);
  });

  it('reports no pass rate when no trial was measured', () => {
    const summary = summarizeOutcomes([
      outcome({ configuration: config('demo'), status: 'SUCCEEDED', score: null, passing: null }),
    ]);
    const demo = summary.configurations[0];
    expect(demo?.completed).toBe(1);
    expect(demo?.passing).toBe(0);
    expect(demo?.passRate).toBeNull();
  });

  it('computes the pass rate over measured trials only', () => {
    const summary = summarizeOutcomes([
      outcome({ configuration: config('demo'), passing: true }),
      outcome({ configuration: config('demo'), status: 'SUCCEEDED', score: null, passing: null }),
    ]);
    expect(summary.configurations[0]?.passRate).toBe(1);
  });

  it('reports a per-task grid of mean scores per configuration', () => {
    const summary = summarizeOutcomes([
      outcome({ taskId: 'bmt_1', taskName: 'Refund bug', configuration: config('demo'), score: 0.9 }),
      outcome({ taskId: 'bmt_1', taskName: 'Refund bug', configuration: config('openai'), score: 0.3 }),
      outcome({ taskId: 'bmt_2', taskName: 'Docs typo', configuration: config('demo'), score: 0.5 }),
    ]);
    expect(summary.tasks).toHaveLength(2);
    const refund = summary.tasks.find((task) => task.taskId === 'bmt_1');
    expect(refund?.taskName).toBe('Refund bug');
    expect(refund?.configurations.find((cell) => cell.label === 'demo')?.meanScore).toBeCloseTo(0.9);
    expect(refund?.configurations.find((cell) => cell.label === 'openai')?.meanScore).toBeCloseTo(0.3);
    expect(summary.totals.trials).toBe(3);
    expect(summary.totals.totalCostCents).toBe(300);
  });
});
