import { and, eq, inArray, like, or } from 'drizzle-orm';
import type { Db } from '../db/client';
import { conversations, factories, workItems } from '../db/schema';
import type {
  Checkpoint,
  Priority,
  WorkItemDto,
  WorkItemStage,
  WorkItemStatus,
} from '../shared/types';
import { writeAudit } from './audit';
import { newId, uuid } from './ids';

export type WorkItemSummary = WorkItemDto;

function toSummary(
  row: typeof workItems.$inferSelect,
  factory: typeof factories.$inferSelect,
): WorkItemSummary {
  return {
    id: row.id,
    uid: row.uid,
    factoryId: row.factoryId,
    factoryUid: factory.uid,
    factoryName: factory.name,
    title: row.title,
    prompt: row.prompt,
    stage: row.stage as WorkItemStage,
    status: row.status as WorkItemStatus,
    checkpoint: row.checkpoint as Checkpoint,
    priority: row.priority as Priority,
    requesterUserId: row.requesterUserId,
    labels: JSON.parse(row.labels) as string[],
    revisionCount: row.revisionCount,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    completedAt: row.completedAt,
  };
}

export interface CreateWorkItemInput {
  factoryId: string;
  requesterUserId: string | null;
  title: string;
  prompt: string;
  priority?: Priority;
  labels?: string[];
  sourceType?: 'MANUAL' | 'API' | 'SCHEDULE' | 'WEBHOOK' | 'INTEGRATION';
  sourceRef?: Record<string, unknown>;
  /** Overrides the creation timestamp; the first message shares it. Tests pin it for ordering. */
  createdAt?: string;
}

export function createWorkItem(db: Db, input: CreateWorkItemInput): WorkItemSummary {
  const timestamp = input.createdAt ?? new Date().toISOString();
  const id = newId.workItem();
  const uid = uuid();
  const title = input.title.trim();
  const prompt = input.prompt.trim();
  const row = db.transaction((tx) => {
    tx.insert(workItems)
      .values({
        id,
        uid,
        factoryId: input.factoryId,
        title,
        prompt,
        sourceType: input.sourceType ?? 'MANUAL',
        sourceRef: JSON.stringify(input.sourceRef ?? {}),
        stage: 'TRIAGE',
        status: 'ACTIVE',
        checkpoint: 'NONE',
        priority: input.priority ?? 'MEDIUM',
        requesterUserId: input.requesterUserId,
        labels: JSON.stringify(input.labels ?? []),
        createdAt: timestamp,
        updatedAt: timestamp,
      })
      .run();
    tx.insert(conversations)
      .values({
        id: newId.conversation(),
        workItemId: id,
        agentId: null,
        role: 'USER',
        content: prompt,
        metadata: '{}',
        createdAt: timestamp,
      })
      .run();
    writeAudit(tx, {
      actorUserId: input.requesterUserId,
      action: 'work_item.created',
      subjectType: 'work_item',
      subjectId: id,
      detail: { uid, factoryId: input.factoryId, title },
    });
    return tx.select().from(workItems).where(eq(workItems.id, id)).get()!;
  });
  const factory = db.select().from(factories).where(eq(factories.id, input.factoryId)).get()!;
  return toSummary(row, factory);
}

export interface WorkItemFilters {
  factoryIds: string[];
  factoryId?: string;
  stage?: WorkItemStage;
  status?: WorkItemStatus;
  search?: string;
  limit?: number;
}

export function listWorkItems(db: Db, filters: WorkItemFilters): WorkItemSummary[] {
  if (!filters.factoryIds.length) return [];
  const conditions = [inArray(workItems.factoryId, filters.factoryIds)];
  if (filters.factoryId) conditions.push(eq(workItems.factoryId, filters.factoryId));
  if (filters.stage) conditions.push(eq(workItems.stage, filters.stage));
  if (filters.status) conditions.push(eq(workItems.status, filters.status));
  if (filters.search?.trim()) {
    const q = `%${filters.search.trim()}%`;
    conditions.push(or(like(workItems.title, q), like(workItems.prompt, q))!);
  }
  const rows = db.select().from(workItems).where(and(...conditions)).all();
  const factoryRows = new Map(db.select().from(factories).all().map((row) => [row.id, row]));
  return rows
    .map((row) => toSummary(row, factoryRows.get(row.factoryId)!))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, Math.min(filters.limit ?? 200, 500));
}

export function getWorkItem(
  db: Db,
  uid: string,
): { workItem: WorkItemSummary; factory: typeof factories.$inferSelect } | null {
  const row = db.select().from(workItems).where(eq(workItems.uid, uid)).get();
  if (!row) return null;
  const factory = db.select().from(factories).where(eq(factories.id, row.factoryId)).get();
  if (!factory) return null;
  return { workItem: toSummary(row, factory), factory };
}

export function updateWorkItem(
  db: Db,
  uid: string,
  actorUserId: string | null,
  patch: { title?: string; priority?: Priority; labels?: string[] },
): WorkItemSummary | null {
  const row = db.select().from(workItems).where(eq(workItems.uid, uid)).get();
  if (!row) return null;
  const timestamp = new Date().toISOString();
  db.transaction((tx) => {
    tx.update(workItems)
      .set({
        title: patch.title?.trim() ?? row.title,
        priority: patch.priority ?? row.priority,
        labels: patch.labels ? JSON.stringify(patch.labels) : row.labels,
        updatedAt: timestamp,
      })
      .where(eq(workItems.id, row.id))
      .run();
    writeAudit(tx, {
      actorUserId,
      action: 'work_item.updated',
      subjectType: 'work_item',
      subjectId: row.id,
      detail: { fields: Object.keys(patch) },
    });
  });
  return getWorkItem(db, uid)?.workItem ?? null;
}

export type WorkItemGroup = 'waiting' | 'active' | 'blocked' | 'failed' | 'complete';

/** Status wins over checkpoint: a blocked item with an open question is Blocked, not Waiting. */
export function groupOf(item: Pick<WorkItemSummary, 'status'>): WorkItemGroup {
  if (item.status === 'BLOCKED') return 'blocked';
  if (item.status === 'FAILED') return 'failed';
  if (item.status === 'COMPLETE' || item.status === 'CANCELLED') return 'complete';
  if (item.status === 'WAITING_ON_HUMAN') return 'waiting';
  return 'active';
}

export function countGroups(items: WorkItemSummary[]): Record<WorkItemGroup, number> {
  const counts: Record<WorkItemGroup, number> = {
    waiting: 0,
    active: 0,
    blocked: 0,
    failed: 0,
    complete: 0,
  };
  for (const item of items) counts[groupOf(item)] += 1;
  return counts;
}
