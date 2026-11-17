import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { assertSecretName, createSecret, revealSecret, updateSecret } from '../../src/core/secrets';
import { createDb } from '../../src/db/client';
import { migrate } from '../../src/db/migrate';
import { secrets } from '../../src/db/schema';

const key = Buffer.alloc(32, 9);

function dbWithTeam() {
  const { sqlite, db } = createDb(':memory:');
  migrate(sqlite);
  sqlite
    .prepare("insert into teams (id,name,slug,created_at) values ('team_demo','Acme','acme','2026-01-01T00:00:00.000Z')")
    .run();
  sqlite
    .prepare(
      `insert into factories (id,uid,team_id,name,alias,created_at,updated_at)
     values ('fac_1','factory-1','team_demo','Payments','payments','2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z')`,
    )
    .run();
  return { sqlite, db };
}

describe('secrets', () => {
  it('encrypts at rest and decrypts only on reveal', () => {
    const { sqlite, db } = dbWithTeam();
    const created = createSecret(db, {
      teamId: 'team_demo',
      factoryId: 'fac_1',
      name: 'GITHUB_TOKEN',
      value: 'ghp_super_secret',
      description: 'GitHub token',
      actorUserId: null,
      key,
    });
    const row = db.select().from(secrets).where(eq(secrets.id, created.id)).get()!;
    expect(row.ciphertext).not.toContain('ghp_super_secret');
    expect(row.iv).toBeTruthy();
    expect(row.tag).toBeTruthy();
    expect(created).not.toHaveProperty('ciphertext');
    expect(created).not.toHaveProperty('value');
    expect(revealSecret(db, created.id, key, null)).toBe('ghp_super_secret');
    sqlite.close();
  });

  it('rotates the ciphertext', () => {
    const { sqlite, db } = dbWithTeam();
    const created = createSecret(db, {
      teamId: 'team_demo',
      factoryId: 'fac_1',
      name: 'TOKEN',
      value: 'one',
      description: '',
      actorUserId: null,
      key,
    });
    const before = db.select().from(secrets).where(eq(secrets.id, created.id)).get()!;
    updateSecret(db, created.id, { value: 'two', description: '', actorUserId: null, key });
    const after = db.select().from(secrets).where(eq(secrets.id, created.id)).get()!;
    expect(after.ciphertext).not.toBe(before.ciphertext);
    expect(revealSecret(db, created.id, key, null)).toBe('two');
    sqlite.close();
  });

  it('validates names', () => {
    expect(() => assertSecretName('GITHUB_TOKEN')).not.toThrow();
    expect(() => assertSecretName('lowercase')).toThrow();
    expect(() => assertSecretName('WITH-DASH')).toThrow();
    expect(() => assertSecretName('')).toThrow();
  });
});
