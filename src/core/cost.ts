const UNITS_PER_CENT = 1_000_000;

/** Rates are integer cents per million tokens and cents per minute. */
export interface ModelRate {
  inputCentsPerMillionTokens: number;
  outputCentsPerMillionTokens: number;
  computeCentsPerMinute: number;
}

export interface CostSettings {
  models: Record<string, ModelRate>;
  defaultRates: ModelRate;
  platformFeeCents: number;
}

/** The subset of a `runs` row the cost model reads. */
export interface CostRun {
  id: string;
  parentRunId?: string | null;
  model?: string | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  startedAt?: string | null;
  finishedAt?: string | null;
}

/** The subset of a `pull_requests` row the cost model reads. */
export interface CostPr {
  id: string;
  runId?: string | null;
}

export interface CostBreakdown {
  inputCents: number;
  outputCents: number;
  computeCents: number;
  platformFeeCents: number;
  runCount: number;
}

export interface RunCost {
  /** Authoritative total: one rounding of the combined subtree numerator. */
  cents: number;
  /** Components for display. Each is rounded on its own, so the components can
   * differ from `cents` by one cent. */
  breakdown: CostBreakdown;
}

export const DEFAULT_COST_SETTINGS: CostSettings = {
  models: {},
  defaultRates: {
    inputCentsPerMillionTokens: 300,
    outputCentsPerMillionTokens: 1500,
    computeCentsPerMinute: 5,
  },
  platformFeeCents: 25,
};

function ratesFor(settings: CostSettings, model: string | null | undefined): ModelRate {
  if (model && Object.hasOwn(settings.models, model)) {
    const rates = settings.models[model];
    if (rates) return rates;
  }
  return settings.defaultRates;
}

function usage(value: number | null | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

/** Wall-clock minutes between start and finish; fractional, rounded only with the total. */
function computeMinutes(run: CostRun): number {
  if (!run.startedAt || !run.finishedAt) return 0;
  const started = Date.parse(run.startedAt);
  const finished = Date.parse(run.finishedAt);
  if (!Number.isFinite(started) || !Number.isFinite(finished) || finished <= started) return 0;
  return (finished - started) / 60_000;
}

/**
 * Estimates a run's cost, including every run passed in `children`.
 *
 * `children` is the run's whole flat subtree, not just its direct children.
 * Each run is billed at its own model's rates, and the platform fee is charged
 * once per run row. All terms are accumulated as exact fractions of a cent and
 * rounded exactly once, because rounding each component can be off by a cent.
 */
export function estimateRunCost(
  run: CostRun,
  children: readonly CostRun[],
  settings: CostSettings,
): RunCost {
  let inputUnits = 0;
  let outputUnits = 0;
  let computeUnits = 0;
  let feeUnits = 0;

  for (const current of [run, ...children]) {
    const rates = ratesFor(settings, current.model);
    inputUnits += usage(current.inputTokens) * rates.inputCentsPerMillionTokens;
    outputUnits += usage(current.outputTokens) * rates.outputCentsPerMillionTokens;
    computeUnits += computeMinutes(current) * rates.computeCentsPerMinute * UNITS_PER_CENT;
    feeUnits += settings.platformFeeCents * UNITS_PER_CENT;
  }

  const totalUnits = inputUnits + outputUnits + computeUnits + feeUnits;
  return {
    cents: Math.round(totalUnits / UNITS_PER_CENT),
    breakdown: {
      inputCents: Math.round(inputUnits / UNITS_PER_CENT),
      outputCents: Math.round(outputUnits / UNITS_PER_CENT),
      computeCents: Math.round(computeUnits / UNITS_PER_CENT),
      platformFeeCents: Math.round(feeUnits / UNITS_PER_CENT),
      runCount: 1 + children.length,
    },
  };
}

interface Subtree {
  root: CostRun;
  descendants: CostRun[];
}

/**
 * Splits the run list into root subtrees. A run whose parent is not present is
 * treated as a root so no run is silently dropped.
 */
function rootSubtrees(runs: readonly CostRun[]): Subtree[] {
  const byId = new Map(runs.map((entry) => [entry.id, entry]));
  const childrenByParent = new Map<string, CostRun[]>();
  const roots: CostRun[] = [];

  for (const entry of runs) {
    const parentId = entry.parentRunId ?? null;
    if (parentId === null || !byId.has(parentId)) {
      roots.push(entry);
      continue;
    }
    const siblings = childrenByParent.get(parentId);
    if (siblings) siblings.push(entry);
    else childrenByParent.set(parentId, [entry]);
  }

  return roots.map((root) => {
    const descendants: CostRun[] = [];
    const seen = new Set<string>([root.id]);
    const pending = [root];
    while (pending.length > 0) {
      const current = pending.pop();
      if (!current) break;
      for (const child of childrenByParent.get(current.id) ?? []) {
        if (seen.has(child.id)) continue;
        seen.add(child.id);
        descendants.push(child);
        pending.push(child);
      }
    }
    return { root, descendants };
  });
}

/** Total estimated cost of every run, with each root subtree rounded once. */
export function totalRunCostCents(runs: readonly CostRun[], settings: CostSettings): number {
  return rootSubtrees(runs).reduce(
    (total, { root, descendants }) => total + estimateRunCost(root, descendants, settings).cents,
    0,
  );
}

/**
 * Attributes cost to PRs by root subtree: each root's subtree cost is split
 * evenly across every PR produced anywhere in that subtree, so a PR is counted
 * once. Sub-cent remainders go to the lowest PR ids first, so the shares always
 * sum exactly to the subtree total.
 */
export function attributeCostToPrs(
  runs: readonly CostRun[],
  prs: readonly CostPr[],
  settings: CostSettings,
): Map<string, number> {
  const prsByRun = new Map<string, CostPr[]>();
  const seenPrs = new Set<string>();
  for (const entry of prs) {
    if (!entry.runId || seenPrs.has(entry.id)) continue;
    seenPrs.add(entry.id);
    const siblings = prsByRun.get(entry.runId);
    if (siblings) siblings.push(entry);
    else prsByRun.set(entry.runId, [entry]);
  }

  const shares = new Map<string, number>();
  for (const { root, descendants } of rootSubtrees(runs)) {
    const subtreePrs = [root, ...descendants]
      .flatMap((entry) => prsByRun.get(entry.id) ?? [])
      .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
    if (subtreePrs.length === 0) continue;

    const { cents } = estimateRunCost(root, descendants, settings);
    const base = Math.floor(cents / subtreePrs.length);
    let remainder = cents - base * subtreePrs.length;
    for (const entry of subtreePrs) {
      const extra = remainder > 0 ? 1 : 0;
      remainder -= extra;
      shares.set(entry.id, base + extra);
    }
  }
  return shares;
}

function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const middle = Math.floor(values.length / 2);
  if (values.length % 2 === 1) return values[middle] ?? 0;
  const lower = values[middle - 1] ?? 0;
  const upper = values[middle] ?? 0;
  return (lower + upper) / 2;
}

/**
 * Median cost of the supplied PRs. The median of an even-sized set averages the
 * two middle values, so it can be a half cent.
 */
export function costPerPr(
  runs: readonly CostRun[],
  prs: readonly CostPr[],
  settings: CostSettings,
): number | null {
  const values = [...attributeCostToPrs(runs, prs, settings).values()].sort(
    (left, right) => left - right,
  );
  return median(values);
}
