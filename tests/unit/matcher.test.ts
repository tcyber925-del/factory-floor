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

describe('matcher: contains operator (payload patterns)', () => {
  it('matches when the string holds any keyword as a substring', () => {
    expect(matchesFilters({ body: { contains: ['fatal'] } }, { body: 'FATAL: boom' })).toBe(
      false,
    );
    expect(matchesFilters({ body: { contains: ['fatal'] } }, { body: 'a fatal error' })).toBe(
      true,
    );
    expect(matchesFilters({ body: { contains: ['oops', 'boom'] } }, { body: 'boom' })).toBe(true);
  });

  it('is case-sensitive', () => {
    expect(matchesFilters({ body: { contains: ['Fatal'] } }, { body: 'fatal' })).toBe(false);
  });

  it('fails contains on a missing key and on a non-string', () => {
    expect(matchesFilters({ body: { contains: ['x'] } }, {})).toBe(false);
    expect(matchesFilters({ body: { contains: ['x'] } }, { body: 42 })).toBe(false);
  });

  it('does not restrict on an empty contains list', () => {
    expect(matchesFilters({ body: { contains: [] } }, { body: 'anything' })).toBe(true);
    expect(matchesFilters({ body: { contains: [] } }, {})).toBe(true);
  });

  it('ands contains with in on the same field', () => {
    const filters = { body: { in: ['a fatal error'], contains: ['fatal'] } };
    expect(matchesFilters(filters, { body: 'a fatal error' })).toBe(true);
    expect(matchesFilters(filters, { body: 'a warning' })).toBe(false);
  });

  it('matches nested payload patterns with contains', () => {
    const filters = { event: { message: { contains: ['timeout'] } } };
    expect(matchesFilters(filters, { event: { message: 'read timeout' } })).toBe(true);
    expect(matchesFilters(filters, { event: { message: 'ok' } })).toBe(false);
  });
});

describe('matcher: null values in sets', () => {
  it('matches an explicit null in the payload', () => {
    expect(matchesFilters({ assignee: { in: [null] } }, { assignee: null })).toBe(true);
  });

  it('does not match a null against a string set', () => {
    expect(matchesFilters({ assignee: { in: ['ada'] } }, { assignee: null })).toBe(false);
  });
});

describe('matcher: a null field imposes nothing', () => {
  // The vendored automation schema allows a per-field null. Before this was
  // handled, Object.keys(null) threw and the whole event failed to enqueue.
  it('treats a null field as no constraint', () => {
    expect(matchesFilters({ repo: null } as never, { repo: 'ada/warp' })).toBe(true);
    expect(matchesFilters({ repo: null } as never, {})).toBe(true);
  });

  it('still applies the sibling fields of a null field', () => {
    const filters = { repo: null, state: { in: ['open'] } } as never;
    expect(matchesFilters(filters, { repo: 'ada/warp', state: 'open' })).toBe(true);
    expect(matchesFilters(filters, { repo: 'ada/warp', state: 'closed' })).toBe(false);
  });

  it('does not throw on a null inside a nested tree', () => {
    expect(() => matchesFilters({ a: { b: null } } as never, { a: { b: 1 } })).not.toThrow();
    expect(matchesFilters({ a: { b: null } } as never, { a: { b: 1 } })).toBe(true);
  });
});
