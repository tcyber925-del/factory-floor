import { describe, expect, it } from 'vitest';
import { matchesFilters } from '../../src/core/matcher';

describe('matcher: §11.3 operator semantics', () => {
  it('matches an exact scalar in a plain array', () => {
    expect(matchesFilters({ repo: ['a', 'b'] }, { repo: 'b' })).toBe(true);
    expect(matchesFilters({ repo: ['a', 'b'] }, { repo: 'c' })).toBe(false);
  });

  it('treats a plain array as shorthand for in', () => {
    expect(matchesFilters({ repo: ['a', 'b'] }, { repo: 'a' })).toBe(
      matchesFilters({ repo: { in: ['a', 'b'] } }, { repo: 'a' }),
    );
  });

  it('in matches any listed value', () => {
    expect(matchesFilters({ repo: { in: ['a', 'b'] } }, { repo: 'b' })).toBe(true);
  });

  it('not_in excludes any listed value', () => {
    expect(matchesFilters({ repo: { not_in: ['a'] } }, { repo: 'a' })).toBe(false);
    expect(matchesFilters({ repo: { not_in: ['a'] } }, { repo: 'b' })).toBe(true);
  });

  it('honours exists true and false', () => {
    expect(matchesFilters({ labels: { exists: true } }, { labels: ['x'] })).toBe(true);
    expect(matchesFilters({ labels: { exists: true } }, {})).toBe(false);
    expect(matchesFilters({ labels: { exists: false } }, {})).toBe(true);
    expect(matchesFilters({ labels: { exists: false } }, { labels: ['x'] })).toBe(false);
  });
});

describe('matcher: counter-intuitive rules', () => {
  it('fails in on a missing key', () => {
    expect(matchesFilters({ repo: { in: ['a'] } }, {})).toBe(false);
  });

  it('passes not_in on a missing key', () => {
    expect(matchesFilters({ repo: { not_in: ['a'] } }, {})).toBe(true);
  });

  it('ands operators on the same field', () => {
    expect(matchesFilters({ repo: { in: ['a'], not_in: ['a'] } }, { repo: 'a' })).toBe(false);
    expect(matchesFilters({ repo: { in: ['a'], not_in: ['b'] } }, { repo: 'a' })).toBe(true);
  });

  it('does not restrict on an empty optional list', () => {
    expect(matchesFilters({ repo: { in: [] } }, { repo: 'anything' })).toBe(true);
    expect(matchesFilters({ repo: { not_in: [] } }, { repo: 'anything' })).toBe(true);
    expect(matchesFilters({ repo: { in: [] } }, {})).toBe(true);
  });

  it('matches an array payload if any element matches', () => {
    expect(matchesFilters({ labels: { in: ['bug'] } }, { labels: ['ui', 'bug'] })).toBe(true);
    expect(matchesFilters({ labels: { in: ['bug'] } }, { labels: ['ui', 'docs'] })).toBe(false);
  });

  it('matches arrays of objects if any element matches', () => {
    expect(
      matchesFilters(
        { commits: { author: { in: ['ada'] } } },
        { commits: [{ author: 'bob' }, { author: 'ada' }] },
      ),
    ).toBe(true);
    expect(
      matchesFilters(
        { commits: { author: { in: ['ada'] } } },
        { commits: [{ author: 'bob' }, { author: 'eve' }] },
      ),
    ).toBe(false);
  });

  it('matches nested objects', () => {
    expect(matchesFilters({ pr: { author: { in: ['ada'] } } }, { pr: { author: 'ada' } })).toBe(
      true,
    );
    expect(matchesFilters({ pr: { author: { in: ['ada'] } } }, { pr: { author: 'bob' } })).toBe(
      false,
    );
  });

  it('treats an empty filter tree as matching everything', () => {
    expect(matchesFilters({}, { repo: 'anything' })).toBe(true);
  });

  it('ands sibling fields', () => {
    const filters = { repo: { in: ['a'] }, branch: { in: ['main'] } };
    expect(matchesFilters(filters, { repo: 'a', branch: 'main' })).toBe(true);
    expect(matchesFilters(filters, { repo: 'a', branch: 'dev' })).toBe(false);
  });

  it('does not treat an operator-only object as a nested field', () => {
    // `in` is an operator keyword, not a payload key named "in".
    expect(matchesFilters({ state: { in: ['open'] } }, { state: 'open' })).toBe(true);
  });

  it('matches a numeric payload value against a listed number', () => {
    expect(matchesFilters({ count: { in: [3] } }, { count: 3 })).toBe(true);
    expect(matchesFilters({ count: { in: [3] } }, { count: '3' })).toBe(false);
  });

  it('matches a boolean payload value', () => {
    expect(matchesFilters({ draft: { in: [true] } }, { draft: true })).toBe(true);
    expect(matchesFilters({ draft: { in: [true] } }, { draft: false })).toBe(false);
  });

  it('rejects a null payload value for in but allows it for not_in', () => {
    expect(matchesFilters({ repo: { in: ['a'] } }, { repo: null })).toBe(false);
    expect(matchesFilters({ repo: { not_in: ['a'] } }, { repo: null })).toBe(true);
  });
});
