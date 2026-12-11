import { eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  abortRun,
  buildWorkerDeps,
  dispatchNextRun,
} from '../../../core/orchestrator/worker';
import { allowsSyntheticActors, assertHumanActor } from '../../../core/rbac';
import {
  activeRunsForWorkItem,
  finishRun,
  getRun,
  getRunByUid,
  listRunsForWorkItem,
  requestRunCancel,
} from '../../../core/runs';
import {
  createWorkItem,
  getWorkItem,
  isTerminalStage,
  listWorkItemsPage,
  transitionWorkItem,
  updateWorkItem,
} from '../../../core/work-items';
import type { Db } from '../../../db/client';
import { conversations, workItems } from '../../../db/schema';
import type { RuntimeConfig } from '../../../shared/config';
import { AppError } from '../../../shared/errors';
import { PRIORITIES, type Priority, type Role } from '../../../shared/types';
import type { EventBus } from '../../events';
import { listResponse, parseListQuery } from './envelope';

const CreateTaskBody = z.object({
  title: z.string().trim().min(1).max(200),
  prompt: z.string().trim().min(1).max(20_000),
  priority: z.enum(PRIORITIES).optional(),
  labels: z.array(z.string().min(1).max(50)).max(20).optional(),
});

const PatchTaskBody = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    priority: z.enum(PRIORITIES).optional(),
    labels: z.array(z.string().min(1).max(50)).max(20).optional(),
  })
  .refine((body) => Object.keys(body).length > 0, {
    message: 'At least one field is required',
  });

const RunLookupQuery = z.object({ runId: z.string().min(1) });
const ConversationLookupQuery = z.object({ conversationId: z.string().min(1) });

function notFound(): AppError {
  return new AppError('resource_not_found', 'Task not found', 404);
}

export function createV1TaskRoutes(deps: { db: Db; events: EventBus; config: RuntimeConfig }) {
  const { db, events, config } = deps;
  // The same dispatcher the worker and `/api/app` use, so an API caller cannot
  // start a run the worker would have refused.
  const workerDeps = buildWorkerDeps({ db, events, config });

  return async function v1TaskRoutes(app: FastifyInstance): Promise<void> {
    const requireUser = (request: FastifyRequest) => {
      const user = request.auth;
      if (!user) throw new AppError('authentication_required', 'Authentication required', 401);
      return user;
    };

    const actorOf = (user: ReturnType<typeof requireUser>) => ({
      isAgent: user.isAgent,
      actorType: user.actorType,
      isSynthetic: user.isSynthetic,
      allowSynthetic: allowsSyntheticActors(config),
      roles: user.roles,
    });

    /**
     * Authorizes the factory, then resolves the task inside it. A task that
     * lives in another factory is reported as missing, never as forbidden: a
     * 403 would confirm the uid exists.
     */
    const loadTask = async (
      request: FastifyRequest,
      factoryUid: string,
      taskUid: string,
      minimum: Role,
    ) => {
      const { factory } = await app.authorizeFactory(request, factoryUid, minimum);
      const found = getWorkItem(db, taskUid);
      if (!found || found.workItem.factoryId !== factory.id) throw notFound();
      return { user: requireUser(request), factory, workItem: found.workItem };
    };

    app.get<{ Params: { uid: string } }>(
      '/api/v1/factory/:uid/tasks',
      { preHandler: app.authenticate },
      async (request) => {
        const { factory } = await app.authorizeFactory(request, request.params.uid, 'VIEWER');
        const { limit, cursor } = parseListQuery(request.query);
        // One extra row tells `listResponse` whether another page follows; the
        // cursor predicate runs in SQL against `work_items_factory_created_idx`,
        // so a deep page costs the same as page 1.
        const rows = listWorkItemsPage(db, { factoryId: factory.id, limit: limit + 1, cursor });
        return listResponse(rows, limit);
      },
    );

    app.post<{ Params: { uid: string } }>(
      '/api/v1/factory/:uid/tasks',
      { preHandler: app.authenticate },
      async (request, reply) => {
        const { factory } = await app.authorizeFactory(
          request,
          request.params.uid,
          'FACTORY_USER',
        );
        const user = requireUser(request);
        const body = CreateTaskBody.parse(request.body);
        const task = createWorkItem(db, {
          factoryId: factory.id,
          requesterUserId: user.id,
          title: body.title,
          prompt: body.prompt,
          priority: body.priority,
          labels: body.labels,
          sourceType: 'API',
        });
        events.publish({
          type: 'work_item.created',
          factoryId: factory.id,
          factoryUid: factory.uid,
          workItemUid: task.uid,
          data: { title: task.title, stage: task.stage, status: task.status },
        });
        // A new item is TRIAGE, so the triage run starts here just as it does
        // from `/api/app`; otherwise the task would never leave TRIAGE. The
        // dispatcher can refuse (no eligible agent, or the spec-approval gate):
        // the task is already committed, so it is still 201 with `run: null`.
        // `POST /:taskUid/dispatch` retries that dispatch once a run is due.
        const run = dispatchNextRun(workerDeps, {
          factoryId: factory.id,
          workItemId: task.id,
          title: task.title,
          prompt: task.prompt,
          requesterUserId: user.id,
        });
        reply.code(201);
        return { task, run };
      },
    );

    app.get<{ Params: { uid: string; taskUid: string } }>(
      '/api/v1/factory/:uid/tasks/:taskUid',
      { preHandler: app.authenticate },
      async (request) => {
        const { workItem } = await loadTask(
          request,
          request.params.uid,
          request.params.taskUid,
          'VIEWER',
        );
        return { task: workItem, runs: listRunsForWorkItem(db, workItem.id) };
      },
    );

    app.patch<{ Params: { uid: string; taskUid: string } }>(
      '/api/v1/factory/:uid/tasks/:taskUid',
      { preHandler: app.authenticate },
      async (request) => {
        const { user, factory, workItem } = await loadTask(
          request,
          request.params.uid,
          request.params.taskUid,
          'EDITOR',
        );
        const body = PatchTaskBody.parse(request.body);
        const updated = updateWorkItem(db, workItem.uid, user.id, {
          title: body.title,
          priority: body.priority as Priority | undefined,
          labels: body.labels,
        });
        events.publish({
          type: 'work_item.updated',
          factoryId: factory.id,
          factoryUid: factory.uid,
          workItemUid: workItem.uid,
          data: { fields: Object.keys(body) },
        });
        return { task: updated ?? workItem };
      },
    );

    app.delete<{ Params: { uid: string; taskUid: string } }>(
      '/api/v1/factory/:uid/tasks/:taskUid',
      { preHandler: app.authenticate },
      async (request) => {
        const { workItem } = await loadTask(
          request,
          request.params.uid,
          request.params.taskUid,
          'FACTORY_USER',
        );
        // There is no hard delete: an unfinished task must be cancelled
        // explicitly so its runs are flagged too. A terminal task has nothing
        // left to cancel, so DELETE is an idempotent 200 no-op.
        if (!isTerminalStage(workItem.stage)) {
          throw new AppError(
            'conflict',
            'Only a terminal task can be deleted; cancel an active task first',
            409,
          );
        }
        return { task: workItem };
      },
    );

    app.post<{ Params: { uid: string; taskUid: string } }>(
      '/api/v1/factory/:uid/tasks/:taskUid/cancel',
      { preHandler: app.authenticate },
      async (request) => {
        const { user, workItem } = await loadTask(
          request,
          request.params.uid,
          request.params.taskUid,
          'FACTORY_USER',
        );
        if (isTerminalStage(workItem.stage)) {
          throw new AppError('conflict', 'The task is already finished', 409);
        }
        // Cancelling is a human decision, not an agent action: an agent key
        // inherits its owner's roles, so the role check alone is not enough.
        assertHumanActor(actorOf(user), 'cancel a task');
        const task = transitionWorkItem(db, events, {
          workItemId: workItem.id,
          actorUserId: user.id,
          toStage: 'CANCELLED',
          toStatus: 'CANCELLED',
          toCheckpoint: 'NONE',
          reason: 'cancelled through the v1 API',
        });
        // The item and its active runs cancel together: a queued run would
        // still be claimed, and an in-flight one could still open a PR against
        // a cancelled item and then fail its advance as an illegal transition.
        for (const run of activeRunsForWorkItem(db, workItem.id)) {
          requestRunCancel(db, run.id, user.id);
          if (run.status === 'QUEUED') {
            finishRun(db, events, run.id, { status: 'CANCELLED', error: 'work item cancelled' });
          } else {
            // Abort the harness now rather than waiting for its next poll, and
            // record the reason so the run finishes CANCELLED, not INTERRUPTED.
            abortRun(run.id, 'cancelled');
          }
        }
        return { task };
      },
    );

    /**
     * Starts the next stage-advancing run for a task that already exists. A
     * refused create leaves the item at TRIAGE with `run: null`, and no other
     * v1 route can start a run for an existing item, so this is the retry path.
     * It uses the same dispatcher as create, which enforces the one-active-run
     * rule and the spec-approval gate.
     */
    app.post<{ Params: { uid: string; taskUid: string } }>(
      '/api/v1/factory/:uid/tasks/:taskUid/dispatch',
      { preHandler: app.authenticate },
      async (request, reply) => {
        const { user, factory, workItem } = await loadTask(
          request,
          request.params.uid,
          request.params.taskUid,
          'FACTORY_USER',
        );
        if (isTerminalStage(workItem.stage)) {
          throw new AppError('conflict', 'The task is already finished', 409);
        }
        const run = dispatchNextRun(workerDeps, {
          factoryId: factory.id,
          workItemId: workItem.id,
          title: workItem.title,
          prompt: workItem.prompt,
          requesterUserId: user.id,
        });
        if (!run) {
          throw new AppError(
            'feature_not_available',
            'No run could be started for this task',
            409,
            { task_uid: workItem.uid },
          );
        }
        reply.code(201);
        return { task: workItem, run };
      },
    );

    app.get<{ Params: { uid: string } }>(
      '/api/v1/factory/:uid/task-by-run',
      { preHandler: app.authenticate },
      async (request) => {
        const { factory } = await app.authorizeFactory(request, request.params.uid, 'VIEWER');
        const { runId } = RunLookupQuery.parse(request.query);
        // `runId` accepts the run's Warp-compatible uid and its internal id, so
        // either identifier a caller already holds resolves the task.
        const run = getRunByUid(db, runId) ?? getRun(db, runId);
        if (!run) throw notFound();
        const row = db.select().from(workItems).where(eq(workItems.id, run.workItemId)).get();
        if (!row || row.factoryId !== factory.id) throw notFound();
        const found = getWorkItem(db, row.uid);
        if (!found) throw notFound();
        return { task: found.workItem };
      },
    );

    app.get<{ Params: { uid: string } }>(
      '/api/v1/factory/:uid/task-by-conversation',
      { preHandler: app.authenticate },
      async (request) => {
        const { factory } = await app.authorizeFactory(request, request.params.uid, 'VIEWER');
        const { conversationId } = ConversationLookupQuery.parse(request.query);
        const conversation = db
          .select()
          .from(conversations)
          .where(eq(conversations.id, conversationId))
          .get();
        if (!conversation) throw notFound();
        const row = db
          .select()
          .from(workItems)
          .where(eq(workItems.id, conversation.workItemId))
          .get();
        if (!row || row.factoryId !== factory.id) throw notFound();
        const found = getWorkItem(db, row.uid);
        if (!found) throw notFound();
        return { task: found.workItem };
      },
    );
  };
}
