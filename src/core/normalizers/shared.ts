/**
 * Shared helpers for provider normalizers.
 *
 * A normalizer maps a raw provider payload onto the filter-field names the
 * authoritative schema declares (schemas/warp/v1alpha1/automation.schema.json).
 * Field names are the contract with the matcher: emitting `repository` where
 * the matcher reads `repos` makes an automation silently never fire.
 */

export type Fields = Record<string, unknown>;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Reads a nested path, returning undefined when any hop is missing. */
export function at(source: unknown, ...path: string[]): unknown {
  let current: unknown = source;
  for (const key of path) {
    if (!isRecord(current)) return undefined;
    current = current[key];
  }
  return current;
}

export function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/** Collects a value that may be a single item or an array. */
export function list(value: unknown): unknown[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

export function strings(value: unknown): string[] {
  return list(value)
    .map((item) => str(item))
    .filter((item): item is string => item !== undefined);
}

/** Maps a collection to one field of each element, e.g. labels to their names. */
export function pluck(value: unknown, key: string): string[] {
  return strings(list(value).map((item) => (isRecord(item) ? item[key] : undefined)));
}

/** Drops undefined and empty-array fields so `keysOf(fields)` is meaningful. */
export function compact(fields: Fields): Fields {
  const out: Fields = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    if (Array.isArray(value) && value.length === 0) continue;
    out[key] = value;
  }
  return out;
}

/** Strips a refs/heads/ or refs/tags/ prefix from a git ref. */
export function branchFromRef(ref: unknown): string | undefined {
  const value = str(ref);
  if (value === undefined) return undefined;
  return value.replace(/^refs\/heads\//, '').replace(/^refs\/tags\//, '');
}


/**
 * Splits free text into words for `keywords`. The schema types `keywords` as a
 * stringMatcher, and `in` compares whole values, so a normalizer that emits the
 * raw sentence only ever matches a filter that repeats that exact sentence.
 */
export function keywordsFrom(...texts: (string | undefined)[]): string[] {
  return texts
    .filter((text): text is string => text !== undefined)
    .flatMap((text) => text.split(/[^A-Za-z0-9_-]+/))
    .filter((word) => word.length > 0);
}
