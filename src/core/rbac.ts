import { AppError } from '../shared/errors';
import type { AuthUser, Role, RoleInput } from '../shared/types';

const ROLE_RANK: Record<Role, number> = {
  ADMIN: 4,
  EDITOR: 3,
  FACTORY_USER: 2,
  VIEWER: 1,
};

const ROLES = new Set<Role>(['ADMIN', 'EDITOR', 'FACTORY_USER', 'VIEWER']);

export function parseRole(value: string | null | undefined): Role | null {
  return value && ROLES.has(value as Role) ? (value as Role) : null;
}

export function resolveRole(input: RoleInput): Role | null {
  return input.factoryRole ?? input.teamRole ?? null;
}

export function atLeast(role: Role | null, minimum: Role): boolean {
  return role !== null && ROLE_RANK[role] >= ROLE_RANK[minimum];
}

export function highestRole(roles: Role[]): Role | null {
  return roles.reduce<Role | null>(
    (best, role) => (best === null || ROLE_RANK[role] > ROLE_RANK[best] ? role : best),
    null,
  );
}

export type Actor = Pick<AuthUser, 'isAgent' | 'actorType' | 'roles'> & { role?: Role | null };

export function canMerge(actor: Actor): boolean {
  if (actor.isAgent || actor.actorType === 'AGENT') return false;
  return atLeast(actor.role ?? highestRole(actor.roles), 'FACTORY_USER');
}

export function canApproveSpec(actor: Actor): boolean {
  if (actor.isAgent || actor.actorType === 'AGENT') return false;
  return atLeast(actor.role ?? highestRole(actor.roles), 'FACTORY_USER');
}

export function assertCanMerge(actor: Actor, role: Role | null): void {
  if (!canMerge({ ...actor, role })) {
    throw new AppError('not_authorized', 'This identity cannot merge pull requests', 403);
  }
}

export function assertCanApproveSpec(actor: Actor, role: Role | null): void {
  if (!canApproveSpec({ ...actor, role })) {
    throw new AppError('not_authorized', 'This identity cannot approve specs', 403);
  }
}
