import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireFactoryAccess, resolveFactoryAccess } from '../../core/access';
import { computeMetrics } from '../../core/metrics';
import {
  addDays,
  computeDailyMetrics,
  DAY_MS,
  emptyBreakdown,
  readDailyMetrics,
  type DailyMetrics,
  type DailyMetricsValues,
} from '../../core/metrics-cache';
import type { Db } from '../../db/client';
import { factories, pullRequests, runs } from '../../db/schema';
import { AppError } from '../../shared/errors';

const MetricsQuery = z.object({
  from: z.string().optional(),
  to: z.string().optional(),
});

const DEFAULT_RANGE_DAYS = 30;
const MAX_RANGE_DAYS = 3660;

/**
 * `GET /api/app/factories/:uid/metrics?from=&to=`.
 *
 * Headline numbers always come from `computeMetrics`, which reads the base
 * tables; no cached row can move one.
 *
 * The route is read-only and the series is complete by construction: exactly
 * one entry per requested day. Freshness is checked per day. A cached row is
 * used only when the factory has activity timestamps, the day is present, and
 * its `updatedAt` is at least that day's freshness floor: the latest activity
 * timestamp at or before the end of the day, over `runs.queued_at`,
 * `runs.started_at`, `runs.finished_at`, `pull_requests.created_at`,
 * `pull_requests.first_review_at`, and `pull_requests.merged_at`. Activity on a
 * later day therefore does not invalidate an older cached day, while a run
 * finishing later, a merge, or a first review invalidates the affected day
 * until it is rebuilt. Missing or stale days are computed in one pass with no
 * cache or audit writes, so a partially populated cache can never shorten the
 * series.
 *
 * Cost attribution spans a run's whole subtree, so a day's cost can still
 * change when a later run in that same subtree finishes. The per-day floor does
 * not see that cross-day dependency; the next rebuild/upsert corrects it.
 *
 * `pull_requests` has no `updated_at` column, and `human_push_count` carries no
 * timestamp, so an update that changes only those fields cannot invalidate a
 * cached day by time alone. The next rebuild/upsert recomputes the row from the
 * base tables and picks the change up.
 */
export function createMetricsRoutes(deps: { db: Db }) {
  return async function metricsRoutes(app: FastifyInstance): Promise<void> {
    app.get<{ Params: { uid: string } }>(
      '/api/app/factories/:uid/metrics',
      { preHandler: app.authenticate },
      async (request) => {
        const user = request.auth;
        if (!user) {
          throw new AppError('authentication_required', 'Authentication required', 401);
        }

        const factory = deps.db
          .select()
          .from(factories)
          .where(eq(factories.uid, request.params.uid))
          .get();
        if (!factory) throw new AppError('resource_not_found', 'Factory not found', 404);

        // Unlike a run lookup, a factory the caller can see exists but is
        // forbidden, so a non-member gets 403 while an unknown uid gets 404.
        const access = resolveFactoryAccess(deps.db, user.id, request.params.uid);
        if (!access) {
          throw new AppError('not_authorized', 'You do not have access to this factory', 403);
        }
        requireFactoryAccess(access, 'VIEWER');

        const query = MetricsQuery.parse(request.query);
        // An absent or empty `from`/`to` means the default trailing window.
        const toValue = query.to?.trim();
        const to = toValue ? parseDateOnly(toValue, 'to') : utcToday();
        const fromValue = query.from?.trim();
        const from = fromValue
          ? parseDateOnly(fromValue, 'from')
          : addDays(to, -(DEFAULT_RANGE_DAYS - 1));
        if (from > to) {
          throw new AppError('invalid_request', '`from` must not be after `to`', 400);
        }
        if (daysBetween(from, to) + 1 > MAX_RANGE_DAYS) {
          throw new AppError(
            'invalid_request',
            `Metrics range cannot exceed ${MAX_RANGE_DAYS} days`,
            400,
          );
        }

        const metrics = computeMetrics(deps.db, { factoryId: factory.id, from, to });
        const cachedByDate = new Map(
          readDailyMetrics(deps.db, factory.id, from, to).map((row) => [row.date, row]),
        );
        const activity = collectActivityTimestamps(deps.db, factory.id);
        const hasActivity = activity.length > 0;
        const decisions: { date: string; cached?: DailyMetrics }[] = [];
        let needsCompute = false;
        let through = 0;
        for (let date = from; date <= to; date = addDays(date, 1)) {
          const endOfDay = `${date}T23:59:59.999Z`;
          while (through < activity.length && (activity[through] ?? '') <= endOfDay) {
            through += 1;
          }
          const floor = through > 0 ? activity[through - 1] ?? null : null;
          const cached = cachedByDate.get(date);
          const usable =
            hasActivity && cached !== undefined && (floor === null || cached.updatedAt >= floor);
          decisions.push({ date, cached: usable ? cached : undefined });
          if (!usable) needsCompute = true;
        }

        // One scan covers every missing or stale day in the request.
        const computedByDate = needsCompute
          ? new Map(
              computeDailyMetrics(deps.db, factory.id, from, to).map((row) => [row.date, row]),
            )
          : new Map<string, DailyMetricsValues>();

        const daily: SeriesDay[] = [];
        let fromCache = 0;
        for (const decision of decisions) {
          if (decision.cached) {
            daily.push({ ...decision.cached, source: 'cache' });
            fromCache += 1;
            continue;
          }
          const computed = computedByDate.get(decision.date) ?? zeroDay(decision.date);
          daily.push({ ...computed, updatedAt: null, source: 'computed' });
        }
        const seriesSource =
          fromCache === 0 ? 'computed' : fromCache === daily.length ? 'cache' : 'mixed';

        return {
          factoryUid: factory.uid,
          range: { from, to },
          metrics,
          daily,
          seriesSource,
        };
      },
    );
  };
}

interface SeriesDay extends DailyMetricsValues {
  /** `null` for a day computed on demand; a cached day carries its upsert time. */
  updatedAt: string | null;
  source: 'cache' | 'computed';
}

/** Every timestamp that can move a daily metric, sorted ascending. */
function collectActivityTimestamps(db: Db, factoryId: string): string[] {
  const timestamps: string[] = [];
  const runRows = db
    .select({
      queuedAt: runs.queuedAt,
      startedAt: runs.startedAt,
      finishedAt: runs.finishedAt,
    })
    .from(runs)
    .where(eq(runs.factoryId, factoryId))
    .all();
  for (const row of runRows) {
    timestamps.push(row.queuedAt);
    if (row.startedAt) timestamps.push(row.startedAt);
    if (row.finishedAt) timestamps.push(row.finishedAt);
  }
  const prRows = db
    .select({
      createdAt: pullRequests.createdAt,
      firstReviewAt: pullRequests.firstReviewAt,
      mergedAt: pullRequests.mergedAt,
    })
    .from(pullRequests)
    .where(eq(pullRequests.factoryId, factoryId))
    .all();
  for (const row of prRows) {
    timestamps.push(row.createdAt);
    if (row.firstReviewAt) timestamps.push(row.firstReviewAt);
    if (row.mergedAt) timestamps.push(row.mergedAt);
  }
  return timestamps.sort((a, b) => a.localeCompare(b));
}

function zeroDay(date: string): DailyMetricsValues {
  return {
    date,
    runs: 0,
    runBreakdown: emptyBreakdown(),
    prsOpened: 0,
    prsMerged: 0,
    autonomyMerged: 0,
    autonomyTotal: 0,
    medianCycleMinutes: null,
    medianCostCents: null,
  };
}

function utcToday(): string {
  return new Date().toISOString().slice(0, 10);
}

function daysBetween(from: string, to: string): number {
  const start = Date.parse(`${from}T00:00:00.000Z`);
  const end = Date.parse(`${to}T00:00:00.000Z`);
  return Math.floor((end - start) / DAY_MS);
}

/** Accepts `YYYY-MM-DD` or an ISO timestamp and returns its UTC date. */
function parseDateOnly(value: string, field: string): string {
  const date = value.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new AppError('invalid_request', `\`${field}\` must be an ISO date`, 400);
  }
  const parsed = new Date(`${date}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
    throw new AppError('invalid_request', `\`${field}\` must be an ISO date`, 400);
  }
  return date;
}
