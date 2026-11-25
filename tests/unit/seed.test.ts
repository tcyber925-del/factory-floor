import { eq } from 'drizzle-orm';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { seed } from '../../src/core/seed';
import { createDb } from '../../src/db/client';
import { migrate } from '../../src/db/migrate';
import {
  auditLog,
  automations,
  factories,
  factoryMembers,
  teamMemberships,
  teams,
  users,
  webhookDeliveries,
  webhookEndpoints,
} from '../../src/db/schema';

const dir = mkdtempSync(join(tmpdir(), 'wf-seed-'));
const options = { secretKey: Buffer.alloc(32, 7), dataDir: dir };

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('seed', () => {
  it('is idempotent and creates the demo team, users, factories, and memberships', () => {
    const { sqlite, db } = createDb(':memory:');
    migrate(sqlite);
    seed(db, options);
    seed(db, options);

    expect(db.select().from(users).all()).toHaveLength(4);
    expect(db.select().from(factories).all()).toHaveLength(3);
    expect(db.select().from(teamMemberships).all()).toHaveLength(4);
    expect(db.select().from(factoryMembers).all()).toHaveLength(12);
    expect(db.select().from(users).where(eq(users.email, 'ada@acme.dev')).get()?.name).toBe(
      'Ada Lovelace',
    );
    expect(
      db.select().from(factories).where(eq(factories.uid, 'demo-payments')).get()?.name,
    ).toBe('Payments');
    sqlite.close();
  });

  it('seeds automations and a delivery history with mixed outcomes, once', () => {
    const { sqlite, db } = createDb(':memory:');
    migrate(sqlite);
    seed(db, options);
    seed(db, options);

    const seededAutomations = db.select().from(automations).all();
    expect(seededAutomations.length).toBeGreaterThan(0);
    // Definitions own the provider set; the seed must not invent extra ones.
    expect(new Set(seededAutomations.map((row) => row.provider))).toEqual(
      new Set(['github', 'webhook']),
    );

    const endpoints = db.select().from(webhookEndpoints).all();
    expect(endpoints.length).toBeGreaterThan(0);

    const deliveries = db.select().from(webhookDeliveries).all();
    expect(deliveries.length).toBeGreaterThan(0);
    const outcomes = new Set(deliveries.map((row) => row.outcome));
    expect(outcomes.has('ACCEPTED')).toBe(true);
    // A rejected delivery is the interesting case: it must be recorded, and
    // only an accepted one may keep its payload.
    expect([...outcomes].some((outcome) => outcome !== 'ACCEPTED')).toBe(true);
    for (const delivery of deliveries) {
      if (delivery.outcome === 'ACCEPTED') expect(delivery.payload).not.toBeNull();
      else expect(delivery.payload).toBeNull();
    }

    sqlite.close();
  });

  it('writes one audit row per seeded row and does not re-audit on a second run', () => {
    const { sqlite, db } = createDb(':memory:');
    migrate(sqlite);

    seed(db, options);
    const afterFirst = db.select().from(auditLog).all();
    // 1 team + 4 users + 4 team memberships + 3 factories + 12 factory memberships,
    // plus the definition, secret, environment, integration, and work-item audits.
    expect(afterFirst.length).toBeGreaterThanOrEqual(24);
    expect(afterFirst.map((row) => row.action)).toEqual(
      expect.arrayContaining([
        'seed.team.created',
        'seed.user.created',
        'seed.team_membership.created',
        'seed.factory.created',
        'seed.factory_member.created',
      ]),
    );
    expect(
      afterFirst.every((row) => row.actorUserId === null || typeof row.actorUserId === 'string'),
    ).toBe(true);
    expect(afterFirst.every((row) => row.createdAt.match(/^\d{4}-\d{2}-\d{2}T/))).toBe(true);

    seed(db, options);
    expect(db.select().from(auditLog).all()).toHaveLength(afterFirst.length);
    sqlite.close();
  });

  it('gives every seeded user the same role on the team and on every factory', () => {
    const { sqlite, db } = createDb(':memory:');
    migrate(sqlite);
    seed(db, options);

    const memberships = db.select().from(teamMemberships).all();
    expect(memberships.map((row) => row.role).sort()).toEqual([
      'ADMIN',
      'EDITOR',
      'FACTORY_USER',
      'VIEWER',
    ]);

    const members = db.select().from(factoryMembers).all();
    expect(members).toHaveLength(12);
    for (const member of members) {
      const teamRole = memberships.find((row) => row.userId === member.userId)?.role;
      expect(member.role).toBe(teamRole);
    }
    sqlite.close();
  });

  it('reuses rows that already exist instead of duplicating or crashing', () => {
    const { sqlite, db } = createDb(':memory:');
    migrate(sqlite);

    // A team and a user that pre-date the seed, under different ids.
    db.insert(teams)
      .values({ id: 'team_existing', name: 'Acme', slug: 'acme', createdAt: '2026-01-01T00:00:00.000Z' })
      .run();
    db.insert(users)
      .values({
        id: 'usr_existing',
        name: 'Ada Lovelace',
        email: 'ada@acme.dev',
        passwordHash: 'existing-hash',
        avatarColor: '#000000',
        isAgent: false,
        createdAt: '2026-01-01T00:00:00.000Z',
      })
      .run();

    seed(db, options);
    seed(db, options);

    expect(db.select().from(teams).all()).toHaveLength(1);
    expect(db.select().from(users).all()).toHaveLength(4);
    expect(db.select().from(factories).all()).toHaveLength(3);
    expect(db.select().from(teamMemberships).all()).toHaveLength(4);
    expect(db.select().from(factoryMembers).all()).toHaveLength(12);

    // The pre-existing user row is kept, not overwritten.
    const ada = db.select().from(users).where(eq(users.email, 'ada@acme.dev')).get();
    expect(ada?.id).toBe('usr_existing');
    expect(ada?.passwordHash).toBe('existing-hash');

    // Memberships point at the rows that actually exist.
    const teamId = db.select().from(teams).all()[0]?.id;
    const factoryIds = db.select().from(factories).all().map((row) => row.id);
    expect(db.select().from(teamMemberships).all().every((row) => row.teamId === teamId)).toBe(
      true,
    );
    expect(db.select().from(factoryMembers).all().every((row) => factoryIds.includes(row.factoryId))).toBe(
      true,
    );
    sqlite.close();
  });
});
