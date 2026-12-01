import { and, desc, eq, inArray, lt, or } from 'drizzle-orm';
import type { Db } from '../db/client';
import { attentionItems, factories, workItems } from '../db/schema';
import type { AttentionDto, AttentionKind } from '../shared/types';
import { AppError } from '../shared/errors';
import { listFactoryAccess, resolveFactoryAccess } from './access';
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
  // Match `assertAttentionVisible`: an item whose work item sits in a factory
  // the user can no longer open must not appear in their inbox either.
  const visibleFactoryIds = new Set(
    listFactoryAccess(db, userId).map((access) => access.factory.id),
  );
  const itemFactory = new Map(
    db.select().from(workItems).all().map((item) => [item.id, item.factoryId]),
  );
  return db
    .select()
    .from(attentionItems)
    .where(and(...conditions))
    .all()
    .filter((row) => visibleFactoryIds.has(itemFactory.get(row.workItemId) ?? ''))
    .map(toDto)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export interface AttentionPageQuery {
  status?: AttentionDto['status'];
  /** Page size; pass `limit + 1` when the caller needs to detect another page. */
  limit: number;
  cursor?: { createdAt: string; id: string } | null;
}

/**
 * One page of a user's inbox in `(createdAt, id)` descending order. The cursor
 * predicate and the factory-visibility join run in SQL, so a page does not
 * depend on how many attention rows exist and never loads the inbox into memory.
 */
export function listAttentionPage(
  db: Db,
  userId: string,
  input: AttentionPageQuery,
): AttentionDto[] {
  const visibleFactoryIds = listFactoryAccess(db, userId).map((access) => access.factory.id);
  if (visibleFactoryIds.length === 0) return [];
  const conditions = [
    eq(attentionItems.userId, userId),
    inArray(workItems.factoryId, visibleFactoryIds),
  ];
  if (input.status) conditions.push(eq(attentionItems.status, input.status));
  if (input.cursor) {
    const { createdAt, id } = input.cursor;
    conditions.push(
      or(
        lt(attentionItems.createdAt, createdAt),
        and(eq(attentionItems.createdAt, createdAt), lt(attentionItems.id, id)),
      )!,
    );
  }
  return db
    .select({ attention: attentionItems })
    .from(attentionItems)
    .innerJoin(workItems, eq(workItems.id, attentionItems.workItemId))
    .where(and(...conditions))
    .orderBy(desc(attentionItems.createdAt), desc(attentionItems.id))
    .limit(input.limit)
    .all()
    .map((row) => toDto(row.attention));
}

export function resolveAttention(
  db: Db,
  events: EventPublisher,
  id: string,
  actorUserId: string | null = null,
): AttentionDto | null {
  const row = db.select().from(attentionItems).where(eq(attentionItems.id, id)).get();
  if (!row) return null;
  db.transaction((tx) => {
    tx.update(attentionItems)
      .set({ status: 'RESOLVED', resolvedAt: new Date().toISOString() })
      .where(eq(attentionItems.id, id))
      .run();
    writeAudit(tx, {
      actorUserId,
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

export function undoAttention(
  db: Db,
  events: EventPublisher,
  id: string,
  actorUserId: string | null = null,
): AttentionDto | null {
  const row = db.select().from(attentionItems).where(eq(attentionItems.id, id)).get();
  if (!row) return null;
  db.transaction((tx) => {
    tx.update(attentionItems)
      .set({ status: 'OPEN', resolvedAt: null })
      .where(eq(attentionItems.id, id))
      .run();
    writeAudit(tx, {
      actorUserId,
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
  // Ownership alone is not enough: an inbox entry points at a work item, so a
  // user who has lost access to that item's factory must lose the entry too,
  // or the inbox leaks titles and ids from a factory they can no longer open.
  const item = db.select().from(workItems).where(eq(workItems.id, dto.workItemId)).get();
  const factoryUid = item
    ? db.select().from(factories).where(eq(factories.id, item.factoryId)).get()?.uid
    : null;
  if (!factoryUid || !resolveFactoryAccess(db, userId, factoryUid)) {
    throw new AppError('resource_not_found', 'Attention item not found', 404);
  }
  return dto;
}
