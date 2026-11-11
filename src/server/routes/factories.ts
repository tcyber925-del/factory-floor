import { eq, inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { parseRole, resolveRole } from '../../core/rbac';
import type { Db } from '../../db/client';
import { factories, factoryMembers, teamMemberships } from '../../db/schema';
import { AppError } from '../../shared/errors';
import type { FactorySummary, Role } from '../../shared/types';
import { toFactorySummary } from '../plugins/auth';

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
      const memberRows = deps.db
        .select()
        .from(factoryMembers)
        .where(eq(factoryMembers.userId, user.id))
        .all();

      const teamRoles = new Map(memberships.map((row) => [row.teamId, parseRole(row.role)]));
      const factoryRoles = new Map(memberRows.map((row) => [row.factoryId, parseRole(row.role)]));

      // A factory is a candidate when the user is a member of its team or when
      // the user holds an explicit membership in the factory itself. Both
      // routes resolve access the same way, so a factory that the detail route
      // would open is also listed here.
      const candidates = new Map<string, typeof factories.$inferSelect>();
      const teamIds = memberships.map((row) => row.teamId);
      if (teamIds.length) {
        const teamFactories = deps.db
          .select()
          .from(factories)
          .where(inArray(factories.teamId, teamIds))
          .all();
        for (const row of teamFactories) candidates.set(row.id, row);
      }
      const memberFactoryIds = memberRows
        .map((row) => row.factoryId)
        .filter((id) => !candidates.has(id));
      if (memberFactoryIds.length) {
        const memberFactories = deps.db
          .select()
          .from(factories)
          .where(inArray(factories.id, memberFactoryIds))
          .all();
        for (const row of memberFactories) candidates.set(row.id, row);
      }

      const visible: Array<FactorySummary & { role: Role }> = [];
      for (const factory of candidates.values()) {
        const role = resolveRole({
          teamRole: teamRoles.get(factory.teamId),
          factoryRole: factoryRoles.get(factory.id),
        });
        if (role) visible.push({ ...toFactorySummary(factory), role });
      }
      visible.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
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
