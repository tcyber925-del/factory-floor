import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  listFactoryAccess,
  requireFactoryAccess,
  resolveFactoryAccess,
  type FactoryRow,
} from '../../../core/access';
import { listPrsForWorkItem } from '../../../core/pull-requests';
import { enqueueRun } from '../../../core/runs';
import { createWorkItem } from '../../../core/work-items';
import type { Db } from '../../../db/client';
import { agents, workItems } from '../../../db/schema';
import { AppError } from '../../../shared/errors';
import type { FactorySummary, Role, RunStage } from '../../../shared/types';
import type { EventBus } from '../../events';
import { toFactorySummary } from '../../plugins/auth';
import { listResponse, parseListQuery, type Cursor } from './envelope';

const CreateRunBody = z.object({
  prompt: z.string().trim().min(1).max(20_000),
  title: z.string().trim().min(1).max(200).optional(),
  agent_uid: z.string().trim().min(1).optional(),
});

const STAGE_FOR_AGENT_TYPE: Record<string, RunStage> = {
  FOREMAN: 'TRIAGE',
  TRIAGE: 'TRIAGE',
  SPEC: 'SPEC',
  IMPLEMENT: 'IMPLEMENT',
  REVIEW: 'REVIEW',
  VERIFY: 'VERIFY',
};

/** The v1 factory resource: public summary fields plus the caller's role. */
function toV1Factory(factory: FactoryRow, role: Role): FactorySummary & {
  role: Role;
  createdAt: string;
} {
  return { ...toFactorySummary(factory), role, createdAt: factory.createdAt };
}

/**
 * Drops the rows at or before `cursor` in the (createdAt, id) descending order
 * the list routes sort by. A cursor is never ignored.
 */
function afterCursor<T extends { createdAt: string; id: string }>(
  rows: T[],
  cursor: Cursor | null,
): T[] {
  if (!cursor) return rows;
  return rows.filter(
    (row) =>
      row.createdAt < cursor.createdAt ||
      (row.createdAt === cursor.createdAt && row.id < cursor.id),
  );
}

function deriveTitle(prompt: string): string {
  const firstLine = prompt.split('\n')[0]?.trim() ?? '';
  return (firstLine || prompt.trim()).slice(0, 200);
}

function resolveAgent(
  db: Db,
  factoryId: string,
  agentUid: string | undefined,
): typeof agents.$inferSelect {
  if (agentUid) {
    const agent = db
      .select()
      .from(agents)
      .where(and(eq(agents.uid, agentUid), eq(agents.factoryId, factoryId)))
      .get();
    if (!agent) throw new AppError('resource_not_found', 'Agent not found', 404);
    if (!agent.enabled) throw new AppError('invalid_request', 'Agent is disabled', 400);
    return agent;
  }
  const foreman = db
    .select()
    .from(agents)
    .where(
      and(
        eq(agents.factoryId, factoryId),
        eq(agents.agentType, 'FOREMAN'),
        eq(agents.enabled, true),
      ),
    )
    .get();
  if (!foreman) {
    throw new AppError(
      'feature_not_available',
      'No foreman agent is configured for this factory',
      409,
    );
  }
  return foreman;
}

export function createV1FactoryRoutes(deps: { db: Db; events: EventBus }) {
  const { db, events } = deps;

  return async function v1FactoryRoutes(app: FastifyInstance): Promise<void> {
    app.get('/api/v1/factory', { preHandler: app.authenticate }, async (request) => {
      const user = request.auth;
      if (!user) throw new AppError('authentication_required', 'Authentication required', 401);
      const { limit, cursor } = parseListQuery(request.query);

      const items = listFactoryAccess(db, user.id)
        .map((access) => toV1Factory(access.factory, access.role))
        .sort(
          (a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id),
        );

      return listResponse(afterCursor(items, cursor).slice(0, limit + 1), limit);
    });

    app.get<{ Params: { uid: string } }>(
      '/api/v1/factory/:uid',
      { preHandler: app.authenticate },
      async (request) => {
        const user = request.auth;
        if (!user) throw new AppError('authentication_required', 'Authentication required', 401);
        const access = requireFactoryAccess(
          resolveFactoryAccess(db, user.id, request.params.uid),
          'VIEWER',
        );
        return { factory: toV1Factory(access.factory, access.role) };
      },
    );

    app.get<{ Params: { uid: string } }>(
      '/api/v1/factory/:uid/pull-requests',
      { preHandler: app.authenticate },
      async (request) => {
        const { factory } = await app.authorizeFactory(request, request.params.uid, 'VIEWER');
        const { limit, cursor } = parseListQuery(request.query);

        const items = db
          .select({ id: workItems.id })
          .from(workItems)
          .where(eq(workItems.factoryId, factory.id))
          .all()
          .flatMap((item) => listPrsForWorkItem(db, item.id))
          .sort(
            (a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id),
          );

        return listResponse(afterCursor(items, cursor).slice(0, limit + 1), limit);
      },
    );

    app.post<{ Params: { uid: string } }>(
      '/api/v1/factory/:uid/runs',
      { preHandler: app.authenticate },
      async (request, reply) => {
        const user = request.auth;
        if (!user) throw new AppError('authentication_required', 'Authentication required', 401);
        const { factory } = await app.authorizeFactory(
          request,
          request.params.uid,
          'FACTORY_USER',
        );
        const body = CreateRunBody.parse(request.body);
        const agent = resolveAgent(db, factory.id, body.agent_uid);
        const stage = STAGE_FOR_AGENT_TYPE[agent.agentType];
        if (!stage) {
          throw new AppError(
            'invalid_request',
            `Agent type ${agent.agentType} cannot start a run`,
            400,
          );
        }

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
        const run = enqueueRun(db, events, {
          factoryId: factory.id,
          workItemId: item.id,
          agentId: agent.id,
          stage,
          title,
          prompt: body.prompt,
          createdByUserId: user.id,
          harness: agent.harness ?? 'demo',
        });

        reply.code(201);
        return { run };
      },
    );
  };
}
