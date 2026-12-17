import { and, desc, eq, gte, inArray, lt, lte, or } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { listFactoryAccess } from '../../../core/access';
import {
  BUILTIN_MODELS,
  FILTERABLE_HARNESSES,
  harnessFilterValues,
} from '../../../core/defaults';
import { isBenchmarkWorkItem } from '../../../core/orchestrator/lifecycle';
import { abortRun, buildWorkerDeps, dispatchNextRun } from '../../../core/orchestrator/worker';
import { listRunEvents } from '../../../core/run-events';
import {
  enqueueRun,
  finishRun,
  getRunByUid,
  isTerminalRunStatus,
  requestRunCancel,
  retryRun,
  toRunListItem,
} from '../../../core/runs';
import { createWorkItem } from '../../../core/work-items';
import type { Db } from '../../../db/client';
import { environments, factories, runs, workItems } from '../../../db/schema';
import type { RuntimeConfig } from '../../../shared/config';
import { AppError } from '../../../shared/errors';
import {
  RUN_SOURCES,
  RUN_STATUSES,
  type AuthUser,
  type EnvironmentDto,
  type Role,
  type RunDto,
} from '../../../shared/types';
import type { EventBus } from '../../events';
import { toEnvironmentDto } from '../../projections';
import { afterCursor, compareDesc, listResponse, parseListQuery } from './envelope';
import { deriveTitle } from './shared';

const CreateRunBody = z.object({
  factory_uid: z.string().trim().min(1),
  prompt: z.string().trim().min(1).max(20_000),
  title: z.string().trim().min(1).max(200).optional(),
  // Accepted so an existing client can send it, but never used: a brand-new
  // work item has no approved spec, so the dispatcher must choose the agent and
  // the run must start at TRIAGE.
  agent_uid: z.string().trim().min(1).optional(),
});

const FollowupBody = z.object({ prompt: z.string().trim().min(1).max(20_000) });

const HarnessFilter = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .refine((value) => FILTERABLE_HARNESSES.includes(value), { message: 'Unknown harness' })
  // Runs store whatever harness the agent declared, which may be an alias, so
  // the filter matches every spelling of the requested harness.
  .transform((value) => harnessFilterValues(value));

const RunListFilter = z.object({
  state: z.enum(RUN_STATUSES).optional(),
  source: z.enum(RUN_SOURCES).optional(),
  harness: HarnessFilter.optional(),
  from: z.string().trim().min(1).optional(),
  to: z.string().trim().min(1).optional(),
});

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

function parseInstant(raw: string, field: string): string {
  const parsed = Date.parse(raw);
  if (Number.isNaN(parsed)) {
    throw new AppError('invalid_request', `Invalid ${field} timestamp`, 400);
  }
  return new Date(parsed).toISOString();
}

/** `to` is inclusive: a bare date covers that whole day. */
function parseUpperBound(raw: string): string {
  return parseInstant(DATE_ONLY.test(raw) ? `${raw}T23:59:59.999Z` : raw, 'to');
}

/**
 * Environments have no `created_at` column, so the shared `(createdAt, id)`
 * cursor cannot carry a real position. The envelope cursor stores this fixed
 * timestamp and `id` is the ordering key: the SQL `ORDER BY` and the keyset
 * predicate both use it, so a page never reads more than `limit + 1` rows.
 * Replace this constant if `environments` gains a `created_at` column.
 */
const ENVIRONMENT_CURSOR_TIMESTAMP = '1970-01-01T00:00:00.000Z';

/**
 * A cross-factory list must not carry `envVars`: it is a free-form map set
 * through factory config and can hold credentials, while the list spans every
 * environment of every visible factory.
 */
function toEnvironmentSummary(
  row: typeof environments.$inferSelect,
): Omit<EnvironmentDto, 'envVars'> {
  const { envVars, ...summary } = toEnvironmentDto(row);
  void envVars;
  return summary;
}

function requireUser(request: FastifyRequest): AuthUser {
  const user = request.auth;
  if (!user) throw new AppError('authentication_required', 'Authentication required', 401);
  return user;
}

export function createV1AgentRoutes(deps: {
  db: Db;
  events: EventBus;
  config: RuntimeConfig;
}) {
  const { db, events, config } = deps;
  // The same dispatcher the SPA and the factory v1 route use, so an API caller
  // cannot bypass the spec-approval gate or the concurrency guard.
  const workerDeps = buildWorkerDeps({ db, events, config });

  return async function v1AgentRoutes(app: FastifyInstance): Promise<void> {
    const factoryRowOf = (run: RunDto) =>
      db.select().from(factories).where(eq(factories.id, run.factoryId)).get();

    const workItemUidOf = (run: RunDto): string | null =>
      db.select().from(workItems).where(eq(workItems.id, run.workItemId)).get()?.uid ?? null;

    // A run is visible only when the caller can see its factory. Going through
    // `authorizeFactory` keeps the 404/403 mapping in one place; a run in a
    // factory the caller cannot see is reported as missing.
    const loadVisibleRun = async (
      request: FastifyRequest,
      runUid: string,
      minimum: Role,
    ): Promise<{ user: AuthUser; run: RunDto; factoryUid: string }> => {
      const user = requireUser(request);
      const run = getRunByUid(db, runUid);
      if (!run) throw new AppError('resource_not_found', 'Run not found', 404);
      const factory = factoryRowOf(run);
      if (!factory) throw new AppError('resource_not_found', 'Run not found', 404);
      await app.authorizeFactory(request, factory.uid, minimum);
      return { user, run, factoryUid: factory.uid };
    };

    app.get('/api/v1/agent/runs', { preHandler: app.authenticate }, async (request) => {
      const user = requireUser(request);
      const filter = RunListFilter.parse(request.query);
      const { limit, cursor } = parseListQuery(request.query);

      const from = filter.from ? parseInstant(filter.from, 'from') : null;
      const to = filter.to ? parseUpperBound(filter.to) : null;
      if (from && to && from > to) {
        throw new AppError('invalid_request', 'from must not be after to', 400);
      }

      const factoryIds = listFactoryAccess(db, user.id).map((access) => access.factory.id);
      if (factoryIds.length === 0) return { data: [], next_cursor: null };

      const conditions = [inArray(runs.factoryId, factoryIds)];
      if (filter.state) conditions.push(eq(runs.status, filter.state));
      if (filter.source) conditions.push(eq(runs.source, filter.source));
      if (filter.harness) conditions.push(inArray(runs.harness, filter.harness));
      if (from) conditions.push(gte(runs.createdAt, from));
      if (to) conditions.push(lte(runs.createdAt, to));
      // The cursor names a position in the `(createdAt, id)` descending order,
      // so the keyset predicate and the ORDER BY must agree.
      const keyset = cursor
        ? or(
            lt(runs.createdAt, cursor.createdAt),
            and(eq(runs.createdAt, cursor.createdAt), lt(runs.id, cursor.id)),
          )
        : null;
      if (keyset) conditions.push(keyset);

      const rows = db
        .select({
          id: runs.id,
          uid: runs.uid,
          factoryId: runs.factoryId,
          workItemId: runs.workItemId,
          workItemUid: workItems.uid,
          workItemTitle: workItems.title,
          title: runs.title,
          stage: runs.stage,
          status: runs.status,
          source: runs.source,
          harness: runs.harness,
          inputTokens: runs.inputTokens,
          outputTokens: runs.outputTokens,
          costCents: runs.costCents,
          createdAt: runs.createdAt,
          updatedAt: runs.updatedAt,
          queuedAt: runs.queuedAt,
          startedAt: runs.startedAt,
          finishedAt: runs.finishedAt,
        })
        .from(runs)
        .innerJoin(workItems, eq(workItems.id, runs.workItemId))
        .where(and(...conditions))
        .orderBy(desc(runs.createdAt), desc(runs.id))
        .limit(limit + 1)
        .all();

      // The list omits `prompt`: at 20k per run a full page would be several
      // megabytes, and only the detail route needs it.
      return listResponse(rows.map(toRunListItem), limit);
    });

    app.get<{ Params: { runId: string } }>(
      '/api/v1/agent/runs/:runId',
      { preHandler: app.authenticate },
      async (request) => {
        const { run } = await loadVisibleRun(request, request.params.runId, 'VIEWER');
        return { run, work_item_uid: workItemUidOf(run) };
      },
    );

    app.get<{ Params: { runId: string } }>(
      '/api/v1/agent/runs/:runId/timeline',
      { preHandler: app.authenticate },
      async (request) => {
        const { run } = await loadVisibleRun(request, request.params.runId, 'VIEWER');
        const { limit, cursor } = parseListQuery(request.query);
        // The timeline uses the same envelope as every other v1 list, so it is
        // newest first and pages with the shared `(createdAt, id)` cursor.
        const rows = listRunEvents(db, run.id)
          .map((event) => ({ event, createdAt: event.createdAt, id: event.id }))
          .sort(compareDesc);
        const page = listResponse(afterCursor(rows, cursor).slice(0, limit + 1), limit);
        return { data: page.data.map((entry) => entry.event), next_cursor: page.next_cursor };
      },
    );

    app.post('/api/v1/agent/runs', { preHandler: app.authenticate }, async (request, reply) => {
      const user = requireUser(request);
      const body = CreateRunBody.parse(request.body);
      const { factory } = await app.authorizeFactory(request, body.factory_uid, 'FACTORY_USER');

      const title = body.title ?? deriveTitle(body.prompt);
      const item = createWorkItem(db, {
        factoryId: factory.id,
        requesterUserId: user.id,
        title,
        prompt: body.prompt,
        sourceType: 'API',
      });
      events.publish({
        type: 'work_item.created',
        factoryId: factory.id,
        factoryUid: factory.uid,
        workItemUid: item.uid,
        data: { title: item.title, stage: item.stage, status: item.status },
      });
      // The dispatcher can refuse a run (no eligible agent, or the
      // spec-approval gate). The work item is already committed, so the caller
      // gets its uid to find the task instead of a bare error.
      const run = dispatchNextRun(workerDeps, {
        factoryId: factory.id,
        workItemId: item.id,
        title,
        prompt: body.prompt,
        requesterUserId: user.id,
      });
      if (!run) {
        throw new AppError(
          'feature_not_available',
          'No run could be started for this work item',
          409,
          { work_item_uid: item.uid },
        );
      }

      reply.code(201);
      return { run, work_item_uid: item.uid };
    });

    app.post<{ Params: { runId: string } }>(
      '/api/v1/agent/runs/:runId/followups',
      { preHandler: app.authenticate },
      async (request, reply) => {
        const { user, run } = await loadVisibleRun(
          request,
          request.params.runId,
          'FACTORY_USER',
        );
        const body = FollowupBody.parse(request.body);
        // A follow-up continues a finished run; a live one already owns the
        // item's stage, so a second run would violate the concurrency guard.
        if (run.status === 'QUEUED' || run.status === 'INPROGRESS') {
          throw new AppError('conflict', `Run is still ${run.status}`, 409);
        }
        const item = db
          .select()
          .from(workItems)
          .where(eq(workItems.id, run.workItemId))
          .get();
        if (!item) throw new AppError('resource_not_found', 'Work item not found', 404);
        if (item.status === 'COMPLETE' || item.status === 'CANCELLED') {
          throw new AppError('conflict', `Work item is already ${item.status}`, 409);
        }
        if (item.stage !== run.stage) {
          throw new AppError(
            'conflict',
            `Work item has moved to ${item.stage}; a follow-up on ${run.stage} would not apply`,
            409,
          );
        }
        if (isBenchmarkWorkItem(item.sourceRef)) {
          throw new AppError('conflict', 'Benchmark trial runs cannot be followed up', 409);
        }
        const followup = enqueueRun(db, events, {
          factoryId: run.factoryId,
          workItemId: run.workItemId,
          agentId: run.agentId,
          stage: run.stage,
          title: `Follow-up on ${run.title}`,
          prompt: body.prompt,
          source: 'FOLLOWUP',
          parentRunId: run.id,
          createdByUserId: user.id,
        });
        reply.code(201);
        return { run: followup };
      },
    );

    app.post<{ Params: { runId: string } }>(
      '/api/v1/agent/runs/:runId/retry',
      { preHandler: app.authenticate },
      async (request, reply) => {
        const { user, run } = await loadVisibleRun(
          request,
          request.params.runId,
          'FACTORY_USER',
        );
        // The shared core path owns the retryability rules, so the app and v1
        // routes cannot drift apart.
        const retry = retryRun(db, events, { run, actorUserId: user.id });
        reply.code(201);
        return { run: retry };
      },
    );

    app.post<{ Params: { runId: string } }>(
      '/api/v1/agent/runs/:runId/cancel',
      { preHandler: app.authenticate },
      async (request) => {
        const { user, run, factoryUid } = await loadVisibleRun(
          request,
          request.params.runId,
          'FACTORY_USER',
        );
        if (isTerminalRunStatus(run.status)) {
          throw new AppError('conflict', `Run is already ${run.status}`, 409);
        }
        // Run cancel and interrupt are operational stops, not the work-item
        // cancel gate, so an agent key may use them just as it can on the app
        // routes. Only the work-item cancel route enforces a human actor.
        // The flag and its audit row commit together inside this call.
        const flagged = requestRunCancel(db, run.id, user.id) ?? run;
        if (run.status === 'QUEUED') {
          return {
            run: finishRun(db, events, run.id, {
              status: 'CANCELLED',
              error: 'cancelled by request',
              actorUserId: user.id,
            }),
          };
        }
        // A running harness polls the flag, but one that stops polling would
        // leave the run INPROGRESS forever. Abort it now; the `cancelled`
        // reason makes the worker's abort branch finish it CANCELLED.
        abortRun(run.id, 'cancelled');
        const updated = getRunByUid(db, run.uid) ?? flagged;
        events.publish({
          type: 'run.updated',
          factoryId: updated.factoryId,
          factoryUid,
          workItemUid: workItemUidOf(updated) ?? undefined,
          data: {
            runUid: updated.uid,
            status: updated.status,
            cancelRequested: updated.cancelRequested,
          },
        });
        return { run: updated };
      },
    );

    app.post<{ Params: { runId: string } }>(
      '/api/v1/agent/runs/:runId/interrupt',
      { preHandler: app.authenticate },
      async (request) => {
        const { user, run } = await loadVisibleRun(
          request,
          request.params.runId,
          'FACTORY_USER',
        );
        if (isTerminalRunStatus(run.status)) {
          throw new AppError('conflict', `Run is already ${run.status}`, 409);
        }
        // `interrupted` is load-bearing: any other reason would finish the run
        // CANCELLED and make the interrupt look like a cancel.
        abortRun(run.id, 'interrupted');
        return {
          run: finishRun(db, events, run.id, {
            status: 'INTERRUPTED',
            error: 'interrupted by request',
            actorUserId: user.id,
          }),
        };
      },
    );

    app.get('/api/v1/agent/models', { preHandler: app.authenticate }, async (request) => {
      requireUser(request);
      return { data: BUILTIN_MODELS };
    });

    app.get('/api/v1/agent/environments', { preHandler: app.authenticate }, async (request) => {
      const user = requireUser(request);
      const { limit, cursor } = parseListQuery(request.query);
      const factoryIds = listFactoryAccess(db, user.id).map((access) => access.factory.id);
      if (factoryIds.length === 0) return { data: [], next_cursor: null };

      const conditions = [inArray(environments.factoryId, factoryIds)];
      if (cursor) {
        // Every row carries the constant `createdAt`, so the cursor's timestamp
        // decides whether it sits before, at, or after all of them; only the
        // equal case narrows to the `id` keyset the ORDER BY uses. Pages are
        // newest first, so rows after the cursor are the ones still to return.
        const position = cursor.createdAt.localeCompare(ENVIRONMENT_CURSOR_TIMESTAMP);
        if (position < 0) return { data: [], next_cursor: null };
        if (position === 0) conditions.push(lt(environments.id, cursor.id));
      }

      const rows = db
        .select()
        .from(environments)
        .where(and(...conditions))
        .orderBy(desc(environments.id))
        .limit(limit + 1)
        .all();
      const page = listResponse(
        rows.map((row) => ({
          environment: toEnvironmentSummary(row),
          createdAt: ENVIRONMENT_CURSOR_TIMESTAMP,
          id: row.id,
        })),
        limit,
      );
      return { data: page.data.map((entry) => entry.environment), next_cursor: page.next_cursor };
    });
  };
}
