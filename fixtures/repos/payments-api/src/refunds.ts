import type { Cents } from './money.ts';

export interface Refund {
  id: string;
  paymentId: string;
  amount: Cents;
  idempotencyKey: string | null;
  createdAt: string;
}

export interface RefundStore {
  findByKey(paymentId: string, idempotencyKey: string): Refund | undefined;
  insert(refund: Refund): void;
}

export function createRefundStore(): RefundStore {
  const rows: Refund[] = [];
  return {
    findByKey(paymentId, idempotencyKey) {
      return rows.find((row) => row.paymentId === paymentId && row.idempotencyKey === idempotencyKey);
    },
    insert(refund) {
      rows.push(refund);
    },
  };
}

export interface RefundRequest {
  paymentId: string;
  amount: Cents;
  idempotencyKey?: string;
}

/**
 * Creates a refund. A repeated `idempotencyKey` for the same payment replays
 * the original refund instead of charging the customer twice.
 */
export function createRefund(
  store: RefundStore,
  request: RefundRequest,
  newId: () => string = () => `rf_${Date.now()}`,
  now: () => Date = () => new Date(),
): Refund {
  if (request.amount <= 0) throw new Error('refund amount must be positive');
  const key = request.idempotencyKey ?? null;
  if (key !== null) {
    const existing = store.findByKey(request.paymentId, key);
    if (existing) return existing;
  }
  const refund: Refund = {
    id: newId(),
    paymentId: request.paymentId,
    amount: request.amount,
    idempotencyKey: key,
    createdAt: now().toISOString(),
  };
  store.insert(refund);
  return refund;
}
