import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Db } from '../db/client';
import {
  benchmarkRuns,
  benchmarkTasks,
  benchmarkTrials,
  scorerResults,
} from '../db/schema';
import type { BenchmarkRunStatus, BenchmarkTrialStatus } from '../shared/types';
import { AppError } from '../shared/errors';
import {
  listTrials,
  toRunDto,
  trialConfiguration,
  type BenchmarkConfiguration,
  type BenchmarkTrialDto,
} from './benchmarks';
import { parseJson } from './json';

/**
 * One trial, flattened for aggregation. `passing` is null when no scorer result
 * exists for the trial's run, which is different from a failing trial.
 */
export interface TrialOutcome {
  trialId: string;
  taskId: string;
  taskName: string;
  configuration: BenchmarkConfiguration;
  status: BenchmarkTrialStatus;
  score: number | null;
  passing: boolean | null;
  costCents: number;
}

/** Aggregate for one configuration across every task and repetition. */
export interface ConfigurationSummary {
  label: string;
  configuration: BenchmarkConfiguration;
  trials: number;
  completed: number;
  passing: number;
  failed: number;
  /** `completed / trials`: the share of this configuration's trials that ran to completion. */
  coverage: number;
  /** Mean score across completed trials, or `null` when nothing was scored. */
  meanScore: number | null;
  /**
   * `meanScore x coverage`, the key both rankings use. A configuration that
   * finished one trial of ten cannot outrank one that finished all ten, however
   * high that single score was.
   */
  effectiveScore: number | null;
  passRate: number | null;
  totalCostCents: number;
  /**
   * Effective score per cent spent; `null` when nothing was scored or nothing
   * was spent. The ranking still treats a free configuration as the most efficient.
   */
  scorePerCent: number | null;
}

export interface TaskConfigurationGrid {
  taskId: string;
  taskName: string;
  configurations: { label: string; meanScore: number | null; trials: number; completed: number }[];
}

export interface BenchmarkResults {
  benchmarkRunId: string;
  benchmarkUid: string;
  status: BenchmarkRunStatus;
  /**
   * Highest effective score (mean x coverage); ties go to the cheaper
   * configuration, then the label.
   */
  recommendation: ConfigurationSummary | null;
  /** Highest effective score per cent; a free configuration never divides by zero. */
  mostEfficient: ConfigurationSummary | null;
  /** Cheapest configuration with at least one passing trial. */
  lowestCost: ConfigurationSummary | null;
  configurations: ConfigurationSummary[];
  tasks: TaskConfigurationGrid[];
  trials: BenchmarkTrialDto[];
  totals: { trials: number; completed: number; passing: number; totalCostCents: number };
}

function mean(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function compareLabels(a: ConfigurationSummary, b: ConfigurationSummary): number {
  return a.label.localeCompare(b.label) || a.configuration.harness.localeCompare(b.configuration.harness);
}

/**
 * Deterministic, documented tie-breaks: higher effective score, then cheaper,
 * then label. Coverage is part of the key, so a configuration that completed a
 * tenth of its trials loses to one that completed all of them.
 */
function compareRecommendation(a: ConfigurationSummary, b: ConfigurationSummary): number {
  return (
    (b.effectiveScore ?? 0) - (a.effectiveScore ?? 0) ||
    a.totalCostCents - b.totalCostCents ||
    compareLabels(a, b)
  );
}

function efficiency(summary: ConfigurationSummary): number | null {
  if (summary.effectiveScore === null) return null;
  if (summary.totalCostCents <= 0) {
    // A free configuration is infinitely efficient, but a zero score is still
    // not a recommendation; rank it above any paid configuration instead of
    // dividing by zero.
    return summary.effectiveScore > 0 ? Number.POSITIVE_INFINITY : 0;
  }
  return (summary.effectiveScore * 100) / summary.totalCostCents;
}

function compareEfficiency(a: ConfigurationSummary, b: ConfigurationSummary): number {
  const ea = efficiency(a) ?? Number.NEGATIVE_INFINITY;
  const eb = efficiency(b) ?? Number.NEGATIVE_INFINITY;
  if (ea !== eb) return eb - ea;
  return compareRecommendation(a, b);
}

function compareCost(a: ConfigurationSummary, b: ConfigurationSummary): number {
  return (
    a.totalCostCents - b.totalCostCents ||
    (b.effectiveScore ?? 0) - (a.effectiveScore ?? 0) ||
    compareLabels(a, b)
  );
}

function groupKey(configuration: BenchmarkConfiguration): string {
  return `${configuration.label}\u0000${configuration.harness}\u0000${configuration.model ?? ''}\u0000${configuration.runner ?? ''}`;
}

/**
 * Aggregates trial outcomes into the three recommendations and the per-task
 * grid. Pure: no database, clock, or randomness, so the tie-breaks are testable.
 *
 * A configuration with no scored trial contributes no mean, so it can never be
 * recommended; it still appears in `configurations` so the UI can show that it
 * failed or was cancelled. When no configuration produced a scored trial all
 * three recommendations are `null` rather than throwing.
 *
 * Ranking uses `effectiveScore` (mean x coverage), not the bare mean: a
 * configuration that succeeded once out of ten is not a better recommendation
 * than one that succeeded ten times out of ten.
 */
export function summarizeOutcomes(outcomes: readonly TrialOutcome[]): {
  recommendation: ConfigurationSummary | null;
  mostEfficient: ConfigurationSummary | null;
  lowestCost: ConfigurationSummary | null;
  configurations: ConfigurationSummary[];
  tasks: TaskConfigurationGrid[];
  totals: { trials: number; completed: number; passing: number; totalCostCents: number };
} {
  const groups = new Map<string, TrialOutcome[]>();
  for (const outcome of outcomes) {
    const key = groupKey(outcome.configuration);
    const bucket = groups.get(key);
    if (bucket) bucket.push(outcome);
    else groups.set(key, [outcome]);
  }

  const configurations: ConfigurationSummary[] = [];
  for (const bucket of groups.values()) {
    const first = bucket[0];
    if (!first) continue;
    const scores = bucket
      .map((outcome) => outcome.score)
      .filter((score): score is number => score !== null);
    const completed = bucket.filter((outcome) => outcome.status === 'SUCCEEDED').length;
    const measured = bucket.filter((outcome) => outcome.passing !== null).length;
    const passing = bucket.filter((outcome) => outcome.passing === true).length;
    const failed = bucket.filter((outcome) => outcome.status === 'FAILED').length;
    const totalCostCents = bucket.reduce((sum, outcome) => sum + outcome.costCents, 0);
    const meanScore = mean(scores);
    const coverage = bucket.length === 0 ? 0 : completed / bucket.length;
    const effectiveScore = meanScore === null ? null : meanScore * coverage;
    const summary: ConfigurationSummary = {
      label: first.configuration.label,
      configuration: first.configuration,
      trials: bucket.length,
      completed,
      passing,
      failed,
      coverage,
      meanScore,
      effectiveScore,
      // The denominator is trials a scorer actually judged, so an unscored
      // configuration reports "not measured" instead of a zero pass rate.
      passRate: measured === 0 ? null : passing / measured,
      totalCostCents,
      scorePerCent: null,
    };
    summary.scorePerCent =
      effectiveScore !== null && totalCostCents > 0 ? (effectiveScore * 100) / totalCostCents : null;
    configurations.push(summary);
  }
  configurations.sort(compareLabels);

  const scored = configurations.filter((summary) => summary.effectiveScore !== null);
  const recommendation = scored.length > 0 ? [...scored].sort(compareRecommendation)[0] ?? null : null;
  const mostEfficient = scored.length > 0 ? [...scored].sort(compareEfficiency)[0] ?? null : null;
  const lowestCostCandidates = configurations.filter((summary) => summary.passing > 0);
  const lowestCost =
    lowestCostCandidates.length > 0 ? [...lowestCostCandidates].sort(compareCost)[0] ?? null : null;

  const taskGroups = new Map<string, { taskId: string; taskName: string; bucket: TrialOutcome[] }>();
  for (const outcome of outcomes) {
    const existing = taskGroups.get(outcome.taskId);
    if (existing) existing.bucket.push(outcome);
    else
      taskGroups.set(outcome.taskId, {
        taskId: outcome.taskId,
        taskName: outcome.taskName,
        bucket: [outcome],
      });
  }
  // Task ids are prefixed ULIDs, so sorting them is not creation order. The
  // caller supplies trials in creation order (`listTrials` orders by rowid) and
  // the grid keeps that order.
  const tasks: TaskConfigurationGrid[] = [...taskGroups.values()].map((group) => {
    const byConfiguration = new Map<string, TrialOutcome[]>();
    for (const outcome of group.bucket) {
      const key = groupKey(outcome.configuration);
      const bucket = byConfiguration.get(key);
      if (bucket) bucket.push(outcome);
      else byConfiguration.set(key, [outcome]);
    }
    const cells = [...byConfiguration.values()]
      .map((bucket) => {
        const first = bucket[0];
        if (!first) return null;
        const scores = bucket
          .map((outcome) => outcome.score)
          .filter((score): score is number => score !== null);
        return {
          label: first.configuration.label,
          meanScore: mean(scores),
          trials: bucket.length,
          completed: bucket.filter((outcome) => outcome.status === 'SUCCEEDED').length,
        };
      })
      .filter((cell): cell is NonNullable<typeof cell> => cell !== null)
      .sort((a, b) => a.label.localeCompare(b.label));
    return { taskId: group.taskId, taskName: group.taskName, configurations: cells };
  });

  return {
    recommendation,
    mostEfficient,
    lowestCost,
    configurations,
    tasks,
    totals: {
      trials: outcomes.length,
      completed: outcomes.filter((outcome) => outcome.status === 'SUCCEEDED').length,
      passing: outcomes.filter((outcome) => outcome.passing === true).length,
      totalCostCents: outcomes.reduce((sum, outcome) => sum + outcome.costCents, 0),
    },
  };
}

/**
 * Whether a trial passed. `null` means "not measured": the trial did not
 * succeed, no scorer was selected, or a selected scorer produced no result at
 * all. That last case matters — a scorer that never dispatched is an
 * infrastructure gap, and counting it as a failure would understate passRate.
 */
export function trialPassing(
  status: BenchmarkTrialStatus,
  selectedScorerIds: readonly string[],
  results: readonly { scorerId: string; passing: boolean }[],
): boolean | null {
  if (status !== 'SUCCEEDED' || selectedScorerIds.length === 0) return null;
  const present = new Set(results.map((result) => result.scorerId));
  if (selectedScorerIds.some((scorerId) => !present.has(scorerId))) return null;
  const passingScorers = new Set(
    results.filter((result) => result.passing).map((result) => result.scorerId),
  );
  return selectedScorerIds.every((scorerId) => passingScorers.has(scorerId));
}

/**
 * Loads a benchmark run's trials and scorer results, then summarizes them. A
 * trial passes only when every selected scorer result for its run passed, so a
 * partially-scored trial is not credited as passing.
 */
export function summarizeResults(db: Db, benchmarkRunId: string): BenchmarkResults {
  const run = db.select().from(benchmarkRuns).where(eq(benchmarkRuns.id, benchmarkRunId)).get();
  if (!run) throw new AppError('resource_not_found', 'Benchmark run not found', 404);
  const runDto = toRunDto(run);

  const trialRows = db
    .select()
    .from(benchmarkTrials)
    .where(eq(benchmarkTrials.benchmarkRunId, benchmarkRunId))
    .orderBy(sql`rowid`)
    .all();
  const taskNames = new Map(
    db
      .select()
      .from(benchmarkTasks)
      .where(eq(benchmarkTasks.benchmarkId, run.benchmarkId))
      .all()
      .map((task) => [task.id, task.name]),
  );

  const selectedScorers = parseJson<string[]>(run.scorerIds, []);
  const runIds = trialRows
    .map((row) => row.runId)
    .filter((id): id is string => typeof id === 'string' && id.length > 0);
  const resultsByRun = new Map<string, { scorerId: string; passing: boolean }[]>();
  if (runIds.length > 0 && selectedScorers.length > 0) {
    const rows = db
      .select()
      .from(scorerResults)
      .where(and(inArray(scorerResults.runId, runIds), inArray(scorerResults.scorerId, selectedScorers)))
      .all();
    for (const row of rows) {
      const bucket = resultsByRun.get(row.runId);
      const entry = { scorerId: row.scorerId, passing: row.passing };
      if (bucket) bucket.push(entry);
      else resultsByRun.set(row.runId, [entry]);
    }
  }

  const outcomes: TrialOutcome[] = trialRows.map((row) => {
    const configuration = trialConfiguration(row.configuration);
    const results = row.runId ? (resultsByRun.get(row.runId) ?? []) : [];
    const passing = trialPassing(row.status as BenchmarkTrialStatus, selectedScorers, results);
    return {
      trialId: row.id,
      taskId: row.taskId,
      taskName: taskNames.get(row.taskId) ?? '',
      configuration,
      status: row.status as BenchmarkTrialStatus,
      score: row.score,
      passing,
      costCents: row.costCents,
    };
  });

  const summary = summarizeOutcomes(outcomes);
  return {
    benchmarkRunId: run.id,
    benchmarkUid: run.uid,
    status: runDto.status,
    ...summary,
    trials: listTrials(db, run.id),
  };
}
