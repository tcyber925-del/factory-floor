import { AppError } from '../../../shared/errors';

/**
 * Sort key of a v1 list. Rows are ordered by `createdAt` descending, then `id`
 * descending, so a cursor always names a unique position in that order.
 */
export interface Cursor {
  createdAt: string;
  id: string;
}

export interface CursorRow {
  createdAt: string;
  id: string;
}

export interface ListQuery {
  limit: number;
  cursor: Cursor | null;
}

export interface ListResponse<T> {
  data: T[];
  next_cursor: string | null;
}

const DEFAULT_LIMIT = 50;
const MIN_LIMIT = 1;
const MAX_LIMIT = 100;

function invalidCursor(): AppError {
  return new AppError('invalid_request', 'Invalid cursor', 400);
}

export function encodeCursor(value: Cursor): string {
  return Buffer.from(
    JSON.stringify({ createdAt: value.createdAt, id: value.id }),
    'utf8',
  ).toString('base64url');
}

export function decodeCursor(raw: string): Cursor {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch {
    throw invalidCursor();
  }
  if (typeof parsed !== 'object' || parsed === null) throw invalidCursor();
  const { createdAt, id } = parsed as Record<string, unknown>;
  // A cursor that does not name a real position is rejected rather than
  // ignored: an ignored cursor silently returns the first page forever.
  if (typeof createdAt !== 'string' || createdAt === '' || Number.isNaN(Date.parse(createdAt))) {
    throw invalidCursor();
  }
  if (typeof id !== 'string' || id === '') throw invalidCursor();
  // Canonicalize so a caller cannot paginate on a raw offset string that
  // compares differently from the stored UTC timestamps.
  return { createdAt: new Date(createdAt).toISOString(), id };
}

/**
 * The one ordering every v1 list uses: `createdAt` descending, then `id`
 * descending. The sort and the cursor filter share it so they cannot drift.
 */
export function compareDesc(
  a: { createdAt: string; id: string },
  b: { createdAt: string; id: string },
): number {
  return b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id);
}

/**
 * Drops the rows at or before `cursor` in the `(createdAt, id)` descending
 * order the list routes sort by. A cursor is never ignored.
 */
export function afterCursor<T extends CursorRow>(rows: T[], cursor: Cursor | null): T[] {
  if (!cursor) return rows;
  return rows.filter((row) => compareDesc(row, cursor) > 0);
}

function clampLimit(value: unknown): number {
  if (value === undefined || value === null || value === '') return DEFAULT_LIMIT;
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed)) return DEFAULT_LIMIT;
  return Math.min(MAX_LIMIT, Math.max(MIN_LIMIT, Math.trunc(parsed)));
}

export function parseListQuery(query: unknown): ListQuery {
  const record =
    typeof query === 'object' && query !== null ? (query as Record<string, unknown>) : {};
  const rawCursor = record.cursor;
  // A repeated `?cursor=a&cursor=b` (array) or `?cursor[x]=y` (object) is a
  // malformed cursor, not an absent one; silently returning page 1 hides it.
  if (Object.prototype.hasOwnProperty.call(record, 'cursor') && typeof rawCursor !== 'string') {
    throw invalidCursor();
  }
  return {
    limit: clampLimit(record.limit),
    cursor: typeof rawCursor === 'string' ? decodeCursor(rawCursor) : null,
  };
}

export function listResponse<T extends CursorRow>(rows: T[], limit: number): ListResponse<T> {
  const data = rows.slice(0, limit);
  const hasMore = rows.length > limit;
  const last = data[data.length - 1];
  return {
    data,
    next_cursor: hasMore && last ? encodeCursor({ createdAt: last.createdAt, id: last.id }) : null,
  };
}
