import { test } from 'node:test';
import assert from 'node:assert/strict';
import { breakpointFor, columnsFor, gridTemplate } from '../src/layout.ts';
import { formatAmount, formatDate, truncate } from '../src/format.ts';

test('maps widths to breakpoints', () => {
  assert.equal(breakpointFor(400), 'mobile');
  assert.equal(breakpointFor(800), 'tablet');
  assert.equal(breakpointFor(1400), 'desktop');
});

test('desktop keeps a three column grid', () => {
  assert.equal(columnsFor('desktop'), 3);
  assert.equal(gridTemplate('desktop'), 'repeat(3, minmax(0, 1fr))');
});

test('mobile collapses to one column', () => {
  assert.equal(columnsFor('mobile'), 1);
});

test('formats amounts and dates for display', () => {
  assert.equal(formatAmount(1234), '12.34');
  assert.equal(formatDate('2026-03-10T23:30:00.000Z'), '2026-03-10');
});

test('truncates long values with an ellipsis', () => {
  assert.equal(truncate('abcdef', 4), 'abc…');
  assert.equal(truncate('abc', 4), 'abc');
});
