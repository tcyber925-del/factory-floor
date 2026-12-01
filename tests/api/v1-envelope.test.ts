import { describe, expect, it } from 'vitest';
import {
  afterCursor,
  compareDesc,
  decodeCursor,
  encodeCursor,
  listResponse,
  parseListQuery,
} from '../../src/server/routes/v1/envelope';
import { AppError } from '../../src/shared/errors';

describe('v1 envelope', () => {
  it('round-trips a cursor through an opaque string', () => {
    const cursor = { createdAt: '2026-01-01T00:00:00.000Z', id: 'run_01ABC' };
    const encoded = encodeCursor(cursor);
    expect(encoded).not.toContain('{');
    expect(decodeCursor(encoded)).toEqual(cursor);
  });

  it('rejects a malformed cursor with invalid_request', () => {
    let thrown: unknown;
    try {
      decodeCursor('not-a-cursor');
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(AppError);
    expect((thrown as AppError).code).toBe('invalid_request');
    expect((thrown as AppError).statusCode).toBe(400);
  });

  it('rejects a tampered cursor whose payload has the wrong shape', () => {
    const tampered = Buffer.from(JSON.stringify({ createdAt: 42, id: null })).toString('base64url');
    expect(() => decodeCursor(tampered)).toThrow(AppError);
    const notADate = Buffer.from(JSON.stringify({ createdAt: 'yesterday', id: 'x' })).toString(
      'base64url',
    );
    expect(() => decodeCursor(notADate)).toThrow(AppError);
  });

  it('defaults limit to 50 and clamps it to 1..100', () => {
    expect(parseListQuery({}).limit).toBe(50);
    expect(parseListQuery({ limit: '500' }).limit).toBe(100);
    expect(parseListQuery({ limit: '0' }).limit).toBe(1);
    expect(parseListQuery({ limit: '7' }).limit).toBe(7);
    expect(parseListQuery({ limit: 'not-a-number' }).limit).toBe(50);
  });

  it('returns exactly limit rows and a cursor only when more rows remain', () => {
    const rows = [
      { id: 'c', createdAt: '2026-01-03T00:00:00.000Z' },
      { id: 'b', createdAt: '2026-01-02T00:00:00.000Z' },
      { id: 'a', createdAt: '2026-01-01T00:00:00.000Z' },
    ];

    const page = listResponse(rows, 2);
    expect(page.data).toHaveLength(2);
    expect(page.next_cursor).not.toBeNull();
    if (page.next_cursor === null) throw new Error('expected a next_cursor');
    expect(decodeCursor(page.next_cursor)).toEqual({
      createdAt: '2026-01-02T00:00:00.000Z',
      id: 'b',
    });

    const whole = listResponse(rows, 3);
    expect(whole.data).toHaveLength(3);
    expect(whole.next_cursor).toBeNull();
  });

  it('rejects a present-but-non-string cursor and an empty one', () => {
    expect(() => parseListQuery({ cursor: ['a', 'b'] })).toThrow(AppError);
    expect(() => parseListQuery({ cursor: { 0: 'x' } })).toThrow(AppError);
    // An empty value is a client bug, not "page 1": a cursor has no default.
    expect(() => parseListQuery({ cursor: '' })).toThrow(AppError);
    expect(parseListQuery({}).cursor).toBeNull();
  });

  it('canonicalizes a cursor timestamp so an offset cannot paginate wrongly', () => {
    const decoded = decodeCursor(
      encodeCursor({ createdAt: '2026-01-01T00:00:00+00:00', id: 'x' }),
    );
    expect(decoded.createdAt).toBe('2026-01-01T00:00:00.000Z');
  });

  it('orders rows with compareDesc by createdAt then id, both descending', () => {
    const rows = [
      { id: 'a', createdAt: '2026-01-01T00:00:00.000Z' },
      { id: 'b', createdAt: '2026-01-02T00:00:00.000Z' },
      { id: 'c', createdAt: '2026-01-02T00:00:00.000Z' },
    ];
    expect([...rows].sort(compareDesc).map((row) => row.id)).toEqual(['c', 'b', 'a']);
  });

  it('drops the rows at or before the cursor and keeps everything without one', () => {
    const rows = [
      { id: 'c', createdAt: '2026-01-03T00:00:00.000Z' },
      { id: 'b', createdAt: '2026-01-02T00:00:00.000Z' },
      { id: 'a', createdAt: '2026-01-01T00:00:00.000Z' },
    ];
    expect(afterCursor(rows, null)).toEqual(rows);
    expect(
      afterCursor(rows, { createdAt: '2026-01-02T00:00:00.000Z', id: 'b' }).map((row) => row.id),
    ).toEqual(['a']);
    expect(
      afterCursor(rows, { createdAt: '2026-01-03T00:00:00.000Z', id: 'c' }).map((row) => row.id),
    ).toEqual(['b', 'a']);
  });
});
