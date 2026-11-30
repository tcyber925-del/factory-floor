import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  listFactoryAccess,
  requireFactoryAccess,
  resolveFactoryAccess,
  type FactoryRow,
} from '../../../core/access';
import { dispatchNextRun, type WorkerDeps } from '../../../core/orchestrator/worker';
import { listPrsForWorkItem } from '../../../core/pull-requests';
import { createWorkItem } from '../../../core/work-items';
import type { Db } from '../../../db/client';
import { workItems } from '../../../db/schema';
import type { RuntimeConfig } from '../../../shared/config';
import { AppError } from '../../../shared/errors';
import type { FactorySummary, Role } from '../../../shared/types';
import type { EventBus } from '../../events';
import { toFactorySummary } from '../../plugins/auth';
import { listResponse, parseListQuery, type Cursor } from './envelope';

const CreateRunBody = z.object({
  prompt: z.string().trim().min(1).max(20_000),
  title: z.string().trim().min(1).max(200).optional(),
});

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

export function createV1FactoryRoutes(deps: {
  db: Db;
  events: EventBus;
  config: RuntimeConfig;
}) {
  const { db, events, config } = deps;
  // Runs start through the same dispatcher as the SPA's intake route, so the
  // spec-approval gate and the concurrency guard apply to API callers too.
  const workerDeps: WorkerDeps = {
    db,
    events,
    dataDir: config.dataDir,
    secretKey: config.secretKey ?? '',
    allowCommands: config.allowAgentCommands,
    demoSpeed: config.demoSpeed,
    keepWorkspaces: config.keepWorkspaces,
    runTimeoutMs: config.runTimeoutMs,
  };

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
        // spec-approval gate). The work item is already committed, so the
        // caller gets its uid to find the task instead of a bare error.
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
        return { run };
      },
    );
  };
}
