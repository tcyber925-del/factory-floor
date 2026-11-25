/**
 * Pure §11.3 filter evaluation.
 *
 * No database, clock, network, or randomness: matching decides only whether a
 * run starts, never what it may read.
 */

export type FilterScalar = string | number | boolean | null;
export type FilterValue =
  | FilterScalar[]
  | {
      in?: FilterScalar[];
      not_in?: FilterScalar[];
      exists?: boolean;
      contains?: string[];
    };
export interface FilterTree {
  [field: string]: FilterValue | FilterTree;
}

const OPERATOR_KEYS = new Set(['in', 'not_in', 'exists', 'contains']);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isOperatorObject(value: Record<string, unknown>): boolean {
  const keys = Object.keys(value);
  return keys.length > 0 && keys.every((key) => OPERATOR_KEYS.has(key));
}

function equals(a: unknown, b: unknown): boolean {
  // Strict identity: '3' must not match 3, and true must not match 1.
  return a === b;
}

/** `in` matches any listed value; an empty list never restricts. */
function matchesIn(payload: unknown, values: FilterScalar[]): boolean {
  if (values.length === 0) return true;
  if (Array.isArray(payload)) return payload.some((item) => values.some((v) => equals(item, v)));
  return values.some((v) => equals(payload, v));
}

/** `not_in` excludes any listed value; an empty list never restricts. */
function matchesNotIn(payload: unknown, values: FilterScalar[]): boolean {
  if (values.length === 0) return true;
  if (Array.isArray(payload)) return !payload.some((item) => values.some((v) => equals(item, v)));
  return !values.some((v) => equals(payload, v));
}

/** `contains` matches a string holding ANY keyword as a case-sensitive substring. */
function matchesContains(payload: unknown, keywords: string[]): boolean {
  if (keywords.length === 0) return true;
  if (typeof payload !== 'string') return false;
  return keywords.some((keyword) => payload.includes(keyword));
}

function evaluateOperators(operators: Record<string, unknown>, payload: unknown): boolean {
  if (operators.exists !== undefined) {
    const present = payload !== undefined;
    if (present !== operators.exists) return false;
  }

  // An empty list never restricts, even when the key is absent: there is no
  // set to be absent from. This takes precedence over "missing keys fail in".
  if (operators.in !== undefined) {
    const values = operators.in as FilterScalar[];
    if (values.length > 0) {
      if (payload === undefined) return false;
      if (!matchesIn(payload, values)) return false;
    }
  }
  if (operators.not_in !== undefined) {
    if (!matchesNotIn(payload, operators.not_in as FilterScalar[])) return false;
  }
  if (operators.contains !== undefined) {
    const keywords = operators.contains as string[];
    if (keywords.length > 0) {
      if (payload === undefined) return false;
      if (!matchesContains(payload, keywords)) return false;
    }
  }

  return true;
}

function evaluateField(filter: FilterValue | FilterTree, payload: unknown): boolean {
  // The schema allows a per-field `null` to impose nothing.
  if (filter === null) return true;
  if (Array.isArray(filter)) return matchesIn(payload, filter);
  if (isOperatorObject(filter)) return evaluateOperators(filter, payload);

  // A nested filter tree: arrays match if any element matches.
  if (Array.isArray(payload)) {
    return payload.some((item) => evaluateTree(filter as FilterTree, item));
  }
  if (!isPlainObject(payload)) {
    // A missing or non-object payload cannot satisfy a nested filter.
    return Object.keys(filter).length === 0;
  }
  return evaluateTree(filter as FilterTree, payload);
}

function evaluateTree(filters: FilterTree, payload: unknown): boolean {
  if (!isPlainObject(payload)) return Object.keys(filters).length === 0;

  return Object.entries(filters).every(([field, filter]) =>
    evaluateField(filter as FilterValue | FilterTree, payload[field]),
  );
}

export function matchesFilters(filters: FilterTree, payload: unknown): boolean {
  return evaluateTree(filters, payload);
}
