import { describe, expect, it } from 'vitest';
import {
  allowsSyntheticActors,
  assertCanApproveSpec,
  assertCanMerge,
  assertHumanActor,
  canApproveSpec,
  canMerge,
  gateCapabilities,
  resolveRole,
} from '../../src/core/rbac';
import { AppError } from '../../src/shared/errors';
import type { Role } from '../../src/shared/types';

const human = {
  isAgent: false,
  actorType: 'USER' as const,
  isSynthetic: false,
  allowSynthetic: false,
  roles: [] as Role[],
};
const synthetic = { ...human, isSynthetic: true };
const demoSynthetic = { ...synthetic, allowSynthetic: true };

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
      allowSynthetic: false,
      roles: ['ADMIN' as const],
    };
    expect(canMerge(agent)).toBe(false);
    expect(canApproveSpec(agent)).toBe(false);
    expect(() => assertCanMerge(agent, 'ADMIN')).toThrow(AppError);
    expect(() => assertCanApproveSpec(agent, 'ADMIN')).toThrow(AppError);
    // Demo mode never weakens the agent prohibition.
    const agentInDemo = { ...agent, allowSynthetic: true };
    expect(canMerge(agentInDemo)).toBe(false);
    expect(canApproveSpec(agentInDemo)).toBe(false);
    expect(() => assertHumanActor(agentInDemo, 'cancel a work item')).toThrow(AppError);
  });

  it('never allows a synthetic identity to satisfy a human-only gate in live mode', () => {
    expect(canMerge({ ...synthetic, role: 'ADMIN' })).toBe(false);
    expect(canApproveSpec({ ...synthetic, role: 'ADMIN' })).toBe(false);
    expect(() => assertCanMerge(synthetic, 'ADMIN')).toThrow(AppError);
    expect(() => assertCanApproveSpec(synthetic, 'ADMIN')).toThrow(AppError);
    expect(() => assertHumanActor(synthetic, 'cancel a work item')).toThrow(AppError);
  });

  it('allows a synthetic identity only in non-live demo mode', () => {
    expect(canMerge({ ...demoSynthetic, role: 'ADMIN' })).toBe(true);
    expect(canApproveSpec({ ...demoSynthetic, role: 'FACTORY_USER' })).toBe(true);
    expect(() => assertHumanActor(demoSynthetic, 'cancel a work item')).not.toThrow();
    expect(gateCapabilities({ ...demoSynthetic, role: 'ADMIN' })).toEqual({
      approveSpec: true,
      merge: true,
      answer: true,
      cancel: true,
    });
  });

  it('keys the synthetic exception off both demo mode and live mode', () => {
    expect(allowsSyntheticActors({ demoMode: true, liveMode: false })).toBe(true);
    expect(allowsSyntheticActors({ demoMode: true, liveMode: true })).toBe(false);
    expect(allowsSyntheticActors({ demoMode: false, liveMode: false })).toBe(false);
    expect(allowsSyntheticActors({ demoMode: false, liveMode: true })).toBe(false);
  });

  it('computes no gate capabilities for a viewer or a live-mode synthetic user', () => {
    const none = { approveSpec: false, merge: false, answer: false, cancel: false };
    expect(gateCapabilities({ ...human, role: 'VIEWER' })).toEqual(none);
    expect(gateCapabilities({ ...synthetic, role: 'ADMIN' })).toEqual(none);
    expect(gateCapabilities({ ...demoSynthetic, role: 'VIEWER' })).toEqual(none);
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
