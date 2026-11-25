import { describe, expect, it } from 'vitest';
import { validateFilters } from '../../src/core/matcher-schema';

function issuesOf(filters: unknown): string[] {
  const result = validateFilters(filters);
  return result.ok ? [] : result.issues;
}

describe('filter validation: limits', () => {
  it('accepts a normal filter tree', () => {
    expect(validateFilters({ repo: { in: ['a'] }, state: ['open'] }).ok).toBe(true);
  });

  it('accepts an empty tree', () => {
    expect(validateFilters({}).ok).toBe(true);
  });

  it('rejects nesting deeper than 10 levels', () => {
    let deep: Record<string, unknown> = { leaf: { in: ['x'] } };
    for (let i = 0; i < 11; i += 1) deep = { a: deep };
    expect(issuesOf(deep).join(' ')).toMatch(/depth/i);
  });

  it('accepts nesting at exactly 10 levels', () => {
    let deep: Record<string, unknown> = { leaf: { in: ['x'] } };
    for (let i = 0; i < 9; i += 1) deep = { a: deep };
    expect(validateFilters(deep).ok).toBe(true);
  });

  it('rejects more than 64 leaf fields', () => {
    const filters: Record<string, unknown> = {};
    for (let i = 0; i < 65; i += 1) filters[`f${i}`] = { in: ['x'] };
    expect(issuesOf(filters).join(' ')).toMatch(/64|leaf/i);
  });

  it('accepts exactly 64 leaf fields', () => {
    const filters: Record<string, unknown> = {};
    for (let i = 0; i < 64; i += 1) filters[`f${i}`] = { in: ['x'] };
    expect(validateFilters(filters).ok).toBe(true);
  });

  it('rejects more than 32 values in one set', () => {
    const values = Array.from({ length: 33 }, (_, i) => `v${i}`);
    expect(issuesOf({ repo: { in: values } }).join(' ')).toMatch(/32|values/i);
  });

  it('accepts exactly 32 values in one set', () => {
    const values = Array.from({ length: 32 }, (_, i) => `v${i}`);
    expect(validateFilters({ repo: { in: values } }).ok).toBe(true);
  });
});

describe('filter validation: the two rejections', () => {
  it('rejects a value in both in and not_in', () => {
    const issues = issuesOf({ repo: { in: ['a', 'b'], not_in: ['b'] } });
    expect(issues.join(' ')).toMatch(/both in and not_in/i);
  });

  it('accepts disjoint in and not_in', () => {
    expect(validateFilters({ repo: { in: ['a'], not_in: ['b'] } }).ok).toBe(true);
  });

  it('rejects exists:false combined with a non-empty in', () => {
    const issues = issuesOf({ repo: { exists: false, in: ['a'] } });
    expect(issues.join(' ')).toMatch(/exists/i);
  });

  it('accepts exists:false with an empty in', () => {
    expect(validateFilters({ repo: { exists: false, in: [] } }).ok).toBe(true);
  });

  it('treats a non-operator object as a nested field filter', () => {
    // The spec defines exactly two rejections; an object whose keys are not
    // operator keywords is a nested filter, so this must stay valid.
    expect(validateFilters({ repo: { bogus: ['a'] } }).ok).toBe(true);
    expect(validateFilters({ repo: { owner: { in: ['ada'] } } }).ok).toBe(true);
  });

  it('rejects an object mixing an operator with a non-operator key', () => {
    // Left alone this walks as a nested tree, so `in` becomes a field name and
    // the filter silently never matches. Rejecting it surfaces the mistake.
    const mixed = validateFilters({ labels: { in: ['bug'], bogus: ['x'] } });
    expect(mixed.ok).toBe(false);
    expect(mixed.ok === false && mixed.issues.join(' ')).toMatch(/mixes the operator/i);
  });

  it('rejects a non-object filter tree', () => {
    expect(validateFilters('nope').ok).toBe(false);
    expect(validateFilters(null).ok).toBe(false);
    expect(validateFilters([]).ok).toBe(false);
  });
});
