import { asc, eq, inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { parseRole, resolveRole } from '../../core/rbac';
import type { Db } from '../../db/client';
import { factories, factoryMembers, teamMemberships } from '../../db/schema';
import { AppError } from '../../shared/errors';
import type { FactorySummary, Role } from '../../shared/types';

/**
 * Projects a factory row onto the fields that may leave the API.
 *
 * The stored row also holds credential strategy, definition source, analysis
 * model, settings, and timestamps. None of them are part of the public factory
 * summary, so they are dropped explicitly instead of being spread into the
 * response.
 */
function toFactorySummary(factory: FactorySummary): FactorySummary {
  return {
    id: factory.id,
    uid: factory.uid,
    teamId: factory.teamId,
    name: factory.name,
    alias: factory.alias,
    description: factory.description,
    avatar: factory.avatar,
    definitionMode: factory.definitionMode,
  };
}

export function createFactoryRoutes(deps: { db: Db }) {
  return async function factoryRoutes(app: FastifyInstance): Promise<void> {
    app.get('/api/app/factories', { preHandler: app.authenticate }, async (request) => {
      const user = request.auth;
      if (!user) throw new AppError('authentication_required', 'Authentication required', 401);

      const memberships = deps.db
        .select()
        .from(teamMemberships)
        .where(eq(teamMemberships.userId, user.id))
        .all();
      const teamIds = memberships.map((row) => row.teamId);
      if (!teamIds.length) return { factories: [] };

      const teamRoles = new Map(memberships.map((row) => [row.teamId, parseRole(row.role)]));
      const rows = deps.db
        .select()
        .from(factories)
        .where(inArray(factories.teamId, teamIds))
        .orderBy(asc(factories.name))
        .all();
      const memberRows = deps.db
        .select()
        .from(factoryMembers)
        .where(eq(factoryMembers.userId, user.id))
        .all();
      const factoryRoles = new Map(
        memberRows.map((row) => [row.factoryId, parseRole(row.role)]),
      );

      const visible: Array<FactorySummary & { role: Role }> = [];
      for (const factory of rows) {
        const role = resolveRole({
          teamRole: teamRoles.get(factory.teamId),
          factoryRole: factoryRoles.get(factory.id),
        });
        if (role) visible.push({ ...toFactorySummary(factory), role });
      }
      return { factories: visible };
    });

    app.get<{ Params: { uid: string } }>(
      '/api/app/factories/:uid',
      { preHandler: app.authenticate },
      async (request) => {
        const { factory, role } = await app.authorizeFactory(request, request.params.uid, 'VIEWER');
        return { factory: toFactorySummary(factory), role };
      },
    );
  };
}
