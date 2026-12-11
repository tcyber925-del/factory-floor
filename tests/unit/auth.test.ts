import { describe, expect, it } from 'vitest';
import { createDb } from '../../src/db/client';
import { migrate } from '../../src/db/migrate';
import { sessions, users } from '../../src/db/schema';
import { validateSession } from '../../src/core/auth';
import { hashToken } from '../../src/core/crypto';

function setup() {
  const { sqlite, db } = createDb(':memory:');
  migrate(sqlite);
  db.insert(users)
    .values({
      id: 'usr_1',
      name: 'Ada',
      email: 'ada@acme.dev',
      passwordHash: 'scrypt$salt$hash',
      avatarColor: '#ffffff',
      isAgent: false,
      isSynthetic: true,
      createdAt: new Date().toISOString(),
    })
    .run();
  return { sqlite, db };
}

describe('validateSession', () => {
  it('rejects and deletes a session whose expiry is malformed', () => {
    const { sqlite, db } = setup();
    db.insert(sessions)
      .values({
        id: 'ses_1',
        tokenHash: hashToken('token-malformed'),
        userId: 'usr_1',
        expiresAt: 'not-a-date',
        createdAt: new Date().toISOString(),
      })
      .run();

    expect(validateSession(db, 'token-malformed')).toBeNull();
    expect(db.select().from(sessions).all()).toHaveLength(0);

    sqlite.close();
  });

  it('rejects and deletes an already expired session', () => {
    const { sqlite, db } = setup();
    db.insert(sessions)
      .values({
        id: 'ses_2',
        tokenHash: hashToken('token-expired'),
        userId: 'usr_1',
        expiresAt: new Date(Date.now() - 1000).toISOString(),
        createdAt: new Date().toISOString(),
      })
      .run();

    expect(validateSession(db, 'token-expired')).toBeNull();
    expect(db.select().from(sessions).all()).toHaveLength(0);

    sqlite.close();
  });

  it('accepts a session that has not expired yet', () => {
    const { sqlite, db } = setup();
    db.insert(sessions)
      .values({
        id: 'ses_3',
        tokenHash: hashToken('token-valid'),
        userId: 'usr_1',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        createdAt: new Date().toISOString(),
      })
      .run();

    const user = validateSession(db, 'token-valid');
    expect(user).toMatchObject({ id: 'usr_1', email: 'ada@acme.dev' });
    expect(db.select().from(sessions).all()).toHaveLength(1);

    sqlite.close();
  });

  it('carries the synthetic provenance from the row into the auth user', () => {
    const { sqlite, db } = setup();
    db.insert(users)
      .values({
        id: 'usr_seed',
        name: 'Seed Fixture',
        email: 'seed@acme.dev',
        passwordHash: 'scrypt$salt$hash',
        avatarColor: '#ffffff',
        isAgent: false,
        isSynthetic: true,
        createdAt: new Date().toISOString(),
      })
      .run();
    db.insert(sessions)
      .values({
        id: 'ses_seed',
        tokenHash: hashToken('token-seed'),
        userId: 'usr_seed',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        createdAt: new Date().toISOString(),
      })
      .run();

    expect(validateSession(db, 'token-seed')?.isSynthetic).toBe(true);

    sqlite.close();
  });
});
