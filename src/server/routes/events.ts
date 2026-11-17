import type { FastifyInstance } from 'fastify';
import { listFactoryAccess, resolveFactoryAccess } from '../../core/access';
import type { Db } from '../../db/client';
import { AppError } from '../../shared/errors';
import type { DomainEvent } from '../../shared/types';
import type { EventBus } from '../events';

export function createEventRoutes(deps: { db: Db; events: EventBus }) {
  const { db, events } = deps;

  return async function eventRoutes(app: FastifyInstance): Promise<void> {
    app.get('/api/app/events', { preHandler: app.authenticate }, async (request, reply) => {
      const user = request.auth;
      if (!user) throw new AppError('authentication_required', 'Authentication required', 401);

      const factoryFilter = (request.query as { factory?: string }).factory;
      let allowed: Set<string>;
      let onlyFactoryId: string | null = null;
      if (factoryFilter) {
        const access = resolveFactoryAccess(db, user.id, factoryFilter);
        if (!access) throw new AppError('resource_not_found', 'Factory not found', 404);
        allowed = new Set([access.factory.id]);
        onlyFactoryId = access.factory.id;
      } else {
        allowed = new Set(listFactoryAccess(db, user.id).map((entry) => entry.factory.id));
      }

      const visible = (event: DomainEvent): boolean =>
        allowed.has(event.factoryId) && (!onlyFactoryId || event.factoryId === onlyFactoryId);

      const lastId = Number.parseInt(String(request.headers['last-event-id'] ?? ''), 10);

      reply.hijack();
      reply.raw.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      });
      reply.raw.write(`event: hello\ndata: ${JSON.stringify({ seq: events.lastSeq })}\n\n`);

      for (const event of events.replay(Number.isNaN(lastId) ? 0 : lastId)) {
        if (visible(event)) writeEvent(event);
      }

      const unsubscribe = events.subscribe((event) => {
        if (visible(event)) writeEvent(event);
      });
      const heartbeat = setInterval(() => {
        if (!reply.raw.writableEnded) reply.raw.write(': heartbeat\n\n');
      }, 15_000);
      heartbeat.unref();

      const cleanup = () => {
        clearInterval(heartbeat);
        unsubscribe();
      };
      request.raw.on('close', cleanup);
      request.raw.on('error', cleanup);

      function writeEvent(event: DomainEvent): void {
        if (reply.raw.writableEnded) return;
        reply.raw.write(`id: ${event.seq}\nevent: factory\ndata: ${JSON.stringify(event)}\n\n`);
      }
    });
  };
}
