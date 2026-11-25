import { and, desc, eq } from 'drizzle-orm';
import type { Db } from '../db/client';
import { webhookDeliveries } from '../db/schema';
import { newId, uuid } from './ids';

const MICRO = 1_000_000;

interface Bucket {
  /** Remaining tokens in micro-units, so refill arithmetic stays exact. */
  tokensMicro: number;
  updatedAt: number;
}

/**
 * §11.5: 60 deliveries per minute per webhook, as an in-memory token bucket.
 * This is deliberately not `createRateLimiter` — that helper is a fixed
 * window, which lets a caller burst 2x the limit across a window boundary.
 *
 * Tokens are held as integer micro-units rather than floats: with floats, two
 * half-token refills sum to 0.9999999999999999, so the bucket appears empty at
 * exactly the boundary where it should have refilled.
 */
export class TokenBucket {
  readonly #capacityMicro: number;
  readonly #refillPerMinute: number;
  readonly #buckets = new Map<string, Bucket>();

  constructor(options: { capacity: number; refillPerMinute: number }) {
    this.#capacityMicro = options.capacity * MICRO;
    this.#refillPerMinute = options.refillPerMinute;
  }

  take(
    nowMs: number,
    key = 'default',
  ): { allowed: true } | { allowed: false; retryAfterSeconds: number } {
    const existing = this.#buckets.get(key) ?? {
      tokensMicro: this.#capacityMicro,
      updatedAt: nowMs,
    };

    const elapsed = Math.max(0, nowMs - existing.updatedAt);
    const refilledMicro = Math.floor((elapsed * this.#refillPerMinute * MICRO) / 60_000);

    const tokensMicro = Math.min(this.#capacityMicro, existing.tokensMicro + refilledMicro);

    if (tokensMicro >= MICRO) {
      this.#buckets.set(key, { tokensMicro: tokensMicro - MICRO, updatedAt: nowMs });
      return { allowed: true };
    }

    this.#buckets.set(key, { tokensMicro, updatedAt: nowMs });
    const msUntilOneToken = ((MICRO - tokensMicro) * 60_000) / (this.#refillPerMinute * MICRO);
    return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(msUntilOneToken / 1000)) };
  }
}

/** One bucket per endpoint, so one noisy sender cannot starve the others. */
export function createWebhookRateLimiter(): TokenBucket {
  return new TokenBucket({ capacity: 60, refillPerMinute: 60 });
}

export type DeliveryOutcome =
  | 'ACCEPTED'
  | 'UNAUTHORIZED'
  | 'INVALID_JSON'
  | 'NOT_FOUND'
  | 'TOO_LARGE'
  | 'RATE_LIMITED'
  | 'DUPLICATE';

export interface RecordDeliveryInput {
  endpointId: string;
  deliveryId: string;
  outcome: DeliveryOutcome;
  payload: string;
  receivedAt: string;
}

/** True when this delivery id was already accepted for the endpoint. */
export function isDuplicateDelivery(db: Db, endpointId: string, deliveryId: string): boolean {
  return (
    db
      .select({ id: webhookDeliveries.id })
      .from(webhookDeliveries)
      .where(
        and(
          eq(webhookDeliveries.endpointId, endpointId),
          eq(webhookDeliveries.deliveryId, deliveryId),
          eq(webhookDeliveries.outcome, 'ACCEPTED'),
        ),
      )
      .get() !== undefined
  );
}

/** §11.5: an accepted delivery keeps its payload; a rejected one keeps metadata only. */
export function recordDelivery(
  db: Db,
  input: RecordDeliveryInput,
): { inserted: boolean; duplicate: boolean } {
  // Only an accepted delivery claims a delivery id. A rejected one must not,
  // or an unauthenticated caller could pre-insert an id and have the later
  // authentic delivery dropped as a duplicate.
  if (input.outcome === 'ACCEPTED' && isDuplicateDelivery(db, input.endpointId, input.deliveryId)) {
    return { inserted: false, duplicate: true };
  }

  db.insert(webhookDeliveries)
    .values({
      id: newId.webhookDelivery(),
      uid: uuid(),
      endpointId: input.endpointId,
      deliveryId: input.deliveryId,
      outcome: input.outcome,
      payload: input.outcome === 'ACCEPTED' ? input.payload : null,
      receivedAt: input.receivedAt,
    })
    .run();

  trimDeliveries(db, input.endpointId);
  return { inserted: true, duplicate: false };
}

const RETAINED_DELIVERIES = 100;

function trimDeliveries(db: Db, endpointId: string): void {
  const rows = db
    .select({ id: webhookDeliveries.id })
    .from(webhookDeliveries)
    .where(eq(webhookDeliveries.endpointId, endpointId))
    .orderBy(desc(webhookDeliveries.receivedAt))
    .all();
  for (const row of rows.slice(RETAINED_DELIVERIES)) {
    db.delete(webhookDeliveries).where(eq(webhookDeliveries.id, row.id)).run();
  }
}

export function recentDeliveries(db: Db, endpointId: string, limit = RETAINED_DELIVERIES) {
  return db
    .select()
    .from(webhookDeliveries)
    .where(eq(webhookDeliveries.endpointId, endpointId))
    .orderBy(desc(webhookDeliveries.receivedAt))
    .limit(limit)
    .all();
}
