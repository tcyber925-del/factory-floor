import { and, eq, inArray } from 'drizzle-orm';
import type { Db } from '../db/client';
import { agents, factories, runs, workItems } from '../db/schema';
import type {
  AttentionKind,
  Checkpoint,
  RunDto,
  RunSource,
  RunStage,
  RunStatus,
  WorkItemStage,
} from '../shared/types';
import { AppError } from '../shared/errors';
import { writeAudit } from './audit';
import { createAttention } from './attention';
import { normalizeModelOrHarness } from './defaults';
import { newId, uuid } from './ids';
import { parseJson } from './json';
import { dispatchGateFor, type DispatchGate } from './orchestrator/gates';
import { isBenchmarkWorkItem } from './orchestrator/lifecycle';
import { insertRunEvent, publishRunEvent, recordRunEvent, type RecordRunEventInput } from './run-events';
import { isTerminalStage, transitionWorkItem, type EventPublisher } from './work-items';

export { recordRunEvent, listRunEvents } from './run-events';

export const GLOBAL_RUN_CAP = 3;
export const PER_FACTORY_RUN_CAP = 2;
const ACTIVE_STATUSES: RunStatus[] = ['QUEUED', 'INPROGRESS'];
const TERMINAL_STATUSES: RunStatus[] = ['SUCCEEDED', 'BLOCKED', 'FAILED', 'CANCELLED', 'INTERRUPTED'];

export type RunFinishedListener = (run: RunDto) => void;

const runFinishedListeners = new Set<RunFinishedListener>();

/**
 * Registers a post-commit listener for a completed run. Returns an unsubscribe
 * function so a server instance can detach its listeners when it closes.
 *
 * Ordering: the run row and its audit row are committed, `run.updated` is
 * published, then the listener runs, then work-item transition/attention side
 * effects. A listener must not assume those transitions have run. An exception
 * is logged and swallowed, so a listener can never fail a durable run.
 */
export function onRunFinished(listener: RunFinishedListener): () => void {
  runFinishedListeners.add(listener);
  return () => {
    runFinishedListeners.delete(listener);
  };
}

function emitRunFinished(run: RunDto): void {
  for (const listener of [...runFinishedListeners]) {
    try {
      listener(run);
    } catch (error) {
      console.error('[runs] run-finished listener failed:', error);
    }
  }
}

export function isTerminalRunStatus(status: string): boolean {
  return TERMINAL_STATUSES.includes(status as RunStatus);
}

/**
 * True for the demo rows `seed-runs.ts` writes. They exist to render a plausible
 * history, but no worker will ever execute or finish them, so counting them as
 * active would leak execution slots, block their item's gates, and let startup
 * recovery turn the demo's checkpoints FAILED.
 */
export function isSeededRunRow(row: { metadata: string }): boolean {
  return parseJson<Record<string, unknown>>(row.metadata, {}).seeded === true;
}

export interface StageAdvancingInput {
  source: RunSource;
  parentRunId?: string | null;
  agentType?: string | null;
  /**
   * The run this one retries, resolved by the caller that can read the database.
   * A RETRY inherits its parent's classification, so a retried root foreman
   * intake run stays exempt from the one-advancing-run guard.
   */
  parent?: StageAdvancingInput | null;
}

/**
 * A stage-advancing run moves the work item. A VERIFY child run does not, and
 * neither does a foreman parent run (a root run whose agent is the factory
 * foreman), so either can run alongside the stage-advancing run.
 */
export function isStageAdvancing(run: StageAdvancingInput): boolean {
  if (run.source === 'RETRY' && run.parent) return isStageAdvancing(run.parent);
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

function agentTypeOf(db: Db, agentId: string): string | null {
  return db.select().from(agents).where(eq(agents.id, agentId)).get()?.agentType ?? null;
}

/**
 * Resolves a run row into its classification input, following the RETRY chain
 * so a retry is classified by the run it ultimately replaces.
 */
function stageAdvancingInputFor(db: Db, row: typeof runs.$inferSelect): StageAdvancingInput {
  const input: StageAdvancingInput = {
    source: row.source as RunSource,
    parentRunId: row.parentRunId,
    agentType: agentTypeOf(db, row.agentId),
  };
  if (input.source !== 'RETRY' || !row.parentRunId) return input;
  const parent = db.select().from(runs).where(eq(runs.id, row.parentRunId)).get();
  return parent ? { ...input, parent: stageAdvancingInputFor(db, parent) } : input;
}

function runIsStageAdvancing(db: Db, row: typeof runs.$inferSelect): boolean {
  return isStageAdvancing(stageAdvancingInputFor(db, row));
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

/**
 * True when the work item is still sitting in the stage this run reports on, so
 * this run is the one entitled to move it. Exemption from the concurrency guard
 * is a separate question: the foreman's intake run drives TRIAGE even though it
 * is exempt, and a VERIFY child reports against REVIEW without owning it.
 */
function ownsWorkItemStage(db: Db, row: typeof runs.$inferSelect): boolean {
  if (row.source === 'VERIFY') return false;
  return shouldFailWorkItem(db, row.workItemId, workItemStageForRunStage(row.stage));
}

/**
 * §8.3: intake creates a *foreman* run at stage TRIAGE, so a TRIAGE run may be
 * owned by either a dedicated triage agent or the foreman that routes it.
 */
const AGENT_TYPES_FOR_STAGE: Record<RunStage, string[]> = {
  TRIAGE: ['TRIAGE', 'FOREMAN'],
  SPEC: ['SPEC'],
  IMPLEMENT: ['IMPLEMENT'],
  REVIEW: ['REVIEW'],
  VERIFY: ['VERIFY'],

};

/**
 * A run row without its prompt. `GET /api/v1/agent/runs` returns these: a page
 * of up to 100 full `RunDto`s would ship megabytes of prompt text. The detail
 * route keeps the prompt.
 */
export interface RunListItem {
  id: string;
  uid: string;
  factoryId: string;
  workItemId: string;
  workItemUid: string;
  workItemTitle: string;
  title: string;
  stage: RunStage;
  status: RunStatus;
  source: RunSource;
  harness: string;
  inputTokens: number | null;
  outputTokens: number | null;
  costCents: number | null;
  createdAt: string;
  updatedAt: string;
  queuedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

/** The run columns the list projects, plus the work item fields it joins in. */
export type RunListRow = Pick<
  typeof runs.$inferSelect,
  | 'id'
  | 'uid'
  | 'factoryId'
  | 'workItemId'
  | 'title'
  | 'stage'
  | 'status'
  | 'source'
  | 'harness'
  | 'inputTokens'
  | 'outputTokens'
  | 'costCents'
  | 'createdAt'
  | 'updatedAt'
  | 'queuedAt'
  | 'startedAt'
  | 'finishedAt'
> & { workItemUid: string; workItemTitle: string };

export function toRunListItem(row: RunListRow): RunListItem {
  return {
    ...row,
    stage: row.stage as RunStage,
    status: row.status as RunStatus,
    source: row.source as RunSource,
  };
}

export function toRunDto(row: typeof runs.$inferSelect): RunDto {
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
    harness: normalizeModelOrHarness(row.harness) ?? 'demo',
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
  return row ? toRunDto(row) : null;
}

export function getRunByUid(db: Db, uid: string): RunDto | null {
  const row = db.select().from(runs).where(eq(runs.uid, uid)).get();
  return row ? toRunDto(row) : null;
}

export function listRunsForWorkItem(db: Db, workItemId: string): RunDto[] {
  return db
    .select()
    .from(runs)
    .where(eq(runs.workItemId, workItemId))
    .all()
    .map(toRunDto)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** Runs of a work item that are still QUEUED or INPROGRESS, excluding seeded demo rows. */
export function activeRunsForWorkItem(db: Db, workItemId: string): RunDto[] {
  return db
    .select()
    .from(runs)
    .where(and(eq(runs.workItemId, workItemId), inArray(runs.status, ACTIVE_STATUSES)))
    .all()
    .filter((row) => !isSeededRunRow(row))
    .map(toRunDto);
}

/**
 * Flags a run for cancellation; the worker or the caller finishes it. The flag
 * and its audit row commit together, so a request is never recorded without a
 * trail (and never audited without taking effect).
 */
export function requestRunCancel(db: Db, runId: string, actorUserId: string | null = null): RunDto | null {
  const row = db.select().from(runs).where(eq(runs.id, runId)).get();
  if (!row) return null;
  db.transaction((tx) => {
    tx.update(runs).set({ cancelRequested: true }).where(eq(runs.id, runId)).run();
    writeAudit(tx, {
      actorUserId,
      action: 'run.cancel_requested',
      subjectType: 'run',
      subjectId: runId,
      detail: { uid: row.uid, stage: row.stage },
    });
  });
  return toRunDto({ ...row, cancelRequested: true });
}

/**
 * True when a stage-advancing run is already QUEUED or INPROGRESS. Exposed so a
 * caller that mutates a gate first can refuse the same conflict `enqueueRun`
 * would, instead of committing the gate and then failing the dispatch.
 */
export function hasActiveStageAdvancingRun(db: Db, workItemId: string): boolean {
  return db
    .select()
    .from(runs)
    .where(and(eq(runs.workItemId, workItemId), inArray(runs.status, ACTIVE_STATUSES)))
    .all()
    .filter((row) => !isSeededRunRow(row))
    .some((row) => runIsStageAdvancing(db, row));
}

export interface RunEventLink {
  /** The new run, or the run named by `parentRunId`. */
  target: 'self' | 'parent';
  event: RecordRunEventInput;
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
  branch?: string | null;
  baseBranch?: string | null;
  /**
   * Extra timeline entries committed with the run row, its audit row, and its
   * own `created` event. Called with the new run so a linking event can name it.
   * They are published after the commit, in order, after `created`.
   */
  linkedEvents?: (run: { id: string; uid: string }) => RunEventLink[];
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
  const expectedTypes = AGENT_TYPES_FOR_STAGE[input.stage];
  if (!expectedTypes.includes(agent.agentType)) {
    throw new AppError(
      'invalid_request',
      `Agent type ${agent.agentType} cannot run a ${input.stage} stage`,
      400,
    );
  }

  const source: RunSource = input.source ?? 'MANUAL';
  const parentRunId = input.parentRunId ?? null;
  const parentRow = parentRunId
    ? db.select().from(runs).where(eq(runs.id, parentRunId)).get()
    : undefined;
  const incomingAdvances = isStageAdvancing({
    source,
    parentRunId,
    agentType: agent.agentType,
    parent: parentRow ? stageAdvancingInputFor(db, parentRow) : null,
  });
  if (incomingAdvances && hasActiveStageAdvancingRun(db, input.workItemId)) {
    throw new AppError('conflict', 'This work item already has an active run', 409);
  }

  const id = newId.run();
  const uid = uuid();
  const timestamp = new Date().toISOString();
  const harness = normalizeModelOrHarness(input.harness) ?? normalizeModelOrHarness(agent.harness) ?? 'demo';
  const linkedEvents = (input.linkedEvents?.({ id, uid }) ?? []).map((link) => {
    if (link.target === 'self') return { runId: id, event: link.event };
    if (!parentRunId) {
      throw new AppError('invalid_request', 'A parent run event needs a parent run', 400);
    }
    return { runId: parentRunId, event: link.event };
  });
  const written = db.transaction((tx) => {
    tx.insert(runs)
      .values({
        id,
        uid,
        factoryId: input.factoryId,
        workItemId: input.workItemId,
        parentRunId,
        agentId: input.agentId,
        title: input.title,
        prompt: input.prompt,
        stage: input.stage,
        status: 'QUEUED',
        source,
        createdByUserId: input.createdByUserId ?? null,
        harness,
        branch: input.branch ?? null,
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
    // The run, its audit row, and its whole timeline commit together, so a
    // failure cannot leave a run without the events that explain it.
    const entries = [
      {
        runId: id,
        event: insertRunEvent(tx, id, {
          type: 'created',
          title: `Run queued for ${input.stage}`,
          payload: { stage: input.stage, source },
        }),
      },
    ];
    for (const link of linkedEvents) {
      entries.push({ runId: link.runId, event: insertRunEvent(tx, link.runId, link.event) });
    }
    return entries;
  });
  // The lifecycle event goes out before the run events so a stream sees
  // run.created, then run.event, then run.updated in causal order.
  events.publish({
    type: 'run.created',
    factoryId: input.factoryId,
    factoryUid: factory.uid,
    workItemUid: workItem.uid,
    data: { runUid: uid, stage: input.stage },
  });
  for (const entry of written) publishRunEvent(db, events, entry.runId, entry.event);
  return getRun(db, id)!;
}

const RETRY_GATE_MESSAGES: Record<DispatchGate, string> = {
  benchmark: 'Benchmark trial runs cannot be retried',
  human_checkpoint: 'Work item is waiting on a human checkpoint; resolve it before retrying',
  spec_approval: 'Work item has no approved spec; approve the spec before retrying IMPLEMENT',
};

/**
 * Why a run cannot be retried, or `null` when it can. A retry re-dispatches the
 * same stage, so it needs a FAILED run that still owns its item's stage: a live
 * run already holds the stage, a stopped run was ended by a person, and a
 * VERIFY child reports against REVIEW without owning it. The dispatcher's gates
 * apply to a retry too (`dispatchGateFor`), so a retry cannot jump a checkpoint
 * or an unapproved spec, and a new dispatcher gate applies here automatically.
 */
export function retryBlockReason(db: Db, run: RunDto): string | null {
  // Status first: a seeded run that has not failed is refused for its status,
  // not for being seeded.
  if (run.status !== 'FAILED') {
    return `Run is ${run.status}; only a FAILED run can be retried`;
  }
  const row = db.select().from(runs).where(eq(runs.id, run.id)).get();
  if (row && isSeededRunRow(row)) {
    return 'Seeded demo runs cannot be retried';
  }
  if (run.source === 'VERIFY') {
    return 'A VERIFY run is a review sub-run, so it cannot be retried';
  }
  // The dispatcher only routes through enabled agents, so a retry must not
  // hand new work to an agent that a definition update retired.
  const agent = db.select().from(agents).where(eq(agents.id, run.agentId)).get();
  if (!agent) return 'Agent not found; the retry has no agent to run it';
  if (!agent.enabled) return 'Agent is disabled; enable it before retrying';
  const item = db.select().from(workItems).where(eq(workItems.id, run.workItemId)).get();
  if (!item) throw new AppError('resource_not_found', 'Work item not found', 404);
  if (item.status === 'COMPLETE' || item.status === 'CANCELLED') {
    return `Work item is already ${item.status}`;
  }
  if (item.stage !== run.stage) {
    return `Work item has moved to ${item.stage}; a retry of ${run.stage} would not apply`;
  }
  const gate = dispatchGateFor(db, {
    workItemId: item.id,
    stage: item.stage as WorkItemStage,
    checkpoint: item.checkpoint as Checkpoint,
    status: item.status,
    isBenchmark: isBenchmarkWorkItem(item.sourceRef),
  });
  return gate ? RETRY_GATE_MESSAGES[gate] : null;
}

export interface RetryRunInput {
  run: RunDto;
  actorUserId: string | null;
}

/**
 * Re-dispatches a failed run as a RETRY child of that run. The title and prompt
 * are copied unchanged, so recovery never renames the work item or stacks a
 * `Follow-up on …` prefix the way a follow-up does. The parent link and the
 * events on both runs carry the relationship, and both events commit with the
 * retry run so a crash cannot leave one without the other.
 */
export function retryRun(db: Db, events: EventPublisher, input: RetryRunInput): RunDto {
  const blocker = retryBlockReason(db, input.run);
  if (blocker) throw new AppError('conflict', blocker, 409);
  return enqueueRun(db, events, {
    factoryId: input.run.factoryId,
    workItemId: input.run.workItemId,
    agentId: input.run.agentId,
    stage: input.run.stage,
    title: input.run.title,
    prompt: input.run.prompt,
    source: 'RETRY',
    parentRunId: input.run.id,
    createdByUserId: input.actorUserId,
    harness: input.run.harness,
    branch: input.run.branch,
    baseBranch: input.run.baseBranch,
    metadata: { retryOf: input.run.uid },
    linkedEvents: (retry) => [
      {
        target: 'parent',
        event: { type: 'retry', title: 'Retry queued', payload: { runUid: retry.uid } },
      },
      {
        target: 'self',
        event: {
          type: 'retry',
          title: 'Retry of a failed run',
          payload: { parentRunUid: input.run.uid },
        },
      },
    ],
  });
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
  // Seeded demo rows are never executed, so they must not consume a slot.
  return rows.filter((row) => !isSeededRunRow(row)).length;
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
            .some(
              (row) =>
                row.id !== candidate.id && !isSeededRunRow(row) && runIsStageAdvancing(txDb, row),
            );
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
  if (isTerminalRunStatus(row.status)) return toRunDto(row);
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
  /** Who finished the run, for the audit row. The worker leaves this null. */
  actorUserId?: string | null;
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
  if (isTerminalRunStatus(row.status)) return toRunDto(row);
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
      actorUserId: input.actorUserId ?? row.createdByUserId,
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
  recordRunEvent(
    db,
    runId,
    {
      type: 'run.finished',
      title: `Run ${input.status.toLowerCase()}`,
      detail: input.error ?? '',
      payload: { status: input.status },
    },
    events,
  );

  // Both lifecycle events are out and the run is durable. The hook runs before
  // the work-item side effects so a side-effect failure cannot suppress it.
  emitRunFinished(getRun(db, runId)!);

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
  //
  // A cancelled or interrupted run also stops without advancing, so leaving the
  // item ACTIVE would strand it: nothing claims anything but QUEUED. But §9.4
  // reserves CANCELLED for a human cancelling the *work item*, so a stopped run
  // hands the item back to a human instead — `WAITING_ON_HUMAN` with a QUESTION
  // attention, the same state an interrupt is documented to produce.
  const stopped = input.status === 'CANCELLED' || input.status === 'INTERRUPTED';
  const movesWorkItem =
    input.status === 'FAILED' || stopped || (input.status === 'BLOCKED' && !input.advanceTo);
  const ownsItemStage = shouldFailWorkItem(db, row.workItemId, workItemStageForRunStage(row.stage));
  const applySideEffects = movesWorkItem && ownsItemStage;
  if (applySideEffects) {
    transitionWorkItem(db, events, {
      workItemId: row.workItemId,
      actorUserId: null,
      toStatus: stopped ? 'WAITING_ON_HUMAN' : input.status === 'FAILED' ? 'FAILED' : 'BLOCKED',
      toCheckpoint: stopped ? 'QUESTION' : 'NONE',
      reason: `run ${row.uid} ${input.status.toLowerCase()}`,
    });
  }
  // Failure and a blocked handoff both need a human; a stopped run needs one to
  // steer it back, so it raises a QUESTION rather than a BLOCKED item that
  // would read as a defect.
  const attentionKind: AttentionKind | null = stopped
    ? 'QUESTION'
    : input.status === 'FAILED'
      ? 'FAILED'
      : input.status === 'BLOCKED'
        ? 'BLOCKED'
        : null;
  if (attentionKind && applySideEffects) {
    const workItem = db.select().from(workItems).where(eq(workItems.id, row.workItemId)).get();
    const userId = row.createdByUserId ?? workItem?.requesterUserId ?? null;
    if (userId) {
      createAttention(db, events, {
        userId,
        workItemId: row.workItemId,
        runId: row.id,
        kind: attentionKind,
        metadata: { runUid: row.uid, error: input.error ?? null, status: input.status },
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
    // A seeded demo run is never executing, so recovery must leave it alone;
    // failing it would wipe the checkpoint the demo advertises.
    .filter((row) => !isSeededRunRow(row))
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
    const factory = db.select().from(factories).where(eq(factories.id, row.factoryId)).get()!;
    events.publish({
      type: 'run.updated',
      factoryId: row.factoryId,
      factoryUid: factory.uid,
      data: { runUid: row.uid, status: 'FAILED', recovered: true },
    });
    recordRunEvent(
      db,
      row.id,
      {
        type: 'recovery',
        title: 'Run recovered after a timeout',
        detail: 'The run was still INPROGRESS past its timeout and has been failed.',
      },
      events,
    );
    // The FAILED row is durable and the lifecycle events are out. Refresh the
    // cache before the work-item side effects, which may fail independently.
    emitRunFinished(getRun(db, row.id)!);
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
    recovered.push(getRun(db, row.id)!);
  }
  return recovered;
}
