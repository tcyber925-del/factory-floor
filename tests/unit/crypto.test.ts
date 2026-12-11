import { describe, expect, it } from 'vitest';
import {
  decryptSecret,
  deriveKey,
  encryptSecret,
  hashPassword,
  hashToken,
  newToken,
  verifyPassword,
} from '../../src/core/crypto';
import { isPrefixedUlid, newId, uuid } from '../../src/core/ids';
import { AppError, errorResponse } from '../../src/shared/errors';
import { writeAudit } from '../../src/core/audit';
import { createDb } from '../../src/db/client';
import { migrate } from '../../src/db/migrate';

describe('core primitives', () => {
  it('creates prefixed ULIDs and UUIDs', () => {
    expect(newId.factory()).toMatch(/^fac_[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(uuid()).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('recognizes prefixed ULIDs and rejects legacy fixture ids', () => {
    expect(isPrefixedUlid(newId.user(), 'usr_')).toBe(true);
    expect(isPrefixedUlid('usr_01ARZ3NDEKTSV4RRFFQ69G5FAV', 'usr_')).toBe(true);
    expect(isPrefixedUlid('usr_legacy_sam', 'usr_')).toBe(false);
    expect(isPrefixedUlid(newId.factory(), 'usr_')).toBe(false);
  });

  it('hashes and verifies passwords', () => {
    const hash = hashPassword('factory');
    expect(hash).not.toContain('factory');
    expect(verifyPassword('factory', hash)).toBe(true);
    expect(verifyPassword('wrong', hash)).toBe(false);
  });

  it('rejects malformed stored password hashes', () => {
    expect(verifyPassword('factory', 'garbage')).toBe(false);
    expect(verifyPassword('factory', 'scrypt$YWJj$')).toBe(false);
    expect(verifyPassword('factory', 'scrypt$YWJj$=')).toBe(false);
  });

  it('rejects a truncated stored password digest', () => {
    const hash = hashPassword('factory');
    const [scheme, salt, digest] = hash.split('$');
    const truncated = Buffer.from(digest ?? '', 'base64')
      .subarray(0, 32)
      .toString('base64');
    expect(verifyPassword('factory', `${scheme}$${salt}$${truncated}`)).toBe(false);
    expect(verifyPassword('factory', `${scheme}$${salt}$${digest}`)).toBe(true);
  });

  it('salts each password hash independently', () => {
    expect(hashPassword('factory')).not.toBe(hashPassword('factory'));
  });

  it('hashes tokens deterministically', () => {
    const token = newToken();
    expect(hashToken(token)).toBe(hashToken(token));
    expect(hashToken(token)).not.toBe(token);
  });

  it('round-trips AES-256-GCM secrets and rejects tampering', () => {
    const key = deriveKey(Buffer.alloc(32, 7).toString('base64'));
    const encrypted = encryptSecret('super-secret', key);
    expect(decryptSecret(encrypted, key)).toBe('super-secret');
    const tampered = { ...encrypted, tag: Buffer.alloc(16, 0).toString('base64') };
    expect(() => decryptSecret(tampered, key)).toThrow();
  });

  it('formats a consistent error envelope', () => {
    const error = new AppError('not_authorized', 'Nope', 403);
    expect(errorResponse(error)).toEqual({
      error: { code: 'not_authorized', message: 'Nope', details: {} },
    });
  });

  it('writes an audit row for every mutation', () => {
    const { sqlite, db } = createDb(':memory:');
    migrate(sqlite);
    writeAudit(db, {
      actorUserId: null,
      action: 'factory.created',
      subjectType: 'factory',
      subjectId: 'fac_abc',
      detail: { name: 'demo' },
    });
    const rows = sqlite.prepare('select * from audit_log').all() as Array<{
      id: string;
      action: string;
      subject_type: string;
      subject_id: string;
      detail: string;
      created_at: string;
    }>;
    expect(rows).toHaveLength(1);
    expect(rows[0]?.id).toMatch(/^aud_[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(rows[0]?.action).toBe('factory.created');
    expect(rows[0]?.subject_type).toBe('factory');
    expect(rows[0]?.subject_id).toBe('fac_abc');
    expect(JSON.parse(rows[0]?.detail ?? '{}')).toEqual({ name: 'demo' });
    expect(rows[0]?.created_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('keeps an audit row inside the transaction that describes it', () => {
    const { sqlite, db } = createDb(':memory:');
    migrate(sqlite);
    const countRows = () =>
      (sqlite.prepare('select count(*) as count from audit_log').get() as { count: number }).count;

    expect(() =>
      db.transaction((tx) => {
        writeAudit(tx, {
          actorUserId: null,
          action: 'factory.created',
          subjectType: 'factory',
          subjectId: 'fac_rolled_back',
        });
        throw new Error('rollback the mutation');
      }),
    ).toThrow('rollback the mutation');
    expect(countRows()).toBe(0);

    db.transaction((tx) => {
      writeAudit(tx, {
        actorUserId: null,
        action: 'factory.created',
        subjectType: 'factory',
        subjectId: 'fac_committed',
      });
    });
    expect(countRows()).toBe(1);
  });
});
