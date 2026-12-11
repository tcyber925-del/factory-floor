import { and, eq } from 'drizzle-orm';
import type { Db } from '../db/client';
import { apiKeys, sessions, teamMemberships, users } from '../db/schema';
import type { ActorType, AuthResult, AuthUser, Role } from '../shared/types';
import { hashPassword, hashToken, newToken, verifyPassword } from './crypto';
import { newId } from './ids';
import { parseRole } from './rbac';

/**
 * The database operations the auth helpers need.
 *
 * A Drizzle transaction handle satisfies these shapes, so a session or an API
 * key can be written together with the audit row that describes it: both then
 * commit or roll back as one unit.
 */
export type AuthDb = Pick<Db, 'select' | 'insert' | 'delete' | 'update'>;

function loadRoles(db: Pick<AuthDb, 'select'>, userId: string): Role[] {
  return db
    .select({ role: teamMemberships.role })
    .from(teamMemberships)
    .where(eq(teamMemberships.userId, userId))
    .all()
    .map((row) => parseRole(row.role))
    .filter((role): role is Role => role !== null);
}

function toAuthUser(
  row: typeof users.$inferSelect,
  roles: Role[],
  actorType: ActorType,
): AuthUser {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    isAgent: row.isAgent || actorType === 'AGENT',
    actorType,
    isSynthetic: row.isSynthetic,
    roles,
  };
}

export function login(db: AuthDb, email: string, password: string): AuthResult | null {
  const row = db
    .select()
    .from(users)
    .where(eq(users.email, email.trim().toLowerCase()))
    .get();
  if (!row || !verifyPassword(password, row.passwordHash)) return null;
  const token = createSession(db, row.id);
  const actorType: ActorType = row.isAgent ? 'AGENT' : 'USER';
  return { token, user: toAuthUser(row, loadRoles(db, row.id), actorType) };
}

export function createSession(db: Pick<AuthDb, 'insert'>, userId: string): string {
  const token = newToken();
  const now = new Date();
  const expires = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
  db.insert(sessions)
    .values({
      id: newId.session(),
      tokenHash: hashToken(token),
      userId,
      createdAt: now.toISOString(),
      expiresAt: expires.toISOString(),
    })
    .run();
  return token;
}

export function deleteSession(db: Pick<AuthDb, 'delete'>, token: string): void {
  db.delete(sessions).where(eq(sessions.tokenHash, hashToken(token))).run();
}

export function validateSession(db: AuthDb, token: string): AuthUser | null {
  const row = db
    .select()
    .from(sessions)
    .where(eq(sessions.tokenHash, hashToken(token)))
    .get();
  if (!row) return null;
  // A malformed expiry must not read as "never expires": Date.parse returns NaN for
  // unparsable input, and a non-finite value is treated as already expired.
  const expiresAt = Date.parse(row.expiresAt);
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
    db.delete(sessions).where(eq(sessions.id, row.id)).run();
    return null;
  }
  const user = db.select().from(users).where(eq(users.id, row.userId)).get();
  if (!user) return null;
  const actorType: ActorType = user.isAgent ? 'AGENT' : 'USER';
  return toAuthUser(user, loadRoles(db, user.id), actorType);
}

export function createApiKey(
  db: Pick<AuthDb, 'insert'>,
  userId: string,
  name: string,
  actorType: ActorType = 'USER',
): { key: string; id: string } {
  const id = newId.apiKey();
  const key = `wf_${newToken()}`;
  db.insert(apiKeys)
    .values({
      id,
      userId,
      name,
      prefix: key.slice(0, 8),
      keyHash: hashToken(key),
      scopes: '[]',
      actorType,
      createdAt: new Date().toISOString(),
    })
    .run();
  return { key, id };
}

export function validateApiKey(db: AuthDb, key: string): AuthUser | null {
  if (!key.startsWith('wf_')) return null;
  const row = db
    .select()
    .from(apiKeys)
    .where(eq(apiKeys.keyHash, hashToken(key)))
    .get();
  if (!row) return null;
  db.update(apiKeys)
    .set({ lastUsedAt: new Date().toISOString() })
    .where(eq(apiKeys.id, row.id))
    .run();
  const user = db.select().from(users).where(eq(users.id, row.userId)).get();
  if (!user) return null;
  const actorType: ActorType = row.actorType === 'AGENT' ? 'AGENT' : 'USER';
  return toAuthUser(user, loadRoles(db, user.id), actorType);
}

export function revokeApiKey(db: Pick<AuthDb, 'delete'>, userId: string, keyId: string): boolean {
  const result = db
    .delete(apiKeys)
    .where(and(eq(apiKeys.id, keyId), eq(apiKeys.userId, userId)))
    .run();
  return result.changes > 0;
}

export function hashUserPassword(password: string): string {
  return hashPassword(password);
}
