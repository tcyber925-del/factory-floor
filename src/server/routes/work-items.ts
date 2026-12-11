import { eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { listFactoryAccess, requireFactoryAccess, resolveFactoryAccess } from '../../core/access';
import { createMessage, listMessages } from '../../core/conversations';
import { mergeBranch, type MergeResult } from '../../core/git';
import {
  answerQuestion,
  latestSpecReview,
  pendingQuestion,
  requireMerge,
  resolveSpecReview,
} from '../../core/orchestrator/gates';
import { abortRun, buildWorkerDeps, dispatchNextRun } from '../../core/orchestrator/worker';
import { parseJson } from '../../core/json';
import { selectSender } from '../../core/live/senders';
import { recordOutbound } from '../../core/outbox';
import { listPrsForWorkItem, refreshForgeChecks, updatePrStatus } from '../../core/pull-requests';
import {
  activeRunsForWorkItem,
  finishRun,
  hasActiveStageAdvancingRun,
  listRunsForWorkItem,
  requestRunCancel,
} from '../../core/runs';
import {
  allowsSyntheticActors,
  assertCanApproveSpec,
  assertCanMerge,
  assertHumanActor,
  gateCapabilities,
} from '../../core/rbac';
import { searchFactoryData } from '../../core/search';
import { repoPathFor } from '../../core/workspaces';
import {
  assertStageTransition,
  countGroups,
  createWorkItem,
  getWorkItem,
  listWorkItems,
  transitionWorkItem,
  updateWorkItem,
} from '../../core/work-items';
import type { Db } from '../../db/client';
import { repositories, workItems } from '../../db/schema';
import type { RuntimeConfig } from '../../shared/config';
import { AppError } from '../../shared/errors';
import {
  PRIORITIES,
  WORK_ITEM_STAGES,
  WORK_ITEM_STATUSES,
  type AuthUser,
  type Priority,
} from '../../shared/types';
import type { EventBus } from '../events';
import { toFactorySummary } from '../plugins/auth';

const CreateBody = z.object({
  title: z.string().min(1).max(200),
  prompt: z.string().min(1).max(20_000),
  priority: z.enum(PRIORITIES).optional(),
  labels: z.array(z.string().min(1).max(50)).max(20).optional(),
});

const PatchBody = z.object({
  title: z.string().min(1).max(200).optional(),
  priority: z.enum(PRIORITIES).optional(),
  labels: z.array(z.string().min(1).max(50)).max(20).optional(),
});

const MessageBody = z.object({ content: z.string().min(1).max(20_000) });

const ListQuery = z.object({
  factory: z.string().optional(),
  stage: z.enum(WORK_ITEM_STAGES).optional(),
  status: z.enum(WORK_ITEM_STATUSES).optional(),
  search: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

const SpecChangesBody = z.object({ comment: z.string().max(2000).optional() });
const AnswerBody = z.object({ answer: z.string().min(1).max(20_000) });

export function createWorkItemRoutes(deps: {
  db: Db;
  events: EventBus;
  config: RuntimeConfig;
}) {
  const { db, events, config } = deps;
  // Gate handlers queue the next stage through the same dispatcher the worker
  // uses, so a route never enqueues a run the worker would have refused.
  const workerDeps = buildWorkerDeps({ db, events, config });

  // The gate handlers mutate a review/question and then dispatch, which can
  // refuse. Checking the conflict first keeps a refused dispatch from leaving a
  // committed gate behind with an error response.
  const assertNoActiveRun = (workItemId: string): void => {
    if (hasActiveStageAdvancingRun(db, workItemId)) {
      throw new AppError('conflict', 'This work item already has an active run', 409);
    }
  };

  return async function workItemRoutes(app: FastifyInstance): Promise<void> {
    const requireUser = (request: FastifyRequest) => {
      const user = request.auth;
      if (!user) throw new AppError('authentication_required', 'Authentication required', 401);
      return user;
    };

    // Resolve a work item by uid and require the caller to see its factory.
    const loadVisible = (request: FastifyRequest, uid: string) => {
      const user = requireUser(request);
      const found = getWorkItem(db, uid);
      if (!found) throw new AppError('resource_not_found', 'Work item not found', 404);
      const access = resolveFactoryAccess(db, user.id, found.factory.uid);
      if (!access) throw new AppError('resource_not_found', 'Work item not found', 404);
      return { user, role: access.role, ...found };
    };

    app.get('/api/app/work-items', { preHandler: app.authenticate }, async (request) => {
      const user = requireUser(request);
      const query = ListQuery.parse(request.query);
      const visible = listFactoryAccess(db, user.id);
      let factoryIds = visible.map((entry) => entry.factory.id);
      let factoryId: string | undefined;
      if (query.factory) {
        const access = resolveFactoryAccess(db, user.id, query.factory);
        if (!access) throw new AppError('resource_not_found', 'Factory not found', 404);
        factoryId = access.factory.id;
        factoryIds = [access.factory.id];
      }
      const items = listWorkItems(db, {
        factoryIds,
        factoryId,
        stage: query.stage,
        status: query.status,
        search: query.search,
        limit: query.limit,
      });
      return { workItems: items, counts: countGroups(items) };
    });

    app.post<{ Params: { uid: string } }>(
      '/api/app/factories/:uid/work-items',
      { preHandler: app.authenticate },
      async (request, reply) => {
        const user = requireUser(request);
        const access = requireFactoryAccess(
          resolveFactoryAccess(db, user.id, request.params.uid),
          'FACTORY_USER',
        );
        const body = CreateBody.parse(request.body);
        const item = createWorkItem(db, {
          factoryId: access.factory.id,
          requesterUserId: user.id,
          title: body.title,
          prompt: body.prompt,
          priority: body.priority,
          labels: body.labels,
        });
        events.publish({
          type: 'work_item.created',
          factoryId: access.factory.id,
          factoryUid: access.factory.uid,
          workItemUid: item.uid,
          data: { title: item.title, stage: item.stage, status: item.status },
        });
        // §8.5: a new item starts at TRIAGE, so the foreman/triage run is queued
        // here rather than waiting for a human to trigger it.
        const run = dispatchNextRun(workerDeps, {
          factoryId: access.factory.id,
          workItemId: item.id,
          title: item.title,
          prompt: item.prompt,
          requesterUserId: user.id,
        });
        reply.code(201);
        return { workItem: item, run };
      },
    );

    app.get<{ Params: { uid: string } }>(
      '/api/app/work-items/:uid',
      { preHandler: app.authenticate },
      async (request) => {
        const { user, workItem, factory, role } = loadVisible(request, request.params.uid);
        // The item page renders the run link, the action bar, and the gate
        // state from one call, so the runs, PRs, and pending question travel
        // with the item.
        return {
          workItem,
          factory: toFactorySummary(factory),
          role,
          capabilities: gateCapabilities({ ...actorOf(user), role }),
          runs: listRunsForWorkItem(db, workItem.id),
          pullRequests: listPrsForWorkItem(db, workItem.id),
          question: pendingQuestion(db, workItem.id),
        };
      },
    );

    app.patch<{ Params: { uid: string } }>(
      '/api/app/work-items/:uid',
      { preHandler: app.authenticate },
      async (request) => {
        const { user, workItem, factory } = loadVisible(request, request.params.uid);
        const access = requireFactoryAccess(resolveFactoryAccess(db, user.id, factory.uid), 'EDITOR');
        void access;
        const body = PatchBody.parse(request.body);
        const updated = updateWorkItem(db, request.params.uid, user.id, {
          title: body.title,
          priority: body.priority as Priority | undefined,
          labels: body.labels,
        });
        events.publish({
          type: 'work_item.updated',
          factoryId: factory.id,
          factoryUid: factory.uid,
          workItemUid: request.params.uid,
          data: { fields: Object.keys(body) },
        });
        return { workItem: updated ?? workItem };
      },
    );

    app.get<{ Params: { uid: string } }>(
      '/api/app/work-items/:uid/messages',
      { preHandler: app.authenticate },
      async (request) => {
        const { workItem } = loadVisible(request, request.params.uid);
        const after = (request.query as { after?: string }).after;
        return { messages: listMessages(db, workItem.id, after) };
      },
    );

    app.post<{ Params: { uid: string } }>(
      '/api/app/work-items/:uid/messages',
      { preHandler: app.authenticate },
      async (request, reply) => {
        const { user, workItem, factory } = loadVisible(request, request.params.uid);
        requireFactoryAccess(resolveFactoryAccess(db, user.id, factory.uid), 'FACTORY_USER');
        const body = MessageBody.parse(request.body);
        const row = db.select().from(workItems).where(eq(workItems.id, workItem.id)).get();
        const selection = selectSender({
          sourceRef: parseJson<Record<string, unknown>>(row?.sourceRef ?? null, {}),
          config,
          liveMode: config.liveMode,
        });

        // A reply to a work item that came from an external provider is echoed
        // back there. `recordOutbound` sends first and then writes the message
        // and the outbox row in one transaction, so the send never runs with the
        // database locked and the two rows cannot diverge.
        let message;
        let outbound: { id: string; status: string; error: string | null } | undefined;
        if (!selection) {
          message = createMessage(db, {
            workItemId: workItem.id,
            content: body.content,
            role: 'USER',
            agentId: null,
            actorUserId: user.id,
          });
        } else {
          const recorded = await recordOutbound(db, {
            workItemId: workItem.id,
            provider: selection.provider,
            body: body.content,
            role: 'USER',
            actorUserId: user.id,
            token: selection.token,
            send: selection.send,
            missing: selection.missing,
            requireSend: config.liveMode,
          });
          message = recorded.message;
          outbound = { id: recorded.id, status: recorded.status, error: recorded.error };
        }

        events.publish({
          type: 'conversation.message',
          factoryId: factory.id,
          factoryUid: factory.uid,
          workItemUid: workItem.uid,
          data: { messageId: message.id, role: message.role },
        });
        reply.code(201);
        return outbound ? { message, outbound } : { message };
      },
    );

    app.get('/api/app/search', { preHandler: app.authenticate }, async (request) => {
      const user = requireUser(request);
      const q = (request.query as { q?: string }).q ?? '';
      if (!q.trim()) throw new AppError('invalid_request', 'Search query is required', 400);
      return { results: searchFactoryData(db, user.id, q) };
    });

    // ── Human gates ────────────────────────────────────────────────────────
    // Every gate is a FACTORY_USER action that an agent key can never take:
    // `assertCanApproveSpec`/`assertCanMerge` reject agent identities, and the
    // role check rejects viewers. Live mode also rejects synthetic identities;
    // the non-live demo exception comes from `allowsSyntheticActors(config)`.
    // Each gate writes its transition and audit row through the same core call
    // the worker uses, so there is one writer.

    const actorOf = (user: AuthUser) => ({
      isAgent: user.isAgent,
      actorType: user.actorType,
      isSynthetic: user.isSynthetic,
      allowSynthetic: allowsSyntheticActors(config),
      roles: user.roles,
    });

    app.post<{ Params: { uid: string } }>(
      '/api/app/work-items/:uid/approve-spec',
      { preHandler: app.authenticate },
      async (request) => {
        const { user, role, workItem, factory } = loadVisible(request, request.params.uid);
        requireFactoryAccess(resolveFactoryAccess(db, user.id, factory.uid), 'FACTORY_USER');
        assertCanApproveSpec(actorOf(user), role);
        const review = latestSpecReview(db, workItem.id);
        if (!review || review.status !== 'PENDING') {
          throw new AppError('conflict', 'There is no pending spec review', 409);
        }
        assertNoActiveRun(workItem.id);
        resolveSpecReview(db, review.id, 'APPROVED', user.id, null);
        transitionWorkItem(db, events, {
          workItemId: workItem.id,
          actorUserId: user.id,
          toStage: 'IMPLEMENT',
          toCheckpoint: 'NONE',
          reason: 'spec approved',
        });
        const queued = dispatchNextRun(workerDeps, {
          factoryId: factory.id,
          workItemId: workItem.id,
          title: workItem.title,
          prompt: workItem.prompt,
          requesterUserId: user.id,
        });
        return { workItem: getWorkItem(db, workItem.uid)?.workItem, run: queued };
      },
    );

    app.post<{ Params: { uid: string } }>(
      '/api/app/work-items/:uid/request-spec-changes',
      { preHandler: app.authenticate },
      async (request) => {
        const { user, role, workItem, factory } = loadVisible(request, request.params.uid);
        requireFactoryAccess(resolveFactoryAccess(db, user.id, factory.uid), 'FACTORY_USER');
        assertCanApproveSpec(actorOf(user), role);
        const body = SpecChangesBody.parse(request.body ?? {});
        const review = latestSpecReview(db, workItem.id);
        if (!review || review.status !== 'PENDING') {
          throw new AppError('conflict', 'There is no pending spec review', 409);
        }
        assertNoActiveRun(workItem.id);
        resolveSpecReview(db, review.id, 'CHANGES_REQUESTED', user.id, body.comment ?? null);
        transitionWorkItem(db, events, {
          workItemId: workItem.id,
          actorUserId: user.id,
          toStage: 'SPEC',
          toCheckpoint: 'NONE',
          reason: 'spec changes requested',
        });
        const queued = dispatchNextRun(workerDeps, {
          factoryId: factory.id,
          workItemId: workItem.id,
          title: workItem.title,
          prompt: workItem.prompt,
          requesterUserId: user.id,
        });
        return { workItem: getWorkItem(db, workItem.uid)?.workItem, run: queued };
      },
    );

    app.post<{ Params: { uid: string } }>(
      '/api/app/work-items/:uid/answer',
      { preHandler: app.authenticate },
      async (request) => {
        const { user, workItem, factory } = loadVisible(request, request.params.uid);
        requireFactoryAccess(resolveFactoryAccess(db, user.id, factory.uid), 'FACTORY_USER');
        assertHumanActor(actorOf(user), 'answer a gate question');
        const body = AnswerBody.parse(request.body);
        const pending = pendingQuestion(db, workItem.id);
        if (!pending) throw new AppError('conflict', 'There is no pending question', 409);
        assertNoActiveRun(workItem.id);
        answerQuestion(db, pending.id, body.answer, user.id);
        transitionWorkItem(db, events, {
          workItemId: workItem.id,
          actorUserId: user.id,
          toCheckpoint: 'NONE',
          reason: 'question answered',
        });
        const queued = dispatchNextRun(workerDeps, {
          factoryId: factory.id,
          workItemId: workItem.id,
          title: workItem.title,
          prompt: workItem.prompt,
          requesterUserId: user.id,
        });
        return { workItem: getWorkItem(db, workItem.uid)?.workItem, run: queued };
      },
    );

    app.post<{ Params: { uid: string } }>(
      '/api/app/work-items/:uid/cancel',
      { preHandler: app.authenticate },
      async (request) => {
        const { user, role, workItem, factory } = loadVisible(request, request.params.uid);
        requireFactoryAccess(resolveFactoryAccess(db, user.id, factory.uid), 'FACTORY_USER');
        assertHumanActor(actorOf(user), 'cancel a work item');
        void role;
        transitionWorkItem(db, events, {
          workItemId: workItem.id,
          actorUserId: user.id,
          toStage: 'CANCELLED',
          toStatus: 'CANCELLED',
          toCheckpoint: 'NONE',
          reason: 'cancelled by a human',
        });
        // README promises the item *and its active runs*: a queued run would
        // still be claimed, and an in-flight one could still open a PR against a
        // cancelled item and then fail its advance as an illegal transition.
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
        return { workItem: getWorkItem(db, workItem.uid)?.workItem };
      },
    );

    app.post<{ Params: { uid: string; prUid: string } }>(
      '/api/app/work-items/:uid/pull-requests/:prUid/checks',
      { preHandler: app.authenticate },
      async (request) => {
        const { user, workItem, factory } = loadVisible(request, request.params.uid);
        requireFactoryAccess(resolveFactoryAccess(db, user.id, factory.uid), 'FACTORY_USER');
        const pr = listPrsForWorkItem(db, workItem.id).find(
          (row) => row.uid === request.params.prUid,
        );
        if (!pr) throw new AppError('resource_not_found', 'Pull request not found', 404);
        const pullRequest = await refreshForgeChecks(db, events, pr, {
          liveMode: config.liveMode,
          githubToken: config.githubToken,
          actorUserId: user.id,
        });
        return { pullRequest };
      },
    );

    app.post<{ Params: { uid: string } }>(
      '/api/app/work-items/:uid/merge',
      { preHandler: app.authenticate },
      async (request) => {
        const { user, role, workItem, factory } = loadVisible(request, request.params.uid);
        requireFactoryAccess(resolveFactoryAccess(db, user.id, factory.uid), 'FACTORY_USER');
        assertCanMerge(actorOf(user), role);
        const pr = requireMerge(db, workItem.id);
        if (!pr) throw new AppError('conflict', 'This work item has no open pull request', 409);
        // `git merge` is irreversible and runs before the DB writes, so every
        // condition that could reject the completion must be checked first.
        // Otherwise a 409 would arrive with the branch already merged.
        assertNoActiveRun(workItem.id);
        assertStageTransition(db, workItem.id, 'COMPLETE');
        const repository = db
          .select()
          .from(repositories)
          .where(eq(repositories.id, pr.repositoryId))
          .get();
        if (!repository) throw new AppError('resource_not_found', 'Repository not found', 404);
        const repoDir = repoPathFor(repository, config.dataDir);
        let result: MergeResult;
        try {
          result = mergeBranch(repoDir, pr.baseBranch, pr.branch);
        } catch (error) {
          // A git failure that never reached a conflicted merge is an
          // environment problem, not a branch conflict: surface it as 500 with a
          // stable message instead of blaming the branch.
          request.log.error({ err: error, pr: pr.uid }, 'merge failed');
          throw new AppError('internal_error', 'Could not merge the branch', 500);
        }
        if (!result.merged) {
          throw new AppError('conflict', 'The branch conflicts with its base', 409);
        }
        // The PR status and the work-item completion are one unit: a merged
        // branch must never leave the item short of COMPLETE. Both core calls
        // join this outer transaction, so a failure in either rolls back both.
        db.transaction(() => {
          updatePrStatus(db, events, pr.id, 'MERGED', user.id);
          transitionWorkItem(db, events, {
            workItemId: workItem.id,
            actorUserId: user.id,
            toStage: 'COMPLETE',
            toStatus: 'COMPLETE',
            toCheckpoint: 'NONE',
            reason: 'pull request merged',
          });
        });
        return {
          workItem: getWorkItem(db, workItem.uid)?.workItem,
          pullRequest: listPrsForWorkItem(db, workItem.id).find((row) => row.id === pr.id),
        };
      },
    );
  };
}
