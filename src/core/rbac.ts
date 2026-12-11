import { AppError } from '../shared/errors';
import type { AuthUser, GateCapabilities, Role, RoleInput } from '../shared/types';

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

export type Actor = Pick<
  AuthUser,
  'isAgent' | 'actorType' | 'isSynthetic' | 'roles'
> & {
  role?: Role | null;
  /**
   * Set by the server from `allowsSyntheticActors(config)`: demo mode with live
   * execution off. The default demo database is also the database a live run
   * uses, so `DEMO_MODE` alone is not enough. Never inferred from a name, an
   * email, or a role.
   */
  allowSynthetic: boolean;
};

/**
 * Resolves the effective role for an actor.
 *
 * `role` is the role resolved for the resource being acted on (for example the
 * factory-scoped role). An explicit `null` means the actor has no role there and
 * must be denied, so only an *absent* `role` falls back to the actor's team roles.
 */
function effectiveRole(actor: Actor): Role | null {
  return actor.role === undefined ? highestRole(actor.roles) : actor.role;
}

/**
 * A human-only gate needs a real person. An agent key inherits its owner's
 * roles, and in live mode a seeded, demo, or test identity holds roles too;
 * neither is a human acting for themselves. Provenance comes from
 * `users.is_synthetic`, and the non-live demo exception comes from the server's
 * `allowSynthetic` flag, so the decision never depends on a display name or an
 * email pattern.
 */
function isRealHuman(actor: Actor): boolean {
  if (actor.isAgent || actor.actorType === 'AGENT') return false;
  return !actor.isSynthetic || actor.allowSynthetic;
}

/**
 * The only mode that may use synthetic identities at a human-only gate is a
 * demo run with live execution off. `DEMO_MODE` alone is not enough: the
 * default demo database is also the database a live run uses, so a live run
 * must reject every synthetic identity even when `DEMO_MODE=true`.
 */
export function allowsSyntheticActors(mode: { demoMode: boolean; liveMode: boolean }): boolean {
  return mode.demoMode && !mode.liveMode;
}

/** Provenance-only check: agent identities are rejected in every mode. */
export function canHumanAct(actor: Actor): boolean {
  return isRealHuman(actor);
}

export function canMerge(actor: Actor): boolean {
  if (!isRealHuman(actor)) return false;
  return atLeast(effectiveRole(actor), 'FACTORY_USER');
}

export function canApproveSpec(actor: Actor): boolean {
  if (!isRealHuman(actor)) return false;
  return atLeast(effectiveRole(actor), 'FACTORY_USER');
}

/** The capability flags the UI renders from, computed once on the server. */
export function gateCapabilities(actor: Actor): GateCapabilities {
  const human = canHumanAct(actor);
  const role = effectiveRole(actor);
  return {
    approveSpec: canApproveSpec(actor),
    merge: canMerge(actor),
    answer: human && atLeast(role, 'FACTORY_USER'),
    cancel: human && atLeast(role, 'FACTORY_USER'),
  };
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

/**
 * Answering a gate question and cancelling an item are human decisions about the
 * work, not agent actions: an agent API key inherits its owner's roles, so the
 * role check alone would let an agent answer on a human's behalf. A synthetic
 * identity is rejected in live mode for the same reason: it is a fixture, not a
 * person. Demo mode opts in explicitly through the server's `allowSynthetic`.
 */
export function assertHumanActor(actor: Actor, action: string): void {
  if (actor.isAgent || actor.actorType === 'AGENT') {
    throw new AppError('not_authorized', `An agent identity cannot ${action}`, 403);
  }
  if (!canHumanAct(actor)) {
    throw new AppError('not_authorized', `A synthetic identity cannot ${action}`, 403);
  }
}
