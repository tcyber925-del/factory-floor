import { eq, inArray } from 'drizzle-orm';
import type { Db } from '../db/client';
import { factories, factoryMembers, teamMemberships } from '../db/schema';
import { AppError } from '../shared/errors';
import type { Role } from '../shared/types';
import { atLeast, parseRole, resolveRole } from './rbac';

export type FactoryRow = typeof factories.$inferSelect;
export interface FactoryAccess { factory: FactoryRow; role: Role }
type DbLike = Pick<Db, 'select'>;

export function teamRoleFor(db: DbLike, userId: string, teamId: string): Role | null {
  const row = db
    .select()
    .from(teamMemberships)
    .where(eq(teamMemberships.userId, userId))
    .all()
    .find((membership) => membership.teamId === teamId);
  return parseRole(row?.role);
}

export function listFactoryAccess(db: DbLike, userId: string): FactoryAccess[] {
  const teams = db.select().from(teamMemberships).where(eq(teamMemberships.userId, userId)).all();
  const explicit = db.select().from(factoryMembers).where(eq(factoryMembers.userId, userId)).all();
  const teamRoles = new Map(teams.map((row) => [row.teamId, parseRole(row.role)]));
  const factoryRoles = new Map(explicit.map((row) => [row.factoryId, parseRole(row.role)]));

  const candidates = new Map<string, FactoryRow>();
  const teamIds = teams.map((row) => row.teamId);
  if (teamIds.length) {
    for (const row of db.select().from(factories).where(inArray(factories.teamId, teamIds)).all()) {
      candidates.set(row.id, row);
    }
  }
  const explicitIds = explicit.map((row) => row.factoryId).filter((id) => !candidates.has(id));
  if (explicitIds.length) {
    for (const row of db.select().from(factories).where(inArray(factories.id, explicitIds)).all()) {
      candidates.set(row.id, row);
    }
  }

  const access: FactoryAccess[] = [];
  for (const factory of candidates.values()) {
    const role = resolveRole({
      teamRole: teamRoles.get(factory.teamId),
      factoryRole: factoryRoles.get(factory.id),
    });
    if (role) access.push({ factory, role });
  }
  return access.sort((a, b) => a.factory.name.localeCompare(b.factory.name));
}

export function resolveFactoryAccess(db: DbLike, userId: string, factoryUid: string): FactoryAccess | null {
  const factory = db.select().from(factories).where(eq(factories.uid, factoryUid)).get();
  if (!factory) return null;
  const team = db
    .select()
    .from(teamMemberships)
    .where(eq(teamMemberships.userId, userId))
    .all()
    .find((row) => row.teamId === factory.teamId);
  const member = db
    .select()
    .from(factoryMembers)
    .where(eq(factoryMembers.userId, userId))
    .all()
    .find((row) => row.factoryId === factory.id);
  const role = resolveRole({ teamRole: parseRole(team?.role), factoryRole: parseRole(member?.role) });
  return role ? { factory, role } : null;
}

export function requireFactoryAccess(access: FactoryAccess | null, minimum: Role): FactoryAccess {
  if (!access) throw new AppError('resource_not_found', 'Factory not found', 404);
  if (!atLeast(access.role, minimum)) {
    throw new AppError('not_authorized', 'You do not have access to this factory', 403);
  }
  return access;
}
