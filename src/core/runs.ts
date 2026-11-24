import { and, eq, inArray } from 'drizzle-orm';
import type { Db } from '../db/client';
import { agents, factories, runs, workItems } from '../db/schema';
import type { Checkpoint, RunDto, RunSource, RunStage, RunStatus, WorkItemStage } from '../shared/types';
import { AppError } from '../shared/errors';
import { writeAudit } from './audit';
import { createAttention } from './attention';
import { newId, uuid } from './ids';
import { parseJson } from './json';
import { recordRunEvent } from './run-events';
import { isTerminalStage, transitionWorkItem, type EventPublisher } from './work-items';

export { recordRunEvent, listRunEvents } from './run-events';

export const GLOBAL_RUN_CAP = 3;
export const PER_FACTORY_RUN_CAP = 2;
const ACTIVE_STATUSES: RunStatus[] = ['QUEUED', 'INPROGRESS'];
const TERMINAL_STATUSES: RunStatus[] = ['SUCCEEDED', 'BLOCKED', 'FAILED', 'CANCELLED', 'INTERRUPTED'];

function isTerminalRunStatus(status: string): boolean {
  return TERMINAL_STATUSES.includes(status as RunStatus);
}

export interface StageAdvancingInput {
  source: RunSource;
  parentRunId?: string | null;
  agentType?: string | null;
}

/**
 * A stage-advancing run moves the work item. A VERIFY child run does not, and
 * neither does a foreman parent run (a root run whose agent is the factory
 * foreman), so either can run alongside the stage-advancing run.
 */
export function isStageAdvancing(run: StageAdvancingInput): boolean {
  if (run.source === 'VERIFY' || run.source === 'FOREMAN') return false;
  if (run.parentRunId == null && run.agentType === 'FOREMAN') return false;
  return true;
}

/**
 * True when a failed/blocked run should still move its work item: the item must
 * be sitting in the run's own stage and not already terminal, so a run that has
 * been overtaken by another run cannot reset an advanced item.
 */
function shouldFailWorkItem(db: Db, workItemId: string, runStage: WorkItemStage): boolean {
  const item = db.select().from(workItems).where(eq(workItems.id, workItemId)).get();
  if (!item) return false;
  const stage = item.stage as WorkItemStage;
  return stage === runStage && !isTerminalStage(stage);
}

function runIsStageAdvancing(db: Db, row: typeof runs.$inferSelect): boolean {
  const agent = db.select().from(agents).where(eq(agents.id, row.agentId)).get();
  return isStageAdvancing({
    source: row.source as RunSource,
    parentRunId: row.parentRunId,
    agentType: agent?.agentType ?? null,
  });
}

/**
 * True when the work item is still sitting in the stage this run reports on, so
 * this run is the one entitled to move it. Exemption from the concurrency guard
 * is a separate question: the foreman's intake run drives TRIAGE even though it
 * is exempt, and a VERIFY child reports against REVIEW without owning it.
 */
function ownsWorkItemStage(db: Db, row: typeof runs.$inferSelect): boolean {
  const item = db.select().from(workItems).where(eq(workItems.id, row.workItemId)).get();
  if (!item) return false;
  if (row.source === 'VERIFY') return false;
  const stage = item.stage as WorkItemStage;
  return stage === workItemStageForRunStage(row.stage) && !isTerminalStage(stage);
}

/** Work-item stage a run's stage maps to; a VERIFY run reports against REVIEW. */
const STAGE_FOR_RUN_STAGE: Record<RunStage, WorkItemStage> = {
  TRIAGE: 'TRIAGE',
  SPEC: 'SPEC',
  IMPLEMENT: 'IMPLEMENT',
  REVIEW: 'REVIEW',
  VERIFY: 'REVIEW',
};

function workItemStageForRunStage(stage: string): WorkItemStage {
  return STAGE_FOR_RUN_STAGE[stage as RunStage] ?? (stage as WorkItemStage);
}

const AGENT_TYPE_FOR_STAGE: Record<RunStage, string> = {
  TRIAGE: 'TRIAGE',
  SPEC: 'SPEC',
  IMPLEMENT: 'IMPLEMENT',
  REVIEW: 'REVIEW',
  VERIFY: 'VERIFY',
};

function toDto(row: typeof runs.$inferSelect): RunDto {
  return {
    id: row.id,
    uid: row.uid,
    factoryId: row.factoryId,
    workItemId: row.workItemId,
    parentRunId: row.parentRunId,
    agentId: row.agentId,
    title: row.title,
    prompt: row.prompt,
    stage: row.stage as RunStage,
    status: row.status as RunStatus,
    source: row.source as RunSource,
    createdByUserId: row.createdByUserId,
    harness: row.harness,
    model: row.model,
    workerHost: row.workerHost,
    branch: row.branch,
    baseBranch: row.baseBranch,
    commitSha: row.commitSha,
    pullRequestId: row.pullRequestId,
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    costCents: row.costCents,
    error: row.error,
    queuedAt: row.queuedAt,
    cancelRequested: row.cancelRequested,
    timeoutAt: row.timeoutAt,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    metadata: parseJson<Record<string, unknown>>(row.metadata, {}),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function getRun(db: Db, id: string): RunDto | null {
  const row = db.select().from(runs).where(eq(runs.id, id)).get();
  return row ? toDto(row) : null;
}

export function getRunByUid(db: Db, uid: string): RunDto | null {
  const row = db.select().from(runs).where(eq(runs.uid, uid)).get();
  return row ? toDto(row) : null;
}

export function listRunsForWorkItem(db: Db, workItemId: string): RunDto[] {
  return db
    .select()
    .from(runs)
    .where(eq(runs.workItemId, workItemId))
    .all()
    .map(toDto)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export interface EnqueueRunInput {
  factoryId: string;
  workItemId: string;
  agentId: string;
  stage: RunStage;
  title: string;
  prompt: string;
  source?: RunSource;
  parentRunId?: string | null;
  createdByUserId?: string | null;
  harness?: string;
  metadata?: Record<string, unknown>;
  baseBranch?: string | null;
}

export function enqueueRun(db: Db, events: EventPublisher, input: EnqueueRunInput): RunDto {
  const factory = db.select().from(factories).where(eq(factories.id, input.factoryId)).get();
  if (!factory) throw new AppError('resource_not_found', 'Factory not found', 404);
  const workItem = db.select().from(workItems).where(eq(workItems.id, input.workItemId)).get();
  if (!workItem) throw new AppError('resource_not_found', 'Work item not found', 404);
  if (workItem.factoryId !== input.factoryId) {
    throw new AppError('invalid_request', 'Work item does not belong to this factory', 400);
  }
  const agent = db.select().from(agents).where(eq(agents.id, input.agentId)).get();
  if (!agent) throw new AppError('resource_not_found', 'Agent not found', 404);
  if (agent.factoryId !== input.factoryId) {
    throw new AppError('invalid_request', 'Agent does not belong to this factory', 400);
  }
  const expectedType = AGENT_TYPE_FOR_STAGE[input.stage];
  // §8.5: the initial TRIAGE decision may be made by the factory foreman when
  // the factory defines no separate TRIAGE agent.
  const foremanTriage = input.stage === 'TRIAGE' && agent.agentType === 'FOREMAN';
  if (agent.agentType !== expectedType && !foremanTriage) {
    throw new AppError(
      'invalid_request',
      `Agent type ${agent.agentType} cannot run a ${input.stage} stage`,
      400,
    );
  }

  const source: RunSource = input.source ?? 'MANUAL';
  const incomingAdvances = isStageAdvancing({
    source,
    parentRunId: input.parentRunId ?? null,
    agentType: agent.agentType,
  });
  if (incomingAdvances) {
    const active = db
      .select()
      .from(runs)
      .where(and(eq(runs.workItemId, input.workItemId), inArray(runs.status, ACTIVE_STATUSES)))
      .all()
      .some((row) => runIsStageAdvancing(db, row));
    if (active) {
      throw new AppError('conflict', 'This work item already has an active run', 409);
    }
  }

  const id = newId.run();
  const uid = uuid();
  const timestamp = new Date().toISOString();
  const harness = input.harness ?? agent.harness ?? 'demo';
  db.transaction((tx) => {
    tx.insert(runs)
      .values({
        id,
        uid,
        factoryId: input.factoryId,
        workItemId: input.workItemId,
        parentRunId: input.parentRunId ?? null,
        agentId: input.agentId,
        title: input.title,
        prompt: input.prompt,
        stage: input.stage,
        status: 'QUEUED',
        source,
        createdByUserId: input.createdByUserId ?? null,
        harness,
        baseBranch: input.baseBranch ?? null,
        queuedAt: timestamp,
        metadata: JSON.stringify(input.metadata ?? {}),
        createdAt: timestamp,
        updatedAt: timestamp,
      })
      .run();
    writeAudit(tx, {
      actorUserId: input.createdByUserId ?? null,
      action: 'run.created',
      subjectType: 'run',
      subjectId: id,
      detail: { uid, stage: input.stage, source },
    });
  });
  recordRunEvent(db, id, {
    type: 'created',
    title: `Run queued for ${input.stage}`,
    payload: { stage: input.stage, source },
  });
  events.publish({
    type: 'run.created',
    factoryId: input.factoryId,
    factoryUid: factory.uid,
    workItemUid: workItem.uid,
    data: { runUid: uid, stage: input.stage },
  });
  return getRun(db, id)!;
}

function countActive(db: Db, factoryId?: string): number {
  const rows = db
    .select()
    .from(runs)
    .where(
      factoryId
        ? and(eq(runs.status, 'INPROGRESS'), eq(runs.factoryId, factoryId))
        : eq(runs.status, 'INPROGRESS'),
    )
    .all();
  return rows.length;
}

/**
 * Claims the oldest eligible queued run inside an immediate transaction so two
 * workers cannot claim the same row. Returns `null` when nothing is claimable
 * this tick (caps reached or a conditional update lost the race).
 */
export function claimNextRun(db: Db): { id: string } | null {
  return db.transaction(
    (tx) => {
      const txDb = tx as unknown as Db;
      if (countActive(txDb) >= GLOBAL_RUN_CAP) return null;
      const queued = txDb
        .select()
        .from(runs)
        .where(eq(runs.status, 'QUEUED'))
        .all()
        .sort((a, b) => a.queuedAt.localeCompare(b.queuedAt));
      for (const candidate of queued) {
        if (countActive(txDb, candidate.factoryId) >= PER_FACTORY_RUN_CAP) continue;
        if (runIsStageAdvancing(txDb, candidate)) {
          const sibling = txDb
            .select()
            .from(runs)
            .where(
              and(
                eq(runs.workItemId, candidate.workItemId),
                eq(runs.status, 'INPROGRESS'),
              ),
            )
            .all()
            .some((row) => row.id !== candidate.id && runIsStageAdvancing(txDb, row));
          if (sibling) continue;
        }
        const timestamp = new Date().toISOString();
        const result = tx
          .update(runs)
          .set({ status: 'INPROGRESS', startedAt: timestamp, updatedAt: timestamp })
          .where(and(eq(runs.id, candidate.id), eq(runs.status, 'QUEUED')))
          .run();
        if (result.changes === 1) {
          writeAudit(tx, {
            actorUserId: candidate.createdByUserId,
            action: 'run.claimed',
            subjectType: 'run',
            subjectId: candidate.id,
            detail: { uid: candidate.uid, stage: candidate.stage },
          });
          return { id: candidate.id };
        }
      }
      return null;
    },
    { behavior: 'immediate' },
  );
}

export function startRun(db: Db, runId: string, options?: { timeoutMs?: number }): RunDto | null {
  const row = db.select().from(runs).where(eq(runs.id, runId)).get();
  if (!row) return null;
  // A terminal run is finished for good; starting it again would resurrect it.
  if (isTerminalRunStatus(row.status)) return toDto(row);
  const timestamp = new Date().toISOString();
  const timeoutAt =
    options?.timeoutMs != null
      ? new Date(Date.now() + options.timeoutMs).toISOString()
      : row.timeoutAt;
  db.transaction((tx) => {
    tx.update(runs)
      .set({
        status: 'INPROGRESS',
        startedAt: row.startedAt ?? timestamp,
        timeoutAt,
        updatedAt: timestamp,
      })
      .where(eq(runs.id, runId))
      .run();
    writeAudit(tx, {
      actorUserId: row.createdByUserId,
      action: 'run.started',
      subjectType: 'run',
      subjectId: runId,
      detail: { uid: row.uid, stage: row.stage },
    });
  });
  return getRun(db, runId);
}

export interface FinishRunInput {
  status: Extract<RunStatus, 'SUCCEEDED' | 'BLOCKED' | 'FAILED' | 'CANCELLED' | 'INTERRUPTED'>;
  error?: string | null;
  /** Advance the work item on success; omitted for runs that do not advance. */
  advanceTo?: WorkItemStage;
  /** Checkpoint to set alongside the advance (e.g. SPEC_APPROVAL). */
  advanceToCheckpoint?: Checkpoint;
  /** Extra run fields persisted on completion (branch, sha, PR, tokens, cost). */
  branch?: string | null;
  baseBranch?: string | null;
  commitSha?: string | null;
  pullRequestId?: string | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  costCents?: number | null;
}

export function finishRun(
  db: Db,
  events: EventPublisher,
  runId: string,
  input: FinishRunInput,
): RunDto {
  const row = db.select().from(runs).where(eq(runs.id, runId)).get();
  if (!row) throw new AppError('resource_not_found', 'Run not found', 404);
  // Finishing is the only writer of a terminal status, and it applies side
  // effects (work-item transitions, attention items). A second finish — a stale
  // recovery racing a completion, or any repeat call — must not re-apply them.
  if (isTerminalRunStatus(row.status)) return toDto(row);
  const timestamp = new Date().toISOString();
  db.transaction((tx) => {
    tx.update(runs)
      .set({
        status: input.status,
        error: input.error ?? null,
        branch: input.branch ?? row.branch,
        baseBranch: input.baseBranch ?? row.baseBranch,
        commitSha: input.commitSha ?? row.commitSha,
        pullRequestId: input.pullRequestId ?? row.pullRequestId,
        inputTokens: input.inputTokens ?? row.inputTokens,
        outputTokens: input.outputTokens ?? row.outputTokens,
        costCents: input.costCents ?? row.costCents,
        finishedAt: timestamp,
        updatedAt: timestamp,
      })
      .where(eq(runs.id, runId))
      .run();
    writeAudit(tx, {
      actorUserId: row.createdByUserId,
      action: 'run.finished',
      subjectType: 'run',
      subjectId: runId,
      detail: { uid: row.uid, stage: row.stage, status: input.status },
    });
  });

  const factory = db.select().from(factories).where(eq(factories.id, row.factoryId)).get()!;
  events.publish({
    type: 'run.updated',
    factoryId: row.factoryId,
    factoryUid: factory.uid,
    data: { runUid: row.uid, status: input.status },
  });
  recordRunEvent(db, runId, {
    type: 'run.finished',
    title: `Run ${input.status.toLowerCase()}`,
    detail: input.error ?? '',
    payload: { status: input.status },
  });

  // §8.6: a successful run advances, and a blocked review advances too — a
  // blocking review sends the item back to IMPLEMENT so a revision can run.
  // Only the run that owns the item's current stage may move it, so a late or
  // overtaken run cannot double-move an item another run is driving.
  if (
    (input.status === 'SUCCEEDED' || input.status === 'BLOCKED') &&
    input.advanceTo &&
    ownsWorkItemStage(db, row)
  ) {
    transitionWorkItem(db, events, {
      workItemId: row.workItemId,
      actorUserId: null,
      toStage: input.advanceTo,
      toCheckpoint: input.advanceToCheckpoint ?? 'NONE',
      reason:
        input.status === 'SUCCEEDED'
          ? `run ${row.uid} succeeded`
          : `run ${row.uid} blocked and sent back for revision`,
    });
  }
  // §8.6: a failed or blocked run moves the work item to a state a human can
  // retry, unless the run itself advanced the item (the review → implement path)
  // or another run already moved it on. Guard against clobbering an item whose
  // stage has left this run's stage or reached a terminal stage.
  const movesWorkItem =
    input.status === 'FAILED' || (input.status === 'BLOCKED' && !input.advanceTo);
  if (movesWorkItem && shouldFailWorkItem(db, row.workItemId, workItemStageForRunStage(row.stage))) {
    transitionWorkItem(db, events, {
      workItemId: row.workItemId,
      actorUserId: null,
      toStatus: input.status === 'FAILED' ? 'FAILED' : 'BLOCKED',
      toCheckpoint: 'NONE',
      reason: `run ${row.uid} ${input.status.toLowerCase()}`,
    });
  }
  if (movesWorkItem) {
    const workItem = db.select().from(workItems).where(eq(workItems.id, row.workItemId)).get();
    const userId = row.createdByUserId ?? workItem?.requesterUserId ?? null;
    if (userId) {
      createAttention(db, events, {
        userId,
        workItemId: row.workItemId,
        runId: row.id,
        kind: input.status === 'FAILED' ? 'FAILED' : 'BLOCKED',
        metadata: { runUid: row.uid, error: input.error ?? null },
      });
    }
  }
  return getRun(db, runId)!;
}

/**
 * Fails runs left `INPROGRESS` past the timeout, which happens when a worker
 * crashes mid-run. Each recovery writes an event and raises a FAILED attention
 * item so the run is not silently stuck.
 */
export function recoverStaleRuns(
  db: Db,
  events: EventPublisher,
  options: { timeoutMs: number; now?: Date },
): RunDto[] {
  const now = options.now ?? new Date();
  const cutoff = new Date(now.getTime() - options.timeoutMs).toISOString();
  const stale = db
    .select()
    .from(runs)
    .where(eq(runs.status, 'INPROGRESS'))
    .all()
    .filter((row) => (row.startedAt ?? row.createdAt) < cutoff);

  const recovered: RunDto[] = [];
  for (const row of stale) {
    const timestamp = now.toISOString();
    db.transaction((tx) => {
      tx.update(runs)
        .set({
          status: 'FAILED',
          error: 'run timed out and was recovered on startup',
          finishedAt: timestamp,
          updatedAt: timestamp,
        })
        .where(eq(runs.id, row.id))
        .run();
      writeAudit(tx, {
        actorUserId: row.createdByUserId,
        action: 'run.recovered',
        subjectType: 'run',
        subjectId: row.id,
        detail: { uid: row.uid, stage: row.stage, reason: 'stale_timeout' },
      });
    });
    recordRunEvent(db, row.id, {
      type: 'recovery',
      title: 'Run recovered after a timeout',
      detail: 'The run was still INPROGRESS past its timeout and has been failed.',
    });
    // A recovered run is dead: the work item must not stay ACTIVE in its stage
    // with nothing runnable, or it silently looks healthy forever.
    if (shouldFailWorkItem(db, row.workItemId, workItemStageForRunStage(row.stage))) {
      transitionWorkItem(db, events, {
        workItemId: row.workItemId,
        actorUserId: null,
        toStatus: 'FAILED',
        toCheckpoint: 'NONE',
        reason: `run ${row.uid} timed out and was recovered`,
      });
    }
    const workItem = db.select().from(workItems).where(eq(workItems.id, row.workItemId)).get();
    const userId = row.createdByUserId ?? workItem?.requesterUserId ?? null;
    if (userId) {
      createAttention(db, events, {
        userId,
        workItemId: row.workItemId,
        runId: row.id,
        kind: 'FAILED',
        metadata: { runUid: row.uid, recovered: true },
      });
    }
    const factory = db.select().from(factories).where(eq(factories.id, row.factoryId)).get()!;
    events.publish({
      type: 'run.updated',
      factoryId: row.factoryId,
      factoryUid: factory.uid,
      data: { runUid: row.uid, status: 'FAILED', recovered: true },
    });
    recovered.push(getRun(db, row.id)!);
  }
  return recovered;
}
