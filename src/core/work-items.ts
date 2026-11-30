import { and, desc, eq, inArray, like, lt, or } from 'drizzle-orm';
import type { Db } from '../db/client';
import { conversations, factories, workItems } from '../db/schema';
import type {
  Checkpoint,
  DomainEventType,
  Priority,
  WorkItemDto,
  WorkItemStage,
  WorkItemStatus,
} from '../shared/types';
import { AppError } from '../shared/errors';
import { writeAudit } from './audit';
import { newId, uuid } from './ids';

export type WorkItemSummary = WorkItemDto;

/**
 * Structural subset of the server's `EventBus`. Declared here so the core does
 * not depend on the server layer; the real `EventBus` satisfies it.
 */
export interface EventPublisher {
  publish(input: {
    type: DomainEventType;
    factoryId: string;
    factoryUid: string;
    workItemUid?: string;
    data?: Record<string, unknown>;
  }): unknown;
}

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

export interface WorkItemPageQuery {
  factoryId: string;
  /** Page size; pass `limit + 1` when the caller needs to detect another page. */
  limit: number;
  cursor?: { createdAt: string; id: string } | null;
}

/**
 * One page of a factory's tasks in `(createdAt, id)` descending order. The
 * cursor predicate runs in SQL so the page does not depend on how many rows
 * exist and never loads the whole factory into memory.
 */
export function listWorkItemsPage(db: Db, input: WorkItemPageQuery): WorkItemSummary[] {
  const factory = db.select().from(factories).where(eq(factories.id, input.factoryId)).get();
  if (!factory) return [];
  const conditions = [eq(workItems.factoryId, input.factoryId)];
  if (input.cursor) {
    const { createdAt, id } = input.cursor;
    conditions.push(
      or(
        lt(workItems.createdAt, createdAt),
        and(eq(workItems.createdAt, createdAt), lt(workItems.id, id)),
      )!,
    );
  }
  return db
    .select()
    .from(workItems)
    .where(and(...conditions))
    .orderBy(desc(workItems.createdAt), desc(workItems.id))
    .limit(input.limit)
    .all()
    .map((row) => toSummary(row, factory));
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
  // `stage`, `status`, and `checkpoint` are written only by `transitionWorkItem`.
  // Reject them at runtime so an untyped caller cannot bypass the invariant.
  const forbidden = ['stage', 'status', 'checkpoint'].filter((key) =>
    Object.prototype.hasOwnProperty.call(patch, key),
  );
  if (forbidden.length > 0) {
    throw new AppError(
      'invalid_request',
      `updateWorkItem cannot write ${forbidden.join(', ')}; use transitionWorkItem`,
      400,
      { fields: forbidden },
    );
  }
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

export interface TransitionInput {
  workItemId: string;
  actorUserId: string | null;
  toStage?: WorkItemStage;
  toStatus?: WorkItemStatus;
  toCheckpoint?: Checkpoint;
  /** Audit detail; never contains secret plaintext. */
  reason: string;
}

const TERMINAL_STAGES: WorkItemStage[] = ['COMPLETE', 'CANCELLED'];
const LEGAL_STAGE_EDGES: Record<WorkItemStage, WorkItemStage[]> = {
  TRIAGE: ['SPEC', 'IMPLEMENT', 'COMPLETE', 'CANCELLED'],
  SPEC: ['IMPLEMENT', 'COMPLETE', 'CANCELLED'],
  IMPLEMENT: ['REVIEW', 'SPEC', 'CANCELLED'],
  REVIEW: ['IMPLEMENT', 'COMPLETE', 'CANCELLED'],
  COMPLETE: [],
  CANCELLED: [],
};

export function isTerminalStage(stage: WorkItemStage): boolean {
  return TERMINAL_STAGES.includes(stage);
}

function deriveStatus(
  explicit: WorkItemStatus | undefined,
  checkpoint: Checkpoint | undefined,
  stage: WorkItemStage,
): WorkItemStatus {
  if (explicit) return explicit;
  if (checkpoint && checkpoint !== 'NONE') return 'WAITING_ON_HUMAN';
  if (stage === 'COMPLETE') return 'COMPLETE';
  if (stage === 'CANCELLED') return 'CANCELLED';
  return 'ACTIVE';
}

/**
 * Throws 409 unless `toStage` is reachable from the item's current stage.
 * Exposed so a caller that must not mutate anything (a route about to run an
 * irreversible side effect such as `git merge`) can reject the request before
 * acting, instead of failing after the side effect has already happened.
 */
export function assertStageTransition(db: Db, workItemId: string, toStage: WorkItemStage): void {
  const row = db.select().from(workItems).where(eq(workItems.id, workItemId)).get();
  if (!row) throw new AppError('resource_not_found', 'Work item not found', 404);
  const fromStage = row.stage as WorkItemStage;
  if (toStage === fromStage) return;
  if (!LEGAL_STAGE_EDGES[fromStage].includes(toStage)) {
    throw new AppError('conflict', 'Illegal stage transition', 409, {
      from: fromStage,
      to: toStage,
    });
  }
}

/**
 * The single writer of `work_items.stage`, `status`, and `checkpoint`. Every
 * lifecycle change goes through here so the audit trail and the emitted event
 * are complete; no route, harness, or seed path may update those columns
 * directly.
 */
export function transitionWorkItem(
  db: Db,
  events: EventPublisher,
  input: TransitionInput,
): WorkItemSummary {
  const row = db.select().from(workItems).where(eq(workItems.id, input.workItemId)).get();
  if (!row) throw new AppError('resource_not_found', 'Work item not found', 404);

  const fromStage = row.stage as WorkItemStage;
  const toStage = input.toStage ?? fromStage;

  if (input.toStage && input.toStage !== fromStage) {
    const allowed = LEGAL_STAGE_EDGES[fromStage];
    if (!allowed.includes(input.toStage)) {
      throw new AppError('conflict', 'Illegal stage transition', 409, {
        from: fromStage,
        to: input.toStage,
      });
    }
  }

  const toCheckpoint = input.toCheckpoint ?? (row.checkpoint as Checkpoint);
  // Derive from the resolved checkpoint, not the raw input, so a stage-only hop
  // cannot leave a non-NONE checkpoint paired with ACTIVE.
  const toStatus = deriveStatus(input.toStatus, toCheckpoint, toStage);

  // A repeat terminal transition that already matches the row is a true no-op:
  // write nothing, audit nothing, publish nothing.
  if (
    isTerminalStage(fromStage) &&
    toStage === fromStage &&
    toStatus === (row.status as WorkItemStatus) &&
    toCheckpoint === (row.checkpoint as Checkpoint)
  ) {
    return getWorkItem(db, row.uid)!.workItem;
  }

  const timestamp = new Date().toISOString();

  // Stamp the terminal timestamp on the first terminal transition and keep it
  // stable afterwards. Derive from the effective status as well as the stage so
  // an explicit terminal `toStatus` with no `toStage` still records it.
  const completedAt = toStatus === 'COMPLETE' ? (row.completedAt ?? timestamp) : row.completedAt;
  const cancelledAt = toStatus === 'CANCELLED' ? (row.cancelledAt ?? timestamp) : row.cancelledAt;

  db.transaction((tx) => {
    tx.update(workItems)
      .set({
        stage: toStage,
        status: toStatus,
        checkpoint: toCheckpoint,
        completedAt,
        cancelledAt,
        updatedAt: timestamp,
      })
      .where(eq(workItems.id, row.id))
      .run();
    writeAudit(tx, {
      actorUserId: input.actorUserId,
      action: 'work_item.transitioned',
      subjectType: 'work_item',
      subjectId: row.id,
      detail: { from: fromStage, to: toStage, reason: input.reason },
    });
  });

  const factory = db.select().from(factories).where(eq(factories.id, row.factoryId)).get()!;
  const summary = getWorkItem(db, row.uid)!.workItem;
  events.publish({
    type: 'work_item.updated',
    factoryId: row.factoryId,
    factoryUid: factory.uid,
    workItemUid: row.uid,
    data: { stage: toStage, status: toStatus, checkpoint: toCheckpoint },
  });
  return summary;
}

const MAX_REVISIONS = 3;

export function bumpRevision(db: Db, workItemId: string, actorUserId: string | null): WorkItemSummary {
  const row = db.select().from(workItems).where(eq(workItems.id, workItemId)).get();
  if (!row) throw new AppError('resource_not_found', 'Work item not found', 404);
  if (row.revisionCount >= MAX_REVISIONS) {
    throw new AppError('conflict', 'Maximum revisions reached', 409);
  }
  db.transaction((tx) => {
    tx.update(workItems)
      .set({ revisionCount: row.revisionCount + 1, updatedAt: new Date().toISOString() })
      .where(eq(workItems.id, workItemId))
      .run();
    writeAudit(tx, {
      actorUserId,
      action: 'work_item.revised',
      subjectType: 'work_item',
      subjectId: workItemId,
      detail: { revisionCount: row.revisionCount + 1 },
    });
  });
  return getWorkItem(db, row.uid)!.workItem;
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
