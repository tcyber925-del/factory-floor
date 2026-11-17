import { and, eq } from 'drizzle-orm';
import type { Db } from '../db/client';
import { attentionItems } from '../db/schema';
import type { AttentionDto, AttentionKind } from '../shared/types';
import { newId } from './ids';

function toDto(row: typeof attentionItems.$inferSelect): AttentionDto {
  return {
    id: row.id,
    userId: row.userId,
    workItemId: row.workItemId,
    runId: row.runId,
    kind: row.kind as AttentionKind,
    status: row.status as AttentionDto['status'],
    metadata: JSON.parse(row.metadata) as Record<string, unknown>,
    createdAt: row.createdAt,
    resolvedAt: row.resolvedAt,
  };
}

export interface CreateAttentionInput {
  userId: string;
  workItemId: string;
  runId?: string | null;
  kind: AttentionKind;
  metadata?: Record<string, unknown>;
}

export function createAttention(db: Db, input: CreateAttentionInput): AttentionDto {
  const id = newId.attention();
  db.insert(attentionItems)
    .values({
      id,
      userId: input.userId,
      workItemId: input.workItemId,
      runId: input.runId ?? null,
      kind: input.kind,
      status: 'OPEN',
      metadata: JSON.stringify(input.metadata ?? {}),
      createdAt: new Date().toISOString(),
    })
    .run();
  return toDto(db.select().from(attentionItems).where(eq(attentionItems.id, id)).get()!);
}

export function listAttention(db: Db, userId: string, status?: AttentionDto['status']): AttentionDto[] {
  const conditions = [eq(attentionItems.userId, userId)];
  if (status) conditions.push(eq(attentionItems.status, status));
  return db
    .select()
    .from(attentionItems)
    .where(and(...conditions))
    .all()
    .map(toDto)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function resolveAttention(db: Db, id: string): AttentionDto | null {
  const row = db.select().from(attentionItems).where(eq(attentionItems.id, id)).get();
  if (!row) return null;
  db.update(attentionItems)
    .set({ status: 'RESOLVED', resolvedAt: new Date().toISOString() })
    .where(eq(attentionItems.id, id))
    .run();
  return toDto(db.select().from(attentionItems).where(eq(attentionItems.id, id)).get()!);
}
