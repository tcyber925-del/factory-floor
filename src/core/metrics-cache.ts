import { and, eq, gte, lte } from 'drizzle-orm';
import type { Db } from '../db/client';
import { metricsDaily } from '../db/schema';
import { writeAudit } from './audit';
import { newId } from './ids';
import { parseJson } from './json';
import { computeMetrics, type MetricsRunBreakdown } from './metrics';

export type MetricsCacheTrigger = 'rebuild' | 'run_finished';

export interface DailyMetrics {
  date: string;
  runs: number;
  runBreakdown: MetricsRunBreakdown;
  prsOpened: number;
  prsMerged: number;
  autonomyMerged: number;
  autonomyTotal: number;
  medianCycleMinutes: number | null;
  medianCostCents: number | null;
  updatedAt: string;
}

export type DailyMetricsValues = Omit<DailyMetrics, 'updatedAt'>;

export interface UpsertDailyMetricsOptions {
  trigger?: MetricsCacheTrigger;
  actorUserId?: string | null;
}

export interface RebuildDailyMetricsOptions {
  /** End of the rebuilt window; defaults to now. */
  now?: Date;
  actorUserId?: string | null;
}

export const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * `metrics_daily` is a derived projection: every value comes from audited
 * `runs`, `pull_requests`, and `scorer_results` rows, so it is exempt from
 * per-value audit rows. The rebuild is recorded once with the projection, the
 * range, and the trigger, as `docs/agents/domain-invariants.md` requires.
 */
function auditRebuild(
  db: Pick<Db, 'insert'>,
  factoryId: string,
  range: { from: string; to: string },
  trigger: MetricsCacheTrigger,
  detail: Record<string, unknown>,
  actorUserId: string | null,
): void {
  writeAudit(db, {
    actorUserId,
    action: 'metrics.cache_updated',
    subjectType: 'metrics_daily',
    subjectId: factoryId,
    detail: { projection: 'metrics_daily', range, trigger, ...detail },
  });
}

function computeDailyRow(db: Db, factoryId: string, date: string): DailyMetricsValues {
  const metrics = computeMetrics(db, { factoryId, from: date, to: date });
  return {
    date,
    runs: metrics.totalRuns,
    runBreakdown: metrics.runBreakdown,
    prsOpened: metrics.prsOpened,
    prsMerged: metrics.prsMerged,
    autonomyMerged: metrics.autonomy.autonomous,
    autonomyTotal: metrics.autonomy.merged,
    // The cache columns are integer; charts do not need sub-minute precision.
    medianCycleMinutes:
      metrics.cycleTime.kickoffToMerge === null
        ? null
        : Math.round(metrics.cycleTime.kickoffToMerge),
    medianCostCents:
      metrics.costPerPr === null ? null : Math.round(metrics.costPerPr),
  };
}

function hasActivity(row: DailyMetricsValues): boolean {
  return row.runs > 0 || row.prsOpened > 0 || row.prsMerged > 0;
}

function persistDailyRow(
  db: Pick<Db, 'insert'>,
  factoryId: string,
  row: DailyMetricsValues,
  timestamp: string,
): void {
  const runBreakdown = JSON.stringify(row.runBreakdown);
  db.insert(metricsDaily)
    .values({
      id: newId.metricsDaily(),
      factoryId,
      date: row.date,
      runs: row.runs,
      runBreakdown,
      prsOpened: row.prsOpened,
      prsMerged: row.prsMerged,
      autonomyMerged: row.autonomyMerged,
      autonomyTotal: row.autonomyTotal,
      medianCycleMinutes: row.medianCycleMinutes,
      medianCostCents: row.medianCostCents,
      updatedAt: timestamp,
    })
    .onConflictDoUpdate({
      target: [metricsDaily.factoryId, metricsDaily.date],
      set: {
        runs: row.runs,
        runBreakdown,
        prsOpened: row.prsOpened,
        prsMerged: row.prsMerged,
        autonomyMerged: row.autonomyMerged,
        autonomyTotal: row.autonomyTotal,
        medianCycleMinutes: row.medianCycleMinutes,
        medianCostCents: row.medianCostCents,
        updatedAt: timestamp,
      },
    })
    .run();
}

/** Rebuild (or update) one UTC day's cache row. Always records one audit row. */
export function upsertDailyMetrics(
  db: Db,
  factoryId: string,
  date: string,
  options: UpsertDailyMetricsOptions = {},
): void {
  const trigger = options.trigger ?? 'rebuild';
  const actorUserId = options.actorUserId ?? null;
  const timestamp = new Date().toISOString();
  const row = computeDailyRow(db, factoryId, normalizeDate(date));
  db.transaction((tx) => {
    persistDailyRow(tx, factoryId, row, timestamp);
    auditRebuild(tx, factoryId, { from: row.date, to: row.date }, trigger, { rows: 1 }, actorUserId);
  });
}

/**
 * Rebuilds the last `days` UTC days ending on `options.now`. Only days with
 * activity get a row; rebuilding is idempotent through the unique index on
 * `(factory_id, date)`. Returns the number of rows written.
 */
export function rebuildDailyMetrics(
  db: Db,
  factoryId: string,
  days: number,
  options: RebuildDailyMetricsOptions = {},
): number {
  if (!Number.isInteger(days) || days <= 0) {
    throw new Error('days must be a positive integer');
  }
  const count = days;
  const end = utcDate(options.now ?? new Date());
  const start = addDays(end, -(count - 1));

  const rows: DailyMetricsValues[] = [];
  for (let offset = 0; offset < count; offset += 1) {
    const row = computeDailyRow(db, factoryId, addDays(start, offset));
    if (hasActivity(row)) rows.push(row);
  }

  const timestamp = new Date().toISOString();
  db.transaction((tx) => {
    for (const row of rows) persistDailyRow(tx, factoryId, row, timestamp);
    auditRebuild(
      tx,
      factoryId,
      { from: start, to: end },
      'rebuild',
      { days: count, rows: rows.length },
      options.actorUserId ?? null,
    );
  });
  return rows.length;
}

/** Reads cached daily rows inside a date-only range, oldest first. */
export function readDailyMetrics(
  db: Db,
  factoryId: string,
  from: string,
  to: string,
): DailyMetrics[] {
  return db
    .select()
    .from(metricsDaily)
    .where(
      and(
        eq(metricsDaily.factoryId, factoryId),
        gte(metricsDaily.date, normalizeDate(from)),
        lte(metricsDaily.date, normalizeDate(to)),
      ),
    )
    .all()
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((row) => ({
      date: row.date,
      runs: row.runs,
      runBreakdown: parseJson<MetricsRunBreakdown>(row.runBreakdown, emptyBreakdown()),
      prsOpened: row.prsOpened,
      prsMerged: row.prsMerged,
      autonomyMerged: row.autonomyMerged,
      autonomyTotal: row.autonomyTotal,
      medianCycleMinutes: row.medianCycleMinutes,
      medianCostCents: row.medianCostCents,
      updatedAt: row.updatedAt,
    }));
}

/**
 * Chart fallback for a cache miss: recompute each day in the range without
 * writing. The route never uses this for a headline number.
 */
export function computeDailyMetrics(
  db: Db,
  factoryId: string,
  from: string,
  to: string,
): DailyMetricsValues[] {
  const lower = normalizeDate(from);
  const upper = normalizeDate(to);
  if (lower > upper) return [];
  const rows: DailyMetricsValues[] = [];
  for (let date = lower; date <= upper; date = addDays(date, 1)) {
    const row = computeDailyRow(db, factoryId, date);
    if (hasActivity(row)) rows.push(row);
  }
  return rows;
}

export function emptyBreakdown(): MetricsRunBreakdown {
  return { byAgentType: {}, byStatus: {}, bySource: {}, byModel: {}, byHarness: {} };
}

/** `YYYY-MM-DD` from a full ISO timestamp or a date already in that form. */
export function normalizeDate(value: string): string {
  return value.slice(0, 10);
}

function utcDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function addDays(date: string, delta: number): string {
  const [year, month, day] = date.split('-').map(Number);
  const base = Date.UTC(year ?? 1970, (month ?? 1) - 1, day ?? 1);
  return new Date(base + delta * DAY_MS).toISOString().slice(0, 10);
}
