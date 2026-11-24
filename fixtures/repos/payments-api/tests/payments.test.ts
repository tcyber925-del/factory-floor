import { invoiceDate } from '../src/dates.ts';
import { formatCents, parseAmountToCents } from '../src/money.ts';
import { createRefund, createRefundStore } from '../src/refunds.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';

test('parses amounts into integer cents', () => {
  assert.equal(parseAmountToCents('12.34'), 1234);
  assert.equal(parseAmountToCents('5'), 500);
  assert.equal(parseAmountToCents('-1.5'), -150);
  assert.throws(() => parseAmountToCents('1.234'));
});

test('formats cents without floating point drift', () => {
  assert.equal(formatCents(1234), '12.34 USD');
  assert.equal(formatCents(5), '0.05 USD');
  assert.equal(formatCents(-150), '-1.50 USD');
});

test('replays a refund with the same idempotency key', () => {
  const store = createRefundStore();
  let counter = 0;
  const newId = () => `rf_${++counter}`;
  const now = () => new Date('2026-01-01T00:00:00.000Z');
  const first = createRefund(store, { paymentId: 'pay_1', amount: 500, idempotencyKey: 'k1' }, newId, now);
  const second = createRefund(store, { paymentId: 'pay_1', amount: 500, idempotencyKey: 'k1' }, newId, now);
  assert.equal(second.id, first.id);
  assert.equal(counter, 1);
});

test('rejects a non-positive refund', () => {
  const store = createRefundStore();
  assert.throws(() => createRefund(store, { paymentId: 'pay_1', amount: 0 }));
});

test('invoice date uses the UTC calendar day', () => {
  const issued = new Date('2026-03-10T23:30:00.000Z');
  assert.equal(invoiceDate(issued, 'UTC'), '2026-03-10');
});
