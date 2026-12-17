import { eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { requireFactoryAccess, resolveFactoryAccess } from '../../core/access';
import { listArtifactsForRun } from '../../core/artifacts';
import {
  enqueueRun,
  finishRun,
  getRunByUid,
  isTerminalRunStatus,
  requestRunCancel,
  retryRun,
} from '../../core/runs';
import { isBenchmarkWorkItem } from '../../core/orchestrator/lifecycle';
import { abortRun } from '../../core/orchestrator/worker';
import { listRunEvents } from '../../core/run-events';
import type { Db } from '../../db/client';
import { factories, workItems } from '../../db/schema';
import { AppError } from '../../shared/errors';
import type { AuthUser, RunDto } from '../../shared/types';
import type { EventBus } from '../events';

const EventsQuery = z.object({ after: z.coerce.number().int().min(0).optional() });
const FollowupBody = z.object({ prompt: z.string().min(1).max(20_000) });

export function createRunRoutes(deps: { db: Db; events: EventBus }) {
  const { db, events } = deps;

  return async function runRoutes(app: FastifyInstance): Promise<void> {
    const requireUser = (request: FastifyRequest): AuthUser => {
      const user = request.auth;
      if (!user) throw new AppError('authentication_required', 'Authentication required', 401);
      return user;
    };

    const factoryUidOf = (run: RunDto): string | null =>
      db.select().from(factories).where(eq(factories.id, run.factoryId)).get()?.uid ?? null;

    const workItemUidOf = (run: RunDto): string | null =>
      db.select().from(workItems).where(eq(workItems.id, run.workItemId)).get()?.uid ?? null;

    // A run is visible only when the caller can see its factory; otherwise it
    // looks missing, so a cross-factory id never reveals that the run exists.
    const loadVisible = (request: FastifyRequest, uid: string) => {
      const user = requireUser(request);
      const run = getRunByUid(db, uid);
      if (!run) throw new AppError('resource_not_found', 'Run not found', 404);
      const factoryUid = factoryUidOf(run);
      const access = factoryUid ? resolveFactoryAccess(db, user.id, factoryUid) : null;
      if (!access) throw new AppError('resource_not_found', 'Run not found', 404);
      return { user, run, access };
    };

    app.get<{ Params: { uid: string } }>(
      '/api/app/runs/:uid',
      { preHandler: app.authenticate },
      async (request) => {
        const { run } = loadVisible(request, request.params.uid);
        return {
          run,
          // The run's SSE subscription is factory-scoped, so the uid travels
          // with the run; the internal factory id is not a stream key.
          factoryUid: factoryUidOf(run),
          // The work item route keys on its uid, not the internal id, so the run
          // page needs the uid to build a link that resolves.
          workItemUid: workItemUidOf(run),
          events: listRunEvents(db, run.id),
          artifacts: listArtifactsForRun(db, run.id),
        };
      },
    );

    app.get<{ Params: { uid: string } }>(
      '/api/app/runs/:uid/events',
      { preHandler: app.authenticate },
      async (request) => {
        const { run } = loadVisible(request, request.params.uid);
        const query = EventsQuery.parse(request.query);
        return { events: listRunEvents(db, run.id, query.after ?? 0) };
      },
    );

    app.post<{ Params: { uid: string } }>(
      '/api/app/runs/:uid/cancel',
      { preHandler: app.authenticate },
      async (request) => {
        const { user, run, access } = loadVisible(request, request.params.uid);
        requireFactoryAccess(access, 'FACTORY_USER');
        // Cancelling a finished run would leave a stale flag on it forever.
        if (isTerminalRunStatus(run.status)) {
          throw new AppError('conflict', `Run is already ${run.status}`, 409);
        }
        // The flag and its audit row commit together inside this call.
        requestRunCancel(db, run.id, user.id);
        // A queued run is cancelled here; a running one is stopped by the
        // worker's poll loop, which finishes it CANCELLED.
        if (run.status === 'QUEUED') {
          finishRun(db, events, run.id, {
            status: 'CANCELLED',
            error: 'cancelled by request',
            actorUserId: user.id,
          });
        } else {
          const factoryUid = factoryUidOf(run);
          if (factoryUid) {
            events.publish({
              type: 'run.updated',
              factoryId: run.factoryId,
              factoryUid,
              workItemUid: workItemUidOf(run) ?? undefined,
              data: { runUid: run.uid, status: run.status, cancelRequested: true },
            });
          }
        }
        const updated = getRunByUid(db, run.uid)!;
        return { run: updated };
      },
    );

    app.post<{ Params: { uid: string } }>(
      '/api/app/runs/:uid/followups',
      { preHandler: app.authenticate },
      async (request, reply) => {
        const { user, run, access } = loadVisible(request, request.params.uid);
        requireFactoryAccess(access, 'FACTORY_USER');
        const body = FollowupBody.parse(request.body);
        // A follow-up re-runs the run's stage, so the item must still be there:
        // a follow-up on a stale-stage or finished item would advance it through
        // an illegal edge during finalization.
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
        // A trial item exists only to measure a configuration. A follow-up would
        // run outside the benchmark metadata and count in headline metrics.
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

    app.post<{ Params: { uid: string } }>(
      '/api/app/runs/:uid/retry',
      { preHandler: app.authenticate },
      async (request, reply) => {
        const { user, run, access } = loadVisible(request, request.params.uid);
        requireFactoryAccess(access, 'FACTORY_USER');
        // A retry re-dispatches the failed run itself: same title, same prompt,
        // same agent and harness, with the failed run as its parent.
        const retry = retryRun(db, events, { run, actorUserId: user.id });
        reply.code(201);
        return { run: retry };
      },
    );

    app.post<{ Params: { uid: string } }>(
      '/api/app/runs/:uid/interrupt',
      { preHandler: app.authenticate },
      async (request) => {
        const { user, run, access } = loadVisible(request, request.params.uid);
        requireFactoryAccess(access, 'FACTORY_USER');
        // Interrupting is a terminal transition, so it goes through `finishRun`
        // like every other one: that applies the work-item side effects, writes
        // the run event, and publishes `run.updated` for SSE clients.
        if (isTerminalRunStatus(run.status)) {
          throw new AppError('conflict', `Run is already ${run.status}`, 409);
        }
        // Stop the harness if it is executing; a queued run has nothing to abort.
        // The reason must be `interrupted`, or the worker's abort branch would
        // finish the run CANCELLED and the interrupt would look like a cancel.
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
  };
}
