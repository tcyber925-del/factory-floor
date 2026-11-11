import type { Db } from '../db/client';
import { auditLog } from '../db/schema';
import { newId } from './ids';

export interface AuditEntry {
  actorUserId: string | null;
  action: string;
  subjectType: string;
  subjectId: string;
  detail?: unknown;
}

/**
 * Accepts anything with Drizzle's `insert`, so callers can pass either the root
 * `Db` or a transaction handle. Passing the transaction keeps the audit row and
 * the mutation it describes atomic: if the transaction rolls back, the audit row
 * is rolled back with it.
 */
export function writeAudit(db: Pick<Db, 'insert'>, entry: AuditEntry): void {
  db.insert(auditLog)
    .values({
      id: newId.audit(),
      actorUserId: entry.actorUserId,
      action: entry.action,
      subjectType: entry.subjectType,
      subjectId: entry.subjectId,
      detail: JSON.stringify(entry.detail ?? {}),
      createdAt: new Date().toISOString(),
    })
    .run();
}
