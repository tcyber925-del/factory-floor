import { describe, expect, it } from 'vitest';
import {
  assertCanApproveSpec,
  assertCanMerge,
  canApproveSpec,
  canMerge,
  resolveRole,
} from '../../src/core/rbac';
import { AppError } from '../../src/shared/errors';
import type { Role } from '../../src/shared/types';

const human = { isAgent: false, actorType: 'USER' as const, roles: [] as Role[] };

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
    const agent = { isAgent: true, actorType: 'AGENT' as const, roles: ['ADMIN' as const] };
    expect(canMerge(agent)).toBe(false);
    expect(canApproveSpec(agent)).toBe(false);
    expect(() => assertCanMerge(agent, 'ADMIN')).toThrow(AppError);
    expect(() => assertCanApproveSpec(agent, 'ADMIN')).toThrow(AppError);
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
