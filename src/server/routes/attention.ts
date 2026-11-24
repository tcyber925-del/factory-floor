import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  assertAttentionVisible,
  listAttention,
  resolveAttention,
  undoAttention,
} from '../../core/attention';
import type { Db } from '../../db/client';
import { AppError } from '../../shared/errors';
import { ATTENTION_STATUSES, type AuthUser } from '../../shared/types';
import type { EventBus } from '../events';

const AttentionQuery = z.object({
  status: z.enum(ATTENTION_STATUSES).optional(),
});

export function createAttentionRoutes(deps: { db: Db; events: EventBus }) {
  const { db, events } = deps;

  return async function attentionRoutes(app: FastifyInstance): Promise<void> {
    const requireUser = (request: FastifyRequest): AuthUser => {
      const user = request.auth;
      if (!user) throw new AppError('authentication_required', 'Authentication required', 401);
      return user;
    };

    // Attention items are addressed to one user, so the caller's own id is the
    // whole scope: an item they do not own is indistinguishable from a missing one.
    app.get('/api/app/attention', { preHandler: app.authenticate }, async (request) => {
      const user = requireUser(request);
      const query = AttentionQuery.parse(request.query);
      return { attention: listAttention(db, user.id, query.status) };
    });

    app.post<{ Params: { id: string } }>(
      '/api/app/attention/:id/resolve',
      { preHandler: app.authenticate },
      async (request) => {
        const user = requireUser(request);
        assertAttentionVisible(db, request.params.id, user.id);
        const attention = resolveAttention(db, events, request.params.id, user.id);
        if (!attention) throw new AppError('resource_not_found', 'Attention item not found', 404);
        return { attention };
      },
    );

    app.post<{ Params: { id: string } }>(
      '/api/app/attention/:id/undo',
      { preHandler: app.authenticate },
      async (request) => {
        const user = requireUser(request);
        assertAttentionVisible(db, request.params.id, user.id);
        const attention = undoAttention(db, events, request.params.id, user.id);
        if (!attention) throw new AppError('resource_not_found', 'Attention item not found', 404);
        return { attention };
      },
    );
  };
}

