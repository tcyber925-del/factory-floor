import { and, desc, eq, ne } from 'drizzle-orm';
import type { Db } from '../db/client';
import { webhookDeliveries } from '../db/schema';
import { writeAudit } from './audit';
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

  /**
   * Drops buckets that have refilled to capacity. A full bucket behaves exactly
   * like a bucket that was never seen, so forgetting it cannot change a later
   * decision; without this the map keeps an entry per endpoint forever.
   */
  prune(nowMs: number): void {
    for (const [key, bucket] of this.#buckets) {
      const elapsed = Math.max(0, nowMs - bucket.updatedAt);
      const refilledMicro = Math.floor((elapsed * this.#refillPerMinute * MICRO) / 60_000);
      if (bucket.tokensMicro + refilledMicro >= this.#capacityMicro) this.#buckets.delete(key);
    }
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

  // The delivery row and its audit row commit together, so an accepted delivery
  // is never visible without a record of it. Only ACCEPTED is audited: rejected
  // attempts are unauthenticated, and writing one row per bad request would let
  // any caller grow audit_log, which has no retention trim. A rejected attempt
  // is still recorded in webhook_deliveries, which does.
  db.transaction(
    (tx) => {
      const txDb = tx as unknown as Db;
      txDb
        .insert(webhookDeliveries)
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

      if (input.outcome === 'ACCEPTED') {
        writeAudit(txDb, {
          actorUserId: null,
          action: 'webhook.delivery',
          subjectType: 'webhook_endpoint',
          subjectId: input.endpointId,
          detail: { deliveryId: input.deliveryId, outcome: input.outcome },
        });
      }

      trimDeliveries(txDb, input.endpointId);
    },
    { behavior: 'immediate' },
  );

  return { inserted: true, duplicate: false };
}

const RETAINED_DELIVERIES = 100;

/**
 * Trims each outcome class separately. A shared trim let rejected traffic evict
 * an ACCEPTED row, and ACCEPTED is the duplicate-detection record: once it is
 * gone a late provider retry looks new and creates a second work item.
 */
function trimDeliveries(db: Db, endpointId: string): void {
  for (const accepted of [true, false]) {
    const rows = db
      .select({ id: webhookDeliveries.id })
      .from(webhookDeliveries)
      .where(
        and(
          eq(webhookDeliveries.endpointId, endpointId),
          accepted
            ? eq(webhookDeliveries.outcome, 'ACCEPTED')
            : ne(webhookDeliveries.outcome, 'ACCEPTED'),
        ),
      )
      .orderBy(desc(webhookDeliveries.receivedAt))
      .all();
    for (const row of rows.slice(RETAINED_DELIVERIES)) {
      db.delete(webhookDeliveries).where(eq(webhookDeliveries.id, row.id)).run();
    }
  }
}

/**
 * The list shape, deliberately without `payload`: an accepted delivery keeps the
 * sender's body, which may contain a secret, and a list response must not echo it.
 * The payload viewer reads one row at a time instead.
 */
export function recentDeliveries(db: Db, endpointId: string, limit = RETAINED_DELIVERIES) {
  return db
    .select({
      id: webhookDeliveries.id,
      uid: webhookDeliveries.uid,
      endpointId: webhookDeliveries.endpointId,
      deliveryId: webhookDeliveries.deliveryId,
      outcome: webhookDeliveries.outcome,
      receivedAt: webhookDeliveries.receivedAt,
    })
    .from(webhookDeliveries)
    .where(eq(webhookDeliveries.endpointId, endpointId))
    .orderBy(desc(webhookDeliveries.receivedAt))
    .limit(limit)
    .all();
}
