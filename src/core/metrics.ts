import { eq } from 'drizzle-orm';
import type { Db } from '../db/client';
import {
  agents,
  pullRequests,
  runs,
  scorerResults,
  scorers,
  selfImprovementProposals,
} from '../db/schema';
import type { ProposalStatus, PullRequestStatus } from '../shared/types';
import { parseJson } from './json';

export type MetricsRunRow = typeof runs.$inferSelect;
export type MetricsPullRequestRow = typeof pullRequests.$inferSelect;
type RunRow = MetricsRunRow;
type PrRow = MetricsPullRequestRow;

const SCORER_CARD_WINDOW = 20;
const SELF_IMPROVEMENT_LIMIT = 3;

/** §18.1. Counts per bucket; the model bucket uses `unknown` when a run has none. */
export interface MetricsRunBreakdown {
  byAgentType: Record<string, number>;
  byStatus: Record<string, number>;
  bySource: Record<string, number>;
  byModel: Record<string, number>;
  byHarness: Record<string, number>;
}

/** §18.1. Medians in minutes; `null` when no merged PR contributes to the stage. */
export interface MetricsCycleTime {
  kickoffToPr: number | null;
  prToFirstReview: number | null;
  firstReviewToMerge: number | null;
  kickoffToMerge: number | null;
}

export interface MetricsAutonomy {
  merged: number;
  autonomous: number;
  /** autonomous / merged, or `null` — never 0 — when nothing merged in range. */
  ratio: number | null;
}

export interface MetricsPrCost {
  uid: string;
  number: number;
  title: string;
  costCents: number;
}

export interface MetricsScorerCard {
  scorerUid: string;
  name: string;
  /** Classification value -> count over the scorer's most recent results. */
  classifications: Record<string, number>;
  total: number;
  passing: number;
  medianScore: number | null;
  latestAt: string | null;
}

export interface MetricsProposal {
  uid: string;
  status: ProposalStatus;
  summary: string;
  createdAt: string;
  pullRequest: {
    uid: string;
    number: number;
    url: string | null;
    status: PullRequestStatus;
  } | null;
}

/** Dashboard payload. Every value is recomputed from source rows on each request. */
export interface FactoryMetrics {
  factoryId: string;
  from: string;
  to: string;
  totalRuns: number;
  runBreakdown: MetricsRunBreakdown;
  prsOpened: number;
  prsMerged: number;
  autonomy: MetricsAutonomy;
  cycleTime: MetricsCycleTime;
  costPerPr: number | null;
  mostExpensivePrs: MetricsPrCost[];
  scorerCards: MetricsScorerCard[];
  selfImprovementPrs: MetricsProposal[];
}

/**
 * Benchmark trials are real runs that exist to measure the factory, not to
 * deliver its work, and they can open real PRs. Every headline query excludes
 * them and the PRs their runs produced through this one predicate, so the
 * filter cannot be applied in one query and forgotten in another.
 */
export function isBenchmarkRun(run: { metadata?: unknown }): boolean {
  const metadata =
    typeof run.metadata === 'string'
      ? parseJson<Record<string, unknown>>(run.metadata, {})
      : run.metadata;
  if (typeof metadata !== 'object' || metadata === null) return false;
  const benchmarkRunId = (metadata as Record<string, unknown>).benchmarkRunId;
  return typeof benchmarkRunId === 'string' && benchmarkRunId.length > 0;
}

/**
 * Median of the values in minutes or cents. For an even-sized set this is the
 * mean of the two middle values — `sorted[n / 2]` is wrong for even counts.
 */
export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle] ?? null;
  const lower = sorted[middle - 1];
  const upper = sorted[middle];
  if (lower === undefined || upper === undefined) return null;
  return (lower + upper) / 2;
}

/** Merged PRs with no human push over merged PRs. `null`, not 0, for an empty denominator. */
export function autonomyRatio(merged: readonly { humanPushCount: number }[]): number | null {
  if (merged.length === 0) return null;
  const autonomous = merged.filter((pr) => pr.humanPushCount === 0).length;
  return autonomous / merged.length;
}

export interface CycleTimePr {
  createdAt: string;
  firstReviewAt: string | null;
  mergedAt: string | null;
  /** Earliest `queued_at` across all runs of the PR's work item. */
  kickoffAt: string;
}

/**
 * Stage medians for merged PRs. A PR without a first review is measured for
 * kickoff→PR and kickoff→merge only. The stages are independent: their medians
 * do not sum to the headline, by design (§18.1).
 */
export function cycleTime(prs: readonly CycleTimePr[]): MetricsCycleTime {
  const kickoffToPr: number[] = [];
  const prToFirstReview: number[] = [];
  const firstReviewToMerge: number[] = [];
  const kickoffToMerge: number[] = [];
  for (const pr of prs) {
    const mergedAt = pr.mergedAt;
    if (mergedAt === null) continue;
    pushMinutes(kickoffToPr, pr.kickoffAt, pr.createdAt);
    pushMinutes(kickoffToMerge, pr.kickoffAt, mergedAt);
    const firstReviewAt = pr.firstReviewAt;
    if (firstReviewAt === null) continue;
    pushMinutes(prToFirstReview, pr.createdAt, firstReviewAt);
    pushMinutes(firstReviewToMerge, firstReviewAt, mergedAt);
  }
  return {
    kickoffToPr: median(kickoffToPr),
    prToFirstReview: median(prToFirstReview),
    firstReviewToMerge: median(firstReviewToMerge),
    kickoffToMerge: median(kickoffToMerge),
  };
}

/** Descending by cost, ties by PR number then uid, capped at `limit` (10 by default). */
export function mostExpensivePrs(prs: readonly MetricsPrCost[], limit = 10): MetricsPrCost[] {
  return [...prs]
    .sort(
      (a, b) => b.costCents - a.costCents || a.number - b.number || a.uid.localeCompare(b.uid),
    )
    .slice(0, limit);
}

export interface MetricsRange {
  factoryId: string;
  /** ISO 8601 UTC date or timestamp; the lower bound is inclusive. */
  from: string;
  /** ISO 8601 UTC date or timestamp; a date-only value covers that whole day. */
  to: string;
}

export interface MetricsInputs {
  factoryId: string;
  /** Non-benchmark runs with their joined agent type, unfiltered by range. */
  measuredRunRows: { run: RunRow; agentType: string | null }[];
  measuredRuns: RunRow[];
  benchmarkRunIds: Set<string>;
  kickoffByWorkItem: Map<string, string>;
  countedPrs: PrRow[];
  costByPrUid: Map<string, number>;
  scorerCards: MetricsScorerCard[];
  selfImprovementPrs: MetricsProposal[];
}

/**
 * Loads every source row and derived map the metrics projection needs. One call
 * can serve many ranges through `metricsFromInputs`, which is what lets the
 * daily series reuse a single scan.
 */
export function loadMetricsInputs(db: Db, factoryId: string): MetricsInputs {
  const runRows = db
    .select({ run: runs, agentType: agents.agentType })
    .from(runs)
    .leftJoin(agents, eq(agents.id, runs.agentId))
    .where(eq(runs.factoryId, factoryId))
    .all();

  const measuredRunRows: { run: RunRow; agentType: string | null }[] = [];
  const measuredRuns: RunRow[] = [];
  const benchmarkRunIds = new Set<string>();
  for (const row of runRows) {
    if (isBenchmarkRun(row.run)) {
      benchmarkRunIds.add(row.run.id);
      continue;
    }
    measuredRunRows.push({ run: row.run, agentType: row.agentType });
    measuredRuns.push(row.run);
  }

  const kickoffByWorkItem = new Map<string, string>();
  for (const run of measuredRuns) {
    const current = kickoffByWorkItem.get(run.workItemId);
    if (current === undefined || run.queuedAt < current) {
      kickoffByWorkItem.set(run.workItemId, run.queuedAt);
    }
  }

  const prRows = db
    .select()
    .from(pullRequests)
    .where(eq(pullRequests.factoryId, factoryId))
    .all();
  const countedPrs = prRows.filter(
    (pr) => pr.runId === null || !benchmarkRunIds.has(pr.runId),
  );

  return {
    factoryId,
    measuredRunRows,
    measuredRuns,
    benchmarkRunIds,
    kickoffByWorkItem,
    countedPrs,
    costByPrUid: attributeSubtreeCosts(measuredRuns, countedPrs),
    scorerCards: computeScorerCards(db, factoryId, benchmarkRunIds),
    selfImprovementPrs: listNewestProposals(db, factoryId),
  };
}

/**
 * §18.1 headline metrics for a factory and range, from preloaded inputs.
 * `from` and `to` are echoed unchanged; the lower bound is inclusive, and a
 * date-only upper bound covers that whole day.
 */
export function metricsFromInputs(inputs: MetricsInputs, range: MetricsRange): FactoryMetrics {
  const lower = rangeLowerBound(range.from);
  const upper = rangeUpperBound(range.to);

  const countedRuns = inputs.measuredRunRows.filter((row) =>
    withinRange(row.run.queuedAt, lower, upper),
  );
  const openedPrs = inputs.countedPrs.filter((pr) => withinRange(pr.createdAt, lower, upper));
  const mergedPrs = inputs.countedPrs.filter((pr) => withinRange(pr.mergedAt, lower, upper));

  const cycle = cycleTime(
    mergedPrs.map((pr) => ({
      createdAt: pr.createdAt,
      firstReviewAt: pr.firstReviewAt,
      mergedAt: pr.mergedAt,
      kickoffAt: inputs.kickoffByWorkItem.get(pr.workItemId) ?? pr.createdAt,
    })),
  );

  const openedCosts = openedPrs.map((pr) => inputs.costByPrUid.get(pr.uid) ?? 0);

  return {
    factoryId: inputs.factoryId,
    from: range.from,
    to: range.to,
    totalRuns: countedRuns.length,
    runBreakdown: {
      byAgentType: tally(countedRuns, (row) => row.agentType ?? 'unknown'),
      byStatus: tally(countedRuns, (row) => row.run.status),
      bySource: tally(countedRuns, (row) => row.run.source),
      byModel: tally(countedRuns, (row) => row.run.model ?? 'unknown'),
      byHarness: tally(countedRuns, (row) => row.run.harness),
    },
    prsOpened: openedPrs.length,
    prsMerged: mergedPrs.length,
    autonomy: {
      merged: mergedPrs.length,
      autonomous: mergedPrs.filter((pr) => pr.humanPushCount === 0).length,
      ratio: autonomyRatio(mergedPrs),
    },
    cycleTime: cycle,
    costPerPr: openedPrs.length === 0 ? null : median(openedCosts),
    mostExpensivePrs: mostExpensivePrs(
      openedPrs.map((pr) => ({
        uid: pr.uid,
        number: pr.number,
        title: pr.title,
        costCents: inputs.costByPrUid.get(pr.uid) ?? 0,
      })),
    ),
    scorerCards: inputs.scorerCards,
    selfImprovementPrs: inputs.selfImprovementPrs,
  };
}

/**
 * §18.1 headline metrics for a factory and range, always recomputed from
 * `runs`, `pull_requests`, and `scorer_results` — never from `metrics_daily`.
 *
 * Runs are placed in the range by `queued_at`; PRs opened by `created_at` and
 * PRs merged by `merged_at`, counted independently (a range's merged count can
 * exceed its opened count).
 */
export function computeMetrics(db: Db, range: MetricsRange): FactoryMetrics {
  return metricsFromInputs(loadMetricsInputs(db, range.factoryId), range);
}

/** One scan for many day-ranges. Each day is exactly `computeMetrics` for it. */
export function computeMetricsSeries(
  db: Db,
  factoryId: string,
  days: readonly string[],
): FactoryMetrics[] {
  const inputs = loadMetricsInputs(db, factoryId);
  return days.map((day) => metricsFromInputs(inputs, { factoryId, from: day, to: day }));
}

function rangeLowerBound(from: string): string {
  return from.length === 10 ? `${from}T00:00:00.000Z` : from;
}

/** A date-only upper bound covers the whole day; an explicit timestamp stays exact. */
function rangeUpperBound(to: string): string {
  return to.length === 10 ? `${to}T23:59:59.999Z` : to;
}

function withinRange(at: string | null, lower: string, upper: string): boolean {
  if (at === null) return false;
  return at >= lower && at <= upper;
}

function pushMinutes(target: number[], start: string, end: string): void {
  const minutes = minutesBetween(start, end);
  if (minutes !== null) target.push(minutes);
}

function minutesBetween(start: string, end: string): number | null {
  const startMs = Date.parse(start);
  const endMs = Date.parse(end);
  if (Number.isNaN(startMs) || Number.isNaN(endMs)) return null;
  return (endMs - startMs) / 60_000;
}

function tally<T>(rows: readonly T[], bucketOf: (row: T) => string): Record<string, number> {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const bucket = bucketOf(row);
    counts.set(bucket, (counts.get(bucket) ?? 0) + 1);
  }
  return Object.fromEntries([...counts.entries()].sort(([a], [b]) => a.localeCompare(b)));
}

/**
 * Cost attribution is per root run: a root's whole subtree cost — its own
 * stored `cost_cents` plus every descendant's — is split evenly across every
 * PR produced anywhere in that subtree, so each PR is attributed once. Child
 * runs are never attributed separately. The integer remainder goes to the
 * lowest-numbered PR so the shares sum exactly to the total.
 */
function attributeSubtreeCosts(runRows: readonly RunRow[], prs: readonly PrRow[]): Map<string, number> {
  const knownIds = new Set(runRows.map((row) => row.id));
  const costById = new Map<string, number>();
  const childrenByParent = new Map<string, string[]>();
  for (const row of runRows) {
    costById.set(row.id, row.costCents ?? 0);
    if (row.parentRunId !== null && knownIds.has(row.parentRunId)) {
      const siblings = childrenByParent.get(row.parentRunId);
      if (siblings) siblings.push(row.id);
      else childrenByParent.set(row.parentRunId, [row.id]);
    }
  }

  const prsByRunId = new Map<string, PrRow[]>();
  for (const pr of prs) {
    if (pr.runId === null) continue;
    const produced = prsByRunId.get(pr.runId);
    if (produced) produced.push(pr);
    else prsByRunId.set(pr.runId, [pr]);
  }

  const costByPrUid = new Map<string, number>();
  for (const root of runRows) {
    const parentRunId = root.parentRunId;
    if (parentRunId !== null && knownIds.has(parentRunId)) continue;

    const subtree: string[] = [];
    const stack: string[] = [root.id];
    while (stack.length > 0) {
      const id = stack.pop();
      if (id === undefined) break;
      subtree.push(id);
      const children = childrenByParent.get(id);
      if (children) stack.push(...children);
    }

    let totalCents = 0;
    const producedPrs: PrRow[] = [];
    for (const id of subtree) {
      totalCents += costById.get(id) ?? 0;
      const produced = prsByRunId.get(id);
      if (produced) producedPrs.push(...produced);
    }
    if (totalCents === 0 || producedPrs.length === 0) continue;

    const uniquePrs = [...new Map(producedPrs.map((pr) => [pr.uid, pr])).values()].sort(
      (a, b) => a.number - b.number || a.uid.localeCompare(b.uid),
    );
    const share = Math.floor(totalCents / uniquePrs.length);
    let remainder = totalCents - share * uniquePrs.length;
    for (const pr of uniquePrs) {
      const extra = remainder > 0 ? 1 : 0;
      if (remainder > 0) remainder -= 1;
      costByPrUid.set(pr.uid, (costByPrUid.get(pr.uid) ?? 0) + share + extra);
    }
  }
  return costByPrUid;
}

/** Recent classification distribution per scorer, over its latest results only. */
function computeScorerCards(
  db: Db,
  factoryId: string,
  benchmarkRunIds: ReadonlySet<string>,
): MetricsScorerCard[] {
  const scorerRows = db
    .select({ id: scorers.id, uid: scorers.uid, name: scorers.name })
    .from(scorers)
    .where(eq(scorers.factoryId, factoryId))
    .all();
  if (scorerRows.length === 0) return [];

  const resultRows = db
    .select({
      id: scorerResults.id,
      scorerId: scorerResults.scorerId,
      runId: scorerResults.runId,
      classification: scorerResults.classification,
      score: scorerResults.score,
      passing: scorerResults.passing,
      createdAt: scorerResults.createdAt,
    })
    .from(scorerResults)
    .innerJoin(runs, eq(runs.id, scorerResults.runId))
    .where(eq(runs.factoryId, factoryId))
    .all()
    .filter((row) => !benchmarkRunIds.has(row.runId));

  const byScorer = new Map<string, typeof resultRows>();
  for (const row of resultRows) {
    const owned = byScorer.get(row.scorerId);
    if (owned) owned.push(row);
    else byScorer.set(row.scorerId, [row]);
  }

  const cards = scorerRows.map((scorer) => {
    const recent = [...(byScorer.get(scorer.id) ?? [])]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id))
      .slice(0, SCORER_CARD_WINDOW);
    return {
      scorerUid: scorer.uid,
      name: scorer.name,
      classifications: tally(recent, (row) => row.classification),
      total: recent.length,
      passing: recent.filter((row) => row.passing).length,
      medianScore: median(recent.map((row) => row.score)),
      latestAt: recent[0]?.createdAt ?? null,
    };
  });
  return cards.sort((a, b) => a.name.localeCompare(b.name));
}

/** Independent of the requested range: the three newest proposals for the factory. */
function listNewestProposals(db: Db, factoryId: string): MetricsProposal[] {
  const proposalRows = db
    .select()
    .from(selfImprovementProposals)
    .where(eq(selfImprovementProposals.factoryId, factoryId))
    .all();
  const newest = [...proposalRows]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.uid.localeCompare(b.uid))
    .slice(0, SELF_IMPROVEMENT_LIMIT);
  return newest.map((proposal) => {
    const pr =
      proposal.pullRequestId === null
        ? undefined
        : db.select().from(pullRequests).where(eq(pullRequests.id, proposal.pullRequestId)).get();
    return {
      uid: proposal.uid,
      status: proposal.status as ProposalStatus,
      summary: proposal.summary,
      createdAt: proposal.createdAt,
      pullRequest: pr
        ? {
            uid: pr.uid,
            number: pr.number,
            url: pr.url,
            status: pr.status as PullRequestStatus,
          }
        : null,
    };
  });
}
