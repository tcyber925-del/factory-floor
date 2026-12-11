import { describe, expect, it } from 'vitest';
import {
  assertCanApproveSpec,
  assertCanMerge,
  assertHumanActor,
  canApproveSpec,
  canMerge,
  resolveRole,
} from '../../src/core/rbac';
import { AppError } from '../../src/shared/errors';
import type { Role } from '../../src/shared/types';

const human = { isAgent: false, actorType: 'USER' as const, isSynthetic: false, roles: [] as Role[] };
const synthetic = { ...human, isSynthetic: true };

describe('rbac', () => {
  it('prefers a factory role over a team role', () => {
    expect(resolveRole({ teamRole: 'EDITOR', factoryRole: 'VIEWER' })).toBe('VIEWER');
    expect(resolveRole({ teamRole: 'VIEWER', factoryRole: 'EDITOR' })).toBe('EDITOR');
  });

  it('uses the team role when no factory override exists', () => {
    expect(resolveRole({ teamRole: 'FACTORY_USER' })).toBe('FACTORY_USER');
    expect(resolveRole({})).toBeNull();
  });

  it('never allows agents to merge or approve specs', () => {
    const agent = {
      isAgent: true,
      actorType: 'AGENT' as const,
      isSynthetic: false,
      roles: ['ADMIN' as const],
    };
    expect(canMerge(agent)).toBe(false);
    expect(canApproveSpec(agent)).toBe(false);
    expect(() => assertCanMerge(agent, 'ADMIN')).toThrow(AppError);
    expect(() => assertCanApproveSpec(agent, 'ADMIN')).toThrow(AppError);
  });

  it('never allows a synthetic identity to satisfy a human-only gate', () => {
    expect(canMerge({ ...synthetic, role: 'ADMIN' })).toBe(false);
    expect(canApproveSpec({ ...synthetic, role: 'ADMIN' })).toBe(false);
    expect(() => assertCanMerge(synthetic, 'ADMIN')).toThrow(AppError);
    expect(() => assertCanApproveSpec(synthetic, 'ADMIN')).toThrow(AppError);
    expect(() => assertHumanActor(synthetic, 'cancel a work item')).toThrow(AppError);
  });

  it('allows a real human with the required role through every human-only gate', () => {
    expect(canMerge({ ...human, role: 'ADMIN' })).toBe(true);
    expect(canApproveSpec({ ...human, role: 'ADMIN' })).toBe(true);
    expect(() => assertCanMerge(human, 'ADMIN')).not.toThrow();
    expect(() => assertCanApproveSpec(human, 'ADMIN')).not.toThrow();
    expect(() => assertHumanActor(human, 'cancel a work item')).not.toThrow();
  });

  it('requires at least Factory user for merge and spec approval', () => {
    expect(canMerge({ ...human, role: 'VIEWER' })).toBe(false);
    expect(canApproveSpec({ ...human, role: 'VIEWER' })).toBe(false);
    expect(canMerge({ ...human, role: 'FACTORY_USER' })).toBe(true);
    expect(canApproveSpec({ ...human, role: 'EDITOR' })).toBe(true);
  });

  it('treats an explicitly null role as no access', () => {
    expect(canMerge({ ...human, role: null })).toBe(false);
    expect(canApproveSpec({ ...human, role: null })).toBe(false);
    expect(() => assertCanMerge(human, null)).toThrow(AppError);
    expect(() => assertCanApproveSpec(human, null)).toThrow(AppError);
  });

  it('does not fall back to team roles when the resolved role is null', () => {
    const admin = { ...human, roles: ['ADMIN' as const] };
    expect(canMerge({ ...admin, role: null })).toBe(false);
    expect(canApproveSpec({ ...admin, role: null })).toBe(false);
    expect(() => assertCanMerge(admin, null)).toThrow(AppError);
    expect(() => assertCanApproveSpec(admin, null)).toThrow(AppError);
  });
});
