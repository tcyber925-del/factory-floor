import { and, eq } from 'drizzle-orm';
import type { Db } from '../db/client';
import { attentionItems, factories, workItems } from '../db/schema';
import type { AttentionDto, AttentionKind } from '../shared/types';
import { AppError } from '../shared/errors';
import { writeAudit } from './audit';
import { newId } from './ids';
import { parseJson } from './json';
import type { EventPublisher } from './work-items';

function toDto(row: typeof attentionItems.$inferSelect): AttentionDto {
  return {
    id: row.id,
    userId: row.userId,
    workItemId: row.workItemId,
    runId: row.runId,
    kind: row.kind as AttentionKind,
    status: row.status as AttentionDto['status'],
    metadata: parseJson<Record<string, unknown>>(row.metadata, {}),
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

export function createAttention(
  db: Db,
  events: EventPublisher,
  input: CreateAttentionInput,
): AttentionDto {
  const id = newId.attention();
  db.transaction((tx) => {
    tx.insert(attentionItems)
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
    writeAudit(tx, {
      actorUserId: null,
      action: 'attention.created',
      subjectType: 'attention',
      subjectId: id,
      detail: { kind: input.kind, workItemId: input.workItemId, runId: input.runId ?? null },
    });
  });
  const dto = toDto(db.select().from(attentionItems).where(eq(attentionItems.id, id)).get()!);
  publishAttention(db, events, dto, 'attention.created');
  return dto;
}

function publishAttention(
  db: Db,
  events: EventPublisher,
  dto: AttentionDto,
  type: 'attention.created' | 'attention.resolved',
): void {
  const item = db.select().from(workItems).where(eq(workItems.id, dto.workItemId)).get();
  if (!item) return;
  const factory = db.select().from(factories).where(eq(factories.id, item.factoryId)).get();
  if (!factory) return;
  events.publish({
    type,
    factoryId: item.factoryId,
    factoryUid: factory.uid,
    workItemUid: item.uid,
    data: { attentionId: dto.id, kind: dto.kind, status: dto.status },
  });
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

export function resolveAttention(db: Db, events: EventPublisher, id: string): AttentionDto | null {
  const row = db.select().from(attentionItems).where(eq(attentionItems.id, id)).get();
  if (!row) return null;
  db.transaction((tx) => {
    tx.update(attentionItems)
      .set({ status: 'RESOLVED', resolvedAt: new Date().toISOString() })
      .where(eq(attentionItems.id, id))
      .run();
    writeAudit(tx, {
      actorUserId: null,
      action: 'attention.resolved',
      subjectType: 'attention',
      subjectId: id,
      detail: { workItemId: row.workItemId, kind: row.kind },
    });
  });
  const dto = toDto(db.select().from(attentionItems).where(eq(attentionItems.id, id)).get()!);
  publishAttention(db, events, dto, 'attention.resolved');
  return dto;
}

export function undoAttention(db: Db, events: EventPublisher, id: string): AttentionDto | null {
  const row = db.select().from(attentionItems).where(eq(attentionItems.id, id)).get();
  if (!row) return null;
  db.transaction((tx) => {
    tx.update(attentionItems)
      .set({ status: 'OPEN', resolvedAt: null })
      .where(eq(attentionItems.id, id))
      .run();
    writeAudit(tx, {
      actorUserId: null,
      action: 'attention.reopened',
      subjectType: 'attention',
      subjectId: id,
      detail: { workItemId: row.workItemId, kind: row.kind },
    });
  });
  const dto = toDto(db.select().from(attentionItems).where(eq(attentionItems.id, id)).get()!);
  publishAttention(db, events, dto, 'attention.created');
  return dto;
}

export function getAttention(db: Db, id: string): AttentionDto | null {
  const row = db.select().from(attentionItems).where(eq(attentionItems.id, id)).get();
  return row ? toDto(row) : null;
}

export function assertAttentionVisible(db: Db, id: string, userId: string): AttentionDto {
  const dto = getAttention(db, id);
  if (!dto) throw new AppError('resource_not_found', 'Attention item not found', 404);
  if (dto.userId !== userId) {
    throw new AppError('resource_not_found', 'Attention item not found', 404);
  }
  return dto;
}
