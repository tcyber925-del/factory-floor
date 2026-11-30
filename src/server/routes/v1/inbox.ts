import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  assertAttentionVisible,
  listAttention,
  resolveAttention,
  undoAttention,
} from '../../../core/attention';
import type { Db } from '../../../db/client';
import { AppError } from '../../../shared/errors';
import { ATTENTION_STATUSES, type AttentionDto, type AuthUser } from '../../../shared/types';
import type { EventBus } from '../../events';
import {
  compareDesc,
  listResponse,
  parseListQuery,
  type Cursor,
} from './envelope';

const InboxQuery = z.object({
  status: z.enum(ATTENTION_STATUSES).optional(),
});

/**
 * `ids` is the documented field; `notification_ids` is accepted as an alias so
 * a caller following the notification wording of the route is not refused.
 */
const IdsBody = z
  .object({
    ids: z.array(z.string().min(1)).max(100).optional(),
    notification_ids: z.array(z.string().min(1)).max(100).optional(),
  })
  .refine(
    (value) => (value.ids?.length ?? 0) + (value.notification_ids?.length ?? 0) > 0,
    { message: 'ids is required' },
  );

/** Drops rows at or before `cursor` in the `(createdAt, id)` descending order. */
function afterCursor<T extends { createdAt: string; id: string }>(
  rows: T[],
  cursor: Cursor | null,
): T[] {
  if (!cursor) return rows;
  return rows.filter((row) => compareDesc(row, cursor) > 0);
}

export function createV1InboxRoutes(deps: { db: Db; events: EventBus }) {
  const { db, events } = deps;

  return async function v1InboxRoutes(app: FastifyInstance): Promise<void> {
    const requireUser = (request: FastifyRequest): AuthUser => {
      const user = request.auth;
      if (!user) throw new AppError('authentication_required', 'Authentication required', 401);
      return user;
    };

    const idsOf = (body: z.infer<typeof IdsBody>): string[] => [
      ...new Set([...(body.ids ?? []), ...(body.notification_ids ?? [])]),
    ];

    /**
     * Every id is checked before anything changes, so a batch that names
     * another user's item answers 404 and leaves the caller's own items
     * untouched. The writes are not one transaction: a storage error partway
     * through the loop can leave earlier items marked.
     */
    const applyAll = (
      request: FastifyRequest,
      mode: 'read' | 'unread',
    ): { data: AttentionDto[] } => {
      const user = requireUser(request);
      const ids = idsOf(IdsBody.parse(request.body));
      for (const id of ids) assertAttentionVisible(db, id, user.id);
      const data: AttentionDto[] = [];
      for (const id of ids) {
        const item =
          mode === 'read'
            ? resolveAttention(db, events, id, user.id)
            : undoAttention(db, events, id, user.id);
        if (item) data.push(item);
      }
      return { data };
    };

    app.get('/api/v1/factory-inbox', { preHandler: app.authenticate }, async (request) => {
      const user = requireUser(request);
      const query = InboxQuery.parse(request.query);
      const { limit, cursor } = parseListQuery(request.query);
      // Attention items are addressed to one user, so the caller's own id is
      // the whole scope: another user's item can never appear here.
      const rows = listAttention(db, user.id, query.status).sort(compareDesc);
      const page = listResponse(afterCursor(rows, cursor).slice(0, limit + 1), limit);
      return { data: page.data, next_cursor: page.next_cursor };
    });

    app.post(
      '/api/v1/factory-inbox/notifications/read',
      { preHandler: app.authenticate },
      async (request) => applyAll(request, 'read'),
    );

    app.post(
      '/api/v1/factory-inbox/notifications/unread',
      { preHandler: app.authenticate },
      async (request) => applyAll(request, 'unread'),
    );
  };
}
