import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireFactoryAccess, resolveFactoryAccess } from '../../core/access';
import { computeMetrics } from '../../core/metrics';
import { computeDailyMetrics, readDailyMetrics } from '../../core/metrics-cache';
import type { Db } from '../../db/client';
import { factories } from '../../db/schema';
import { AppError } from '../../shared/errors';

const MetricsQuery = z.object({
  from: z.string().optional(),
  to: z.string().optional(),
});

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_RANGE_DAYS = 30;
const MAX_RANGE_DAYS = 3660;

/**
 * `GET /api/app/factories/:uid/metrics?from=&to=`.
 *
 * Headline numbers always come from `computeMetrics`, which reads the base
 * tables. `metrics_daily` is only the chart series; when it has no rows for the
 * range, the series is computed in place without writing.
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
        if (daysBetween(from, to) > MAX_RANGE_DAYS) {
          throw new AppError(
            'invalid_request',
            `Metrics range cannot exceed ${MAX_RANGE_DAYS} days`,
            400,
          );
        }

        const metrics = computeMetrics(deps.db, { factoryId: factory.id, from, to });
        const cached = readDailyMetrics(deps.db, factory.id, from, to);
        const daily =
          cached.length > 0
            ? cached
            : computeDailyMetrics(deps.db, factory.id, from, to);

        return {
          factoryUid: factory.uid,
          range: { from, to },
          metrics,
          daily,
          seriesSource: cached.length > 0 ? 'cache' : 'computed',
        };
      },
    );
  };
}

function utcToday(): string {
  return new Date().toISOString().slice(0, 10);
}

function addDays(date: string, delta: number): string {
  const [year, month, day] = date.split('-').map(Number);
  const base = Date.UTC(year ?? 1970, (month ?? 1) - 1, day ?? 1);
  return new Date(base + delta * DAY_MS).toISOString().slice(0, 10);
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
