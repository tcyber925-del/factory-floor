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

export function writeAudit(db: Db, entry: AuditEntry): void {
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
