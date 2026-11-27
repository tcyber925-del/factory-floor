import type { FilterTree } from './matcher';

/**
 * §11.3 limits: 10 levels of nesting, 64 leaf fields, 32 values per set.
 * These bound the work a single matcher evaluation can do on an
 * attacker-supplied filter tree.
 */
export const MAX_DEPTH = 10;
export const MAX_LEAF_FIELDS = 64;
export const MAX_VALUES_PER_SET = 32;

const OPERATOR_KEYS = new Set(['in', 'not_in', 'exists', 'contains']);

export type ValidationResult = { ok: true } | { ok: false; issues: string[] };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isOperatorObject(value: Record<string, unknown>): boolean {
  const keys = Object.keys(value);
  return keys.length > 0 && keys.every((key) => OPERATOR_KEYS.has(key));
}

function isScalar(value: unknown): value is string | number | boolean | null {
  // The authoritative automation schema allows null inside in/not_in sets.
  return (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  );
}

interface WalkState {
  leaves: number;
  issues: string[];
}

function checkSet(values: unknown, path: string, state: WalkState): void {
  if (!Array.isArray(values)) {
    state.issues.push(`${path} must be an array of values`);
    return;
  }
  if (values.length > MAX_VALUES_PER_SET) {
    state.issues.push(
      `${path} has ${values.length} values, exceeding the ${MAX_VALUES_PER_SET}-value limit`,
    );
  }
  for (const value of values) {
    if (!isScalar(value)) {
      state.issues.push(`${path} contains a non-scalar value`);
      return;
    }
  }
}

function checkOperators(operators: Record<string, unknown>, path: string, state: WalkState): void {
  for (const key of Object.keys(operators)) {
    if (!OPERATOR_KEYS.has(key)) {
      state.issues.push(`${path} uses the unknown operator "${key}"`);
    }
  }

  if (operators.in !== undefined) checkSet(operators.in, `${path}.in`, state);
  if (operators.not_in !== undefined) checkSet(operators.not_in, `${path}.not_in`, state);
  if (operators.contains !== undefined) {
    checkSet(operators.contains, `${path}.contains`, state);
    if (Array.isArray(operators.contains)) {
      for (const keyword of operators.contains) {
        if (typeof keyword !== 'string' || keyword.length === 0) {
          state.issues.push(`${path}.contains must hold non-empty strings`);
          break;
        }
      }
    }
  }
  if (operators.exists !== undefined && typeof operators.exists !== 'boolean') {
    state.issues.push(`${path}.exists must be a boolean`);
  }

  const inValues = Array.isArray(operators.in) ? operators.in : [];
  const notInValues = Array.isArray(operators.not_in) ? operators.not_in : [];

  const both = inValues.filter((value) => notInValues.includes(value));
  if (both.length > 0) {
    state.issues.push(
      `${path} lists ${both.map((v) => JSON.stringify(v)).join(', ')} in both in and not_in`,
    );
  }

  if (operators.exists === false && inValues.length > 0) {
    state.issues.push(`${path} combines exists:false with a non-empty in`);
  }
}

function walk(node: unknown, path: string, depth: number, state: WalkState): void {
  // A per-field `null` imposes nothing and contributes no leaves. The root is
  // not a field, so a top-level null is still an invalid filter tree.
  if (node === null && depth > 0) return;
  if (depth > MAX_DEPTH) {
    state.issues.push(`${path} exceeds the maximum filter depth of ${MAX_DEPTH}`);
    return;
  }
  if (!isPlainObject(node)) {
    state.issues.push(`${path} must be an object`);
    return;
  }
  if (isOperatorObject(node)) {
    state.leaves += 1;
    checkOperators(node, path, state);
    return;
  }

  // An object mixing an operator with another key is not a valid operator set
  // and not a nested tree either: walking it as a tree would treat `in` as a
  // field name and quietly never match. Reject it instead.
  const mixed = Object.keys(node).filter((key) => OPERATOR_KEYS.has(key));
  if (mixed.length > 0) {
    const others = Object.keys(node).filter((key) => !OPERATOR_KEYS.has(key));
    state.issues.push(
      `${path} mixes the operator ${mixed.map((k) => `"${k}"`).join(', ')} with the non-operator key ${others.map((k) => `"${k}"`).join(', ')}`,
    );
    return;
  }

  const entries = Object.entries(node);
  if (entries.length === 0) return;

  for (const [field, value] of entries) {
    const childPath = `${path}.${field}`;
    if (Array.isArray(value)) {
      state.leaves += 1;
      checkSet(value, childPath, state);
      continue;
    }
    walk(value, childPath, depth + 1, state);
  }
}

export function validateFilters(filters: unknown): ValidationResult {
  const state: WalkState = { leaves: 0, issues: [] };
  walk(filters, '$', 0, state);

  if (state.leaves > MAX_LEAF_FIELDS) {
    state.issues.push(
      `filter tree has ${state.leaves} leaf fields, exceeding the ${MAX_LEAF_FIELDS}-field limit`,
    );
  }

  return state.issues.length === 0 ? { ok: true } : { ok: false, issues: state.issues };
}

/** Narrows an already-validated filter tree for the matcher. */
export function asFilterTree(filters: unknown): FilterTree {
  return filters as FilterTree;
}
