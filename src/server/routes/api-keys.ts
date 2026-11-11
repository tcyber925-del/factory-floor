import { desc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { createApiKey, revokeApiKey } from '../../core/auth';
import { writeAudit } from '../../core/audit';
import { atLeast, highestRole } from '../../core/rbac';
import type { Db } from '../../db/client';
import { apiKeys } from '../../db/schema';
import { AppError } from '../../shared/errors';

const CreateKeyBody = z.object({
  name: z.string().trim().min(1).max(80),
  actorType: z.enum(['USER', 'AGENT']).default('USER'),
});

export function createApiKeyRoutes(deps: { db: Db }) {
  return async function apiKeyRoutes(app: FastifyInstance): Promise<void> {
    app.post('/api/app/api-keys', { preHandler: app.authenticate }, async (request, reply) => {
      const user = request.auth;
      if (!user) throw new AppError('authentication_required', 'Authentication required', 401);
      const body = CreateKeyBody.parse(request.body);

      if (body.actorType === 'AGENT' && !atLeast(highestRole(user.roles), 'EDITOR')) {
        throw new AppError('not_authorized', 'Only Admin or Editor can create agent keys', 403);
      }

      const created = deps.db.transaction((tx) => {
        const apiKey = createApiKey(tx, user.id, body.name, body.actorType);
        writeAudit(tx, {
          actorUserId: user.id,
          action: 'api_key.create',
          subjectType: 'api_key',
          subjectId: apiKey.id,
          detail: { name: body.name, actorType: body.actorType },
        });
        return apiKey;
      });
      reply.status(201);
      return { id: created.id, key: created.key, name: body.name, actorType: body.actorType };
    });

    app.get('/api/app/api-keys', { preHandler: app.authenticate }, async (request) => {
      const user = request.auth;
      if (!user) throw new AppError('authentication_required', 'Authentication required', 401);
      const keys = deps.db
        .select({
          id: apiKeys.id,
          name: apiKeys.name,
          prefix: apiKeys.prefix,
          actorType: apiKeys.actorType,
          lastUsedAt: apiKeys.lastUsedAt,
          createdAt: apiKeys.createdAt,
        })
        .from(apiKeys)
        .where(eq(apiKeys.userId, user.id))
        .orderBy(desc(apiKeys.createdAt))
        .all();
      return { keys };
    });

    app.delete<{ Params: { id: string } }>(
      '/api/app/api-keys/:id',
      { preHandler: app.authenticate },
      async (request) => {
        const user = request.auth;
        if (!user) throw new AppError('authentication_required', 'Authentication required', 401);
        const revoked = deps.db.transaction((tx) => {
          const didRevoke = revokeApiKey(tx, user.id, request.params.id);
          if (!didRevoke) return false;
          writeAudit(tx, {
            actorUserId: user.id,
            action: 'api_key.revoke',
            subjectType: 'api_key',
            subjectId: request.params.id,
          });
          return true;
        });
        if (!revoked) throw new AppError('resource_not_found', 'API key not found', 404);
        return { ok: true };
      },
    );
  };
}
