import type { FastifyInstance } from 'fastify';
import { listFactoryAccess, requireFactoryAccess, resolveFactoryAccess } from '../../core/access';
import type { Db } from '../../db/client';
import { AppError } from '../../shared/errors';
import type { FactorySummary, Role } from '../../shared/types';
import { toFactoryDetail, toFactorySummary } from '../plugins/auth';

export function createFactoryRoutes(deps: { db: Db }) {
  return async function factoryRoutes(app: FastifyInstance): Promise<void> {
    app.get('/api/app/factories', { preHandler: app.authenticate }, async (request) => {
      const user = request.auth;
      if (!user) throw new AppError('authentication_required', 'Authentication required', 401);

      const visible: Array<FactorySummary & { role: Role }> = listFactoryAccess(deps.db, user.id).map(
        (access) => ({ ...toFactorySummary(access.factory), role: access.role }),
      );
      return { factories: visible };
    });

    app.get<{ Params: { uid: string } }>(
      '/api/app/factories/:uid',
      { preHandler: app.authenticate },
      async (request) => {
        const user = request.auth;
        if (!user) throw new AppError('authentication_required', 'Authentication required', 401);
        const access = requireFactoryAccess(
          resolveFactoryAccess(deps.db, user.id, request.params.uid),
          'VIEWER',
        );
        return { factory: toFactoryDetail(access.factory), role: access.role };
      },
    );
  };
}
