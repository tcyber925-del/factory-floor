import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { listFactoryAccess, requireFactoryAccess, resolveFactoryAccess } from '../../core/access';
import { createMessage, listMessages } from '../../core/conversations';
import { searchFactoryData } from '../../core/search';
import {
  countGroups,
  createWorkItem,
  getWorkItem,
  listWorkItems,
  updateWorkItem,
} from '../../core/work-items';
import type { Db } from '../../db/client';
import { AppError } from '../../shared/errors';
import { PRIORITIES, WORK_ITEM_STAGES, WORK_ITEM_STATUSES, type Priority } from '../../shared/types';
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

export function createWorkItemRoutes(deps: { db: Db; events: EventBus }) {
  const { db, events } = deps;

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
        reply.code(201);
        return { workItem: item };
      },
    );

    app.get<{ Params: { uid: string } }>(
      '/api/app/work-items/:uid',
      { preHandler: app.authenticate },
      async (request) => {
        const { workItem, factory, role } = loadVisible(request, request.params.uid);
        return { workItem, factory: toFactorySummary(factory), role };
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
        const message = createMessage(db, {
          workItemId: workItem.id,
          content: body.content,
          role: 'USER',
          agentId: null,
          actorUserId: user.id,
        });
        events.publish({
          type: 'conversation.message',
          factoryId: factory.id,
          factoryUid: factory.uid,
          workItemUid: workItem.uid,
          data: { messageId: message.id, role: message.role },
        });
        reply.code(201);
        return { message };
      },
    );

    app.get('/api/app/search', { preHandler: app.authenticate }, async (request) => {
      const user = requireUser(request);
      const q = (request.query as { q?: string }).q ?? '';
      if (!q.trim()) throw new AppError('invalid_request', 'Search query is required', 400);
      return { results: searchFactoryData(db, user.id, q) };
    });
  };
}
