import { and, eq } from 'drizzle-orm';
import type { Db } from '../db/client';
import { factories, factoryMembers, teamMemberships, teams, users } from '../db/schema';
import type { Role } from '../shared/types';
import { writeAudit } from './audit';
import { hashUserPassword } from './auth';

export const demoTeamId = 'team_demo';
export const demoFactoryIds = {
  payments: 'fac_demo_payments',
  docs: 'fac_demo_docs',
  web: 'fac_demo_web',
} as const;

/** The transaction handle Drizzle hands to a `db.transaction` callback. */
type SeedTx = Parameters<Parameters<Db['transaction']>[0]>[0];

const demoUsers: Array<{
  id: string;
  name: string;
  email: string;
  role: Role;
  color: string;
}> = [
  { id: 'usr_ada', name: 'Ada Lovelace', email: 'ada@acme.dev', role: 'ADMIN', color: '#5B4BF5' },
  { id: 'usr_lin', name: 'Lin Chen', email: 'lin@acme.dev', role: 'EDITOR', color: '#2563EB' },
  { id: 'usr_sam', name: 'Sam Rivera', email: 'sam@acme.dev', role: 'FACTORY_USER', color: '#DB2777' },
  { id: 'usr_vic', name: 'Vic Owen', email: 'vic@acme.dev', role: 'VIEWER', color: '#059669' },
];

const demoFactories = [
  {
    id: demoFactoryIds.payments,
    uid: 'demo-payments',
    name: 'Payments',
    alias: 'payments',
    description: 'Ship payments changes with reviewed pull requests.',
  },
  {
    id: demoFactoryIds.docs,
    uid: 'demo-docs',
    name: 'Docs',
    alias: 'docs',
    description: 'Review-only documentation changes.',
  },
  {
    id: demoFactoryIds.web,
    uid: 'demo-web',
    name: 'Web',
    alias: 'web',
    description: 'Product changes with local UI verification.',
  },
] as const;

/**
 * Inserts the demo team, returns its id.
 *
 * The insert is conflict-tolerant so the seed can run against a database that
 * already holds a team with the demo slug. When the row already exists the
 * stored id is reused so memberships keep pointing at a real team.
 */
function ensureTeam(tx: SeedTx, timestamp: string): string {
  const inserted = tx
    .insert(teams)
    .values({ id: demoTeamId, name: 'Acme', slug: 'acme', createdAt: timestamp })
    .onConflictDoNothing()
    .run();

  const row =
    tx.select().from(teams).where(eq(teams.id, demoTeamId)).get() ??
    tx.select().from(teams).where(eq(teams.slug, 'acme')).get();
  if (!row) throw new Error('unable to seed the demo team');

  if (inserted.changes > 0) {
    writeAudit(tx, {
      actorUserId: null,
      action: 'seed.team.created',
      subjectType: 'team',
      subjectId: row.id,
      detail: { name: row.name, slug: row.slug },
    });
  }
  return row.id;
}

/**
 * Inserts a demo user if the email is not taken yet, returns the user's id.
 *
 * The password hash is only computed when the row is actually created: hashing
 * is deliberately slow, and a repeated seed must not pay for it.
 */
function ensureUser(
  tx: SeedTx,
  user: (typeof demoUsers)[number],
  timestamp: string,
): string {
  const byEmail = tx.select().from(users).where(eq(users.email, user.email)).get();
  if (byEmail) return byEmail.id;

  const byId = tx.select().from(users).where(eq(users.id, user.id)).get();
  if (byId) {
    throw new Error(
      `the demo user id ${user.id} is already taken by ${byId.email} and cannot be seeded`,
    );
  }

  const inserted = tx
    .insert(users)
    .values({
      id: user.id,
      name: user.name,
      email: user.email,
      passwordHash: hashUserPassword('factory'),
      avatarColor: user.color,
      isAgent: false,
      createdAt: timestamp,
    })
    .run();

  const row = tx.select().from(users).where(eq(users.email, user.email)).get();
  if (!row) throw new Error(`unable to seed the demo user ${user.email}`);

  if (inserted.changes > 0) {
    writeAudit(tx, {
      actorUserId: null,
      action: 'seed.user.created',
      subjectType: 'user',
      subjectId: row.id,
      detail: { name: row.name, email: row.email },
    });
  }
  return row.id;
}

/**
 * Inserts a demo factory if it is not present yet, returns the factory id.
 *
 * The demo factory is identified by its fixed id *and* its uid, so the row is
 * looked up by either. A row that already holds one of those identifiers but
 * disagrees on the other (or belongs to another team) is a conflict and is
 * reported rather than silently reused: adopting it would either point the
 * memberships at the wrong factory or move a factory between teams.
 */
function ensureFactory(
  tx: SeedTx,
  factory: (typeof demoFactories)[number],
  teamId: string,
  timestamp: string,
): string {
  const inserted = tx
    .insert(factories)
    .values({
      id: factory.id,
      uid: factory.uid,
      teamId,
      name: factory.name,
      alias: factory.alias,
      description: factory.description,
      avatar: factory.alias,
      definitionMode: 'WARP',
      credentialStrategy: 'EXECUTOR',
      settings: JSON.stringify({ specApproval: 'required' }),
      createdAt: timestamp,
      updatedAt: timestamp,
    })
    .onConflictDoNothing()
    .run();

  const byId = tx.select().from(factories).where(eq(factories.id, factory.id)).get();
  const byUid = tx.select().from(factories).where(eq(factories.uid, factory.uid)).get();
  if (byId && byId.uid !== factory.uid) {
    throw new Error(
      `the demo factory id ${factory.id} is already used by ${byId.uid} and cannot be seeded`,
    );
  }
  if (byUid && byUid.teamId !== teamId) {
    throw new Error(
      `the demo factory ${factory.uid} already belongs to another team and cannot be seeded`,
    );
  }

  const row = byId ?? byUid;
  if (!row) {
    const byAlias = tx
      .select()
      .from(factories)
      .where(and(eq(factories.teamId, teamId), eq(factories.alias, factory.alias)))
      .get();
    throw new Error(
      byAlias
        ? `the demo team already has a factory named ${byAlias.uid} with the alias ${factory.alias}`
        : `unable to seed the demo factory ${factory.uid}`,
    );
  }

  if (inserted.changes > 0) {
    writeAudit(tx, {
      actorUserId: null,
      action: 'seed.factory.created',
      subjectType: 'factory',
      subjectId: row.id,
      detail: { name: row.name, uid: row.uid },
    });
  }
  return row.id;
}

/**
 * Seeds the demo team, users, factories, and memberships.
 *
 * The seed is idempotent: running it against a database that is already seeded
 * leaves it unchanged. Every row it creates is audited, and the audit rows are
 * written inside the same transaction as the rows they describe.
 */
export function seed(db: Db): void {
  db.transaction((tx) => {
    const timestamp = new Date().toISOString();
    const teamId = ensureTeam(tx, timestamp);

    const userIds = new Map<string, string>();
    for (const user of demoUsers) {
      const userId = ensureUser(tx, user, timestamp);
      userIds.set(user.email, userId);

      const membership = tx
        .insert(teamMemberships)
        .values({ teamId, userId, role: user.role })
        .onConflictDoNothing()
        .run();
      if (membership.changes > 0) {
        writeAudit(tx, {
          actorUserId: null,
          action: 'seed.team_membership.created',
          subjectType: 'team_membership',
          subjectId: `${teamId}:${userId}`,
          detail: { teamId, userId, role: user.role },
        });
      }
    }

    for (const factory of demoFactories) {
      const factoryId = ensureFactory(tx, factory, teamId, timestamp);

      for (const user of demoUsers) {
        const userId = userIds.get(user.email);
        if (!userId) throw new Error(`missing seeded user ${user.email}`);

        const member = tx
          .insert(factoryMembers)
          .values({ factoryId, userId, role: user.role })
          .onConflictDoNothing()
          .run();
        if (member.changes > 0) {
          writeAudit(tx, {
            actorUserId: null,
            action: 'seed.factory_member.created',
            subjectType: 'factory_member',
            subjectId: `${factoryId}:${userId}`,
            detail: { factoryId, userId, role: user.role },
          });
        }
      }
    }
  });
}
