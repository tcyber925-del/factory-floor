import { and, eq, isNull } from 'drizzle-orm';
import type { Db } from '../db/client';
import { secrets, users } from '../db/schema';
import { AppError } from '../shared/errors';
import type { SecretSummaryDto } from '../shared/types';
import { writeAudit } from './audit';
import { decryptSecret, encryptSecret } from './crypto';
import { newId } from './ids';

type DbLike = Pick<Db, 'select' | 'insert' | 'update' | 'delete' | 'transaction'>;

export const SECRET_NAME = /^[A-Z0-9_]+$/;

export function assertSecretName(name: string): void {
  if (!SECRET_NAME.test(name)) {
    throw new AppError('invalid_request', 'Secret names use A-Z, 0-9, and _ only', 400);
  }
}

// Structurally identical to SecretSummaryDto; alias it so the API and the SPA
// cannot drift.
export type SecretSummary = SecretSummaryDto;

export function toSecretSummary(
  row: typeof secrets.$inferSelect,
  creatorName: string | null = null,
): SecretSummary {
  return {
    id: row.id,
    teamId: row.teamId,
    factoryId: row.factoryId,
    name: row.name,
    description: row.description,
    createdBy: row.createdBy,
    creatorName,
    createdAt: row.createdAt,
    rotatedAt: row.rotatedAt,
  };
}

export interface CreateSecretInput {
  teamId: string;
  factoryId: string | null;
  name: string;
  value: string;
  description?: string;
  actorUserId: string | null;
  key: Buffer;
}

export function createSecret(db: DbLike, input: CreateSecretInput): SecretSummary {
  assertSecretName(input.name);
  if (!input.value) throw new AppError('invalid_request', 'Secret value is required', 400);
  const timestamp = new Date().toISOString();
  const encrypted = encryptSecret(input.value, input.key);
  const id = newId.secret();
  db.transaction((tx) => {
    tx.insert(secrets)
      .values({
        id,
        teamId: input.teamId,
        factoryId: input.factoryId,
        name: input.name,
        ciphertext: encrypted.ciphertext,
        iv: encrypted.iv,
        tag: encrypted.tag,
        description: input.description ?? '',
        createdBy: input.actorUserId,
        createdAt: timestamp,
      })
      .run();
    writeAudit(tx, {
      actorUserId: input.actorUserId,
      action: 'secret.created',
      subjectType: 'secret',
      subjectId: id,
      detail: { name: input.name, scope: input.factoryId ? 'factory' : 'team' },
    });
  });
  const row = db.select().from(secrets).where(eq(secrets.id, id)).get()!;
  return toSecretSummary(row);
}

export function updateSecret(
  db: DbLike,
  id: string,
  input: { value?: string; description?: string; actorUserId: string | null; key: Buffer },
): SecretSummary {
  const row = db.select().from(secrets).where(eq(secrets.id, id)).get();
  if (!row) throw new AppError('resource_not_found', 'Secret not found', 404);
  const timestamp = new Date().toISOString();
  db.transaction((tx) => {
    const patch: Partial<typeof secrets.$inferInsert> = {
      description: input.description ?? row.description,
    };
    if (input.value !== undefined) {
      if (!input.value) throw new AppError('invalid_request', 'Secret value is required', 400);
      const encrypted = encryptSecret(input.value, input.key);
      patch.ciphertext = encrypted.ciphertext;
      patch.iv = encrypted.iv;
      patch.tag = encrypted.tag;
      patch.rotatedAt = timestamp;
    }
    tx.update(secrets).set(patch).where(eq(secrets.id, id)).run();
    writeAudit(tx, {
      actorUserId: input.actorUserId,
      action: input.value !== undefined ? 'secret.rotated' : 'secret.updated',
      subjectType: 'secret',
      subjectId: id,
      detail: { name: row.name },
    });
  });
  return toSecretSummary(db.select().from(secrets).where(eq(secrets.id, id)).get()!);
}

export function revealSecret(db: DbLike, id: string, key: Buffer, actorUserId: string | null): string {
  const row = db.select().from(secrets).where(eq(secrets.id, id)).get();
  if (!row) throw new AppError('resource_not_found', 'Secret not found', 404);
  const value = decryptSecret({ ciphertext: row.ciphertext, iv: row.iv, tag: row.tag }, key);
  db.transaction((tx) => {
    writeAudit(tx, {
      actorUserId,
      action: 'secret.revealed',
      subjectType: 'secret',
      subjectId: id,
      detail: { name: row.name },
    });
  });
  return value;
}

export function deleteSecret(db: DbLike, id: string, actorUserId: string | null): void {
  const row = db.select().from(secrets).where(eq(secrets.id, id)).get();
  if (!row) throw new AppError('resource_not_found', 'Secret not found', 404);
  db.transaction((tx) => {
    writeAudit(tx, {
      actorUserId,
      action: 'secret.deleted',
      subjectType: 'secret',
      subjectId: id,
      detail: { name: row.name },
    });
    tx.delete(secrets).where(eq(secrets.id, id)).run();
  });
}

export function listSecrets(
  db: DbLike,
  filter: { teamId?: string; factoryId?: string },
): SecretSummary[] {
  const conditions = [];
  if (filter.teamId) conditions.push(eq(secrets.teamId, filter.teamId));
  if (filter.factoryId) conditions.push(eq(secrets.factoryId, filter.factoryId));
  if (!conditions.length) return [];
  const rows = db
    .select()
    .from(secrets)
    .where(conditions.length === 1 ? conditions[0] : and(...conditions))
    .all();
  const creators = new Map(db.select().from(users).all().map((user) => [user.id, user.name]));
  return rows
    .map((row) => toSecretSummary(row, row.createdBy ? creators.get(row.createdBy) ?? null : null))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function findTeamSecret(db: DbLike, teamId: string, name: string) {
  return db
    .select()
    .from(secrets)
    .where(and(eq(secrets.teamId, teamId), isNull(secrets.factoryId), eq(secrets.name, name)))
    .get();
}
