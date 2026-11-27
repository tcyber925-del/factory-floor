import { beforeEach, describe, expect, it } from 'vitest';
import { createDb } from '../../src/db/client';
import { migrate } from '../../src/db/migrate';
import { TokenBucket, isDuplicateDelivery, recordDelivery, recentDeliveries } from '../../src/core/webhooks';
import { auditLog, webhookDeliveries } from '../../src/db/schema';
import { eq } from 'drizzle-orm';
import { hashToken } from '../../src/core/crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const NOW = '2026-01-01T00:00:00.000Z';

describe('TokenBucket: §11.5 rate limit', () => {
  it('allows a burst up to capacity', () => {
    const bucket = new TokenBucket({ capacity: 60, refillPerMinute: 60 });
    for (let i = 0; i < 60; i += 1) {
      expect(bucket.take(0).allowed).toBe(true);
    }
  });

  it('refuses the 61st delivery in the same instant and reports Retry-After', () => {
    const bucket = new TokenBucket({ capacity: 60, refillPerMinute: 60 });
    for (let i = 0; i < 60; i += 1) bucket.take(0);
    const refused = bucket.take(0);
    expect(refused.allowed).toBe(false);
    // 60 tokens per minute = one token per second.
    if (!refused.allowed) expect(refused.retryAfterSeconds).toBe(1);
  });

  it('refills over time', () => {
    const bucket = new TokenBucket({ capacity: 60, refillPerMinute: 60 });
    for (let i = 0; i < 60; i += 1) bucket.take(0);
    expect(bucket.take(0).allowed).toBe(false);
    expect(bucket.take(1000).allowed).toBe(true);
  });

  it('never refills beyond capacity', () => {
    const bucket = new TokenBucket({ capacity: 2, refillPerMinute: 60 });
    bucket.take(0);
    bucket.take(0);
    // A long idle period must not bank more than the capacity.
    expect(bucket.take(600_000).allowed).toBe(true);
    expect(bucket.take(600_000).allowed).toBe(true);
    expect(bucket.take(600_000).allowed).toBe(false);
  });

  it('refills continuously, not in one-second steps', () => {
    const bucket = new TokenBucket({ capacity: 60, refillPerMinute: 60 });
    for (let i = 0; i < 60; i += 1) bucket.take(0);
    // Half a second buys half a token, which is not yet one.
    expect(bucket.take(500).allowed).toBe(false);
    // Another half second completes the token.
    expect(bucket.take(1000).allowed).toBe(true);
  });

  it('tracks buckets per key independently', () => {
    const bucket = new TokenBucket({ capacity: 1, refillPerMinute: 1 });
    expect(bucket.take(0, 'wh_a').allowed).toBe(true);
    expect(bucket.take(0, 'wh_a').allowed).toBe(false);
    expect(bucket.take(0, 'wh_b').allowed).toBe(true);
  });
});

function fixture() {
  const { sqlite, db } = createDb(':memory:');
  migrate(sqlite);
  sqlite
    .prepare(
      "insert into teams (id,name,slug,created_at) values ('team_demo','Acme','acme','2026-01-01T00:00:00.000Z')",
    )
    .run();
  sqlite
    .prepare(
      `insert into factories (id,uid,team_id,name,alias,created_at,updated_at)
       values ('fac_1','factory-1','team_demo','Payments','payments','2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z')`,
    )
    .run();
  sqlite
    .prepare(
      `insert into webhook_endpoints (id,uid,factory_id,name,token_hash,auth_mode,enabled,created_at,updated_at)
       values ('wh_1','whuid1','fac_1','custom',?,'token',1,?,?)`,
    )
    .run(hashToken('tok'), NOW, NOW);
  const dataDir = mkdtempSync(join(tmpdir(), 'wh-'));
  return { sqlite, db, dataDir };
}

describe('recordDelivery: the delivery log', () => {
  let ctx: ReturnType<typeof fixture>;

  beforeEach(() => {
    ctx = fixture();
  });

  it('keeps the payload of an accepted delivery', () => {
    recordDelivery(ctx.db, {
      endpointId: 'wh_1',
      deliveryId: 'd1',
      outcome: 'ACCEPTED',
      payload: '{"a":1}',
      receivedAt: NOW,
    });
    const row = ctx.db.select().from(webhookDeliveries).all()[0]!;
    expect(row.outcome).toBe('ACCEPTED');
    expect(row.payload).toBe('{"a":1}');
  });

  it('keeps metadata only for a rejected delivery', () => {
    recordDelivery(ctx.db, {
      endpointId: 'wh_1',
      deliveryId: 'd1',
      outcome: 'UNAUTHORIZED',
      payload: '{"secret":"do not keep"}',
      receivedAt: NOW,
    });
    const row = ctx.db.select().from(webhookDeliveries).all()[0]!;
    expect(row.outcome).toBe('UNAUTHORIZED');
    // A rejected payload was never trusted, so it is not retained.
    expect(row.payload).toBeNull();
  });

  it('never evicts an accepted delivery, however much rejected traffic arrives', () => {
    recordDelivery(ctx.db, {
      endpointId: 'wh_1',
      deliveryId: 'the-real-one',
      outcome: 'ACCEPTED',
      payload: '{"a":1}',
      receivedAt: '2026-01-01T00:00:00.000Z',
    });

    // A flood of rejected attempts, all newer than the accepted one. The trim is
    // shared, so it used to delete the accepted row and a late provider retry of
    // `the-real-one` would then look new and create a second work item.
    for (let i = 0; i < 150; i += 1) {
      recordDelivery(ctx.db, {
        endpointId: 'wh_1',
        deliveryId: `bad-${i}`,
        outcome: 'UNAUTHORIZED',
        payload: '{}',
        receivedAt: `2026-01-01T00:0${1 + Math.floor(i / 60)}:${String(i % 60).padStart(2, '0')}.000Z`,
      });
    }

    expect(isDuplicateDelivery(ctx.db, 'wh_1', 'the-real-one')).toBe(true);
    const accepted = ctx.db
      .select()
      .from(webhookDeliveries)
      .all()
      .filter((row) => row.outcome === 'ACCEPTED');
    expect(accepted).toHaveLength(1);
  });

  it('is idempotent on (endpoint, delivery) so a duplicate does not double-log', () => {
    recordDelivery(ctx.db, {
      endpointId: 'wh_1',
      deliveryId: 'd1',
      outcome: 'ACCEPTED',
      payload: '{"a":1}',
      receivedAt: NOW,
    });
    const second = recordDelivery(ctx.db, {
      endpointId: 'wh_1',
      deliveryId: 'd1',
      outcome: 'ACCEPTED',
      payload: '{"a":1}',
      receivedAt: NOW,
    });
    expect(second.inserted).toBe(false);
    expect(ctx.db.select().from(webhookDeliveries).all()).toHaveLength(1);
  });

  it('does not let a rejected delivery claim the id an authentic one needs', () => {
    // An unauthenticated caller guesses a delivery id and sends a bad signature.
    recordDelivery(ctx.db, {
      endpointId: 'wh_1',
      deliveryId: 'd1',
      outcome: 'UNAUTHORIZED',
      payload: '{"a":1}',
      receivedAt: NOW,
    });

    // The authentic delivery with that id must still be accepted.
    expect(isDuplicateDelivery(ctx.db, 'wh_1', 'd1')).toBe(false);
    const accepted = recordDelivery(ctx.db, {
      endpointId: 'wh_1',
      deliveryId: 'd1',
      outcome: 'ACCEPTED',
      payload: '{"a":1}',
      receivedAt: NOW,
    });
    expect(accepted.inserted).toBe(true);
    expect(isDuplicateDelivery(ctx.db, 'wh_1', 'd1')).toBe(true);
  });

  it('writes an audit row for an accepted delivery only', () => {
    recordDelivery(ctx.db, {
      endpointId: 'wh_1',
      deliveryId: 'bad',
      outcome: 'UNAUTHORIZED',
      payload: '{}',
      receivedAt: NOW,
    });
    recordDelivery(ctx.db, {
      endpointId: 'wh_1',
      deliveryId: 'good',
      outcome: 'ACCEPTED',
      payload: '{}',
      receivedAt: NOW,
    });

    const rows = ctx.db.select().from(auditLog).all();
    // Rejected attempts stay in the trimmed delivery log; auditing them would
    // let any unauthenticated caller grow audit_log without bound.
    expect(rows).toHaveLength(1);
    expect(rows[0]!.action).toBe('webhook.delivery');
  });

  it('retains at least 50 recent deliveries and trims older ones', () => {
    for (let i = 0; i < 120; i += 1) {
      recordDelivery(ctx.db, {
        endpointId: 'wh_1',
        deliveryId: `d${i}`,
        outcome: 'ACCEPTED',
        payload: '{}',
        receivedAt: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(),
      });
    }
    const rows = ctx.db
      .select()
      .from(webhookDeliveries)
      .where(eq(webhookDeliveries.endpointId, 'wh_1'))
      .all();
    expect(rows.length).toBeGreaterThanOrEqual(50);
    expect(rows.length).toBeLessThanOrEqual(100);
    // The newest delivery survives the trim.
    expect(rows.some((row) => row.deliveryId === 'd119')).toBe(true);
  });

  it('omits the stored payload from the delivery list', () => {
    recordDelivery(ctx.db, {
      endpointId: 'wh_1',
      deliveryId: 'd1',
      outcome: 'ACCEPTED',
      payload: '{"token":"super-secret"}',
      receivedAt: NOW,
    });
    // The list is what a UI renders; echoing the body would leak a secret that
    // the sender put in it.
    const [row] = recentDeliveries(ctx.db, 'wh_1');
    expect(row).not.toHaveProperty('payload');
    expect(row!.deliveryId).toBe('d1');
  });

  it('lists recent deliveries newest first', () => {
    for (let i = 0; i < 3; i += 1) {
      recordDelivery(ctx.db, {
        endpointId: 'wh_1',
        deliveryId: `d${i}`,
        outcome: 'ACCEPTED',
        payload: '{}',
        receivedAt: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(),
      });
    }
    const recent = recentDeliveries(ctx.db, 'wh_1');
    expect(recent.map((row) => row.deliveryId)).toEqual(['d2', 'd1', 'd0']);
  });

  it('scopes the log to one endpoint', () => {
    ctx.sqlite
      .prepare(
        `insert into webhook_endpoints (id,uid,factory_id,name,token_hash,auth_mode,enabled,created_at,updated_at)
         values ('wh_2','whuid2','fac_1','other',?,'token',1,?,?)`,
      )
      .run(hashToken('tok2'), NOW, NOW);
    recordDelivery(ctx.db, {
      endpointId: 'wh_1',
      deliveryId: 'd1',
      outcome: 'ACCEPTED',
      payload: '{}',
      receivedAt: NOW,
    });
    recordDelivery(ctx.db, {
      endpointId: 'wh_2',
      deliveryId: 'd1',
      outcome: 'ACCEPTED',
      payload: '{}',
      receivedAt: NOW,
    });
    expect(recentDeliveries(ctx.db, 'wh_1')).toHaveLength(1);
    expect(recentDeliveries(ctx.db, 'wh_2')).toHaveLength(1);
  });
});
