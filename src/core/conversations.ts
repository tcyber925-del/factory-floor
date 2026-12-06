import { eq } from 'drizzle-orm';
import type { Db } from '../db/client';
import { conversations, workItems } from '../db/schema';
import type { ConversationRole, MessageDto } from '../shared/types';
import { AppError } from '../shared/errors';
import { writeAudit } from './audit';
import { newId } from './ids';

type DbLike = Pick<Db, 'select' | 'insert' | 'update'>;

export type MessageSummary = MessageDto;

export function toMessage(row: typeof conversations.$inferSelect): MessageSummary {
  return {
    ...row,
    role: row.role as ConversationRole,
    metadata: JSON.parse(row.metadata) as Record<string, unknown>,
  };
}

export function listMessages(db: DbLike, workItemId: string, after?: string): MessageSummary[] {
  const rows = db.select().from(conversations).where(eq(conversations.workItemId, workItemId)).all();
  const ordered = rows.sort(
    (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
  );
  const start = after ? ordered.findIndex((row) => row.id === after) + 1 : 0;
  return ordered.slice(start).map(toMessage);
}

export interface CreateMessageInput {
  workItemId: string;
  content: string;
  role: ConversationRole;
  agentId: string | null;
  metadata?: Record<string, unknown>;
  createdAt?: string;
  /** When the row was written, if a caller suspended before writing it. */
  writtenAt?: string;
  actorUserId?: string | null;
}

export function createMessage(db: Db, input: CreateMessageInput): MessageSummary {
  return db.transaction((tx) => writeMessage(tx, input));
}

/**
 * The same insert inside a caller's transaction, so a row that belongs to the
 * message (an outbox row) shares its audit entry instead of needing one.
 */
export function writeMessage(tx: DbLike, input: CreateMessageInput): MessageSummary {
  const timestamp = input.createdAt ?? new Date().toISOString();
  // A caller that suspends before writing (a live send) can pass the time it
  // actually wrote, so `work_items.updated_at` is never backdated.
  const writtenAt = input.writtenAt ?? timestamp;
  const id = newId.conversation();
  tx.insert(conversations)
    .values({
      id,
      workItemId: input.workItemId,
      agentId: input.agentId,
      role: input.role,
      content: input.content,
      metadata: JSON.stringify(input.metadata ?? {}),
      createdAt: timestamp,
    })
    .run();
  tx.update(workItems).set({ updatedAt: writtenAt }).where(eq(workItems.id, input.workItemId)).run();
  writeAudit(tx, {
    actorUserId: input.actorUserId ?? null,
    action: 'work_item.message.created',
    subjectType: 'work_item',
    subjectId: input.workItemId,
    detail: { role: input.role },
  });

  const row = tx.select().from(conversations).where(eq(conversations.id, id)).get();
  if (!row) throw new AppError('internal_error', 'Message was not written', 500);
  return toMessage(row);
}
