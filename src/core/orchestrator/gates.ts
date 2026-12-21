import { eq } from 'drizzle-orm';
import type { Db } from '../../db/client';
import { pullRequests, questions, specReviews } from '../../db/schema';
import type { Checkpoint, SpecReviewStatus, WorkItemStage } from '../../shared/types';
import { AppError } from '../../shared/errors';
import { writeAudit } from '../audit';
import { newId } from '../ids';

export interface SpecReviewRow {
  id: string;
  workItemId: string;
  runId: string | null;
  artifactId: string | null;
  status: SpecReviewStatus;
  comment: string | null;
  createdAt: string;
  resolvedAt: string | null;
}

function toSpecReview(row: typeof specReviews.$inferSelect): SpecReviewRow {
  return {
    id: row.id,
    workItemId: row.workItemId,
    runId: row.runId,
    artifactId: row.artifactId,
    status: row.status as SpecReviewStatus,
    comment: row.comment,
    createdAt: row.createdAt,
    resolvedAt: row.resolvedAt,
  };
}

export function latestSpecReview(db: Db, workItemId: string): SpecReviewRow | null {
  const rows = db
    .select()
    .from(specReviews)
    .where(eq(specReviews.workItemId, workItemId))
    .all()
    .map(toSpecReview)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return rows[0] ?? null;
}

/**
 * The spec is approved only when the *latest* review says so: a later
 * CHANGES_REQUESTED supersedes an earlier APPROVED, so an old approval must not
 * keep the IMPLEMENT gate open.
 */
export function hasApprovedSpec(db: Db, workItemId: string): boolean {
  return latestSpecReview(db, workItemId)?.status === 'APPROVED';
}

export interface CreateSpecReviewInput {
  workItemId: string;
  runId?: string | null;
  artifactId?: string | null;
  status?: SpecReviewStatus;
  requestedBy?: string | null;
  comment?: string | null;
}

export function createSpecReview(db: Db, input: CreateSpecReviewInput): SpecReviewRow {
  const id = newId.specReview();
  const timestamp = new Date().toISOString();
  const status = input.status ?? 'PENDING';
  db.transaction((tx) => {
    tx.insert(specReviews)
      .values({
        id,
        workItemId: input.workItemId,
        runId: input.runId ?? null,
        artifactId: input.artifactId ?? null,
        status,
        requestedBy: input.requestedBy ?? null,
        comment: input.comment ?? null,
        createdAt: timestamp,
        resolvedAt: status !== 'PENDING' ? timestamp : null,
      })
      .run();
    writeAudit(tx, {
      actorUserId: input.requestedBy ?? null,
      action: 'spec_review.created',
      subjectType: 'spec_review',
      subjectId: id,
      detail: { workItemId: input.workItemId, runId: input.runId ?? null, status },
    });
    if (status !== 'PENDING') {
      writeAudit(tx, {
        actorUserId: input.requestedBy ?? null,
        action: 'spec_review.resolved',
        subjectType: 'spec_review',
        subjectId: id,
        detail: { workItemId: input.workItemId, status },
      });
    }
  });
  return toSpecReview(db.select().from(specReviews).where(eq(specReviews.id, id)).get()!);
}

export function resolveSpecReview(
  db: Db,
  id: string,
  status: Exclude<SpecReviewStatus, 'PENDING'>,
  resolvedBy: string | null,
  comment?: string | null,
): SpecReviewRow {
  const row = db.select().from(specReviews).where(eq(specReviews.id, id)).get();
  if (!row) throw new AppError('resource_not_found', 'Spec review not found', 404);
  db.transaction((tx) => {
    tx.update(specReviews)
      .set({ status, resolvedBy, comment: comment ?? row.comment, resolvedAt: new Date().toISOString() })
      .where(eq(specReviews.id, id))
      .run();
    writeAudit(tx, {
      actorUserId: resolvedBy,
      action: 'spec_review.resolved',
      subjectType: 'spec_review',
      subjectId: id,
      detail: { workItemId: row.workItemId, status },
    });
  });
  return toSpecReview(db.select().from(specReviews).where(eq(specReviews.id, id)).get()!);
}

export interface QuestionRow {
  id: string;
  workItemId: string;
  runId: string | null;
  agentId: string | null;
  question: string;
  status: 'PENDING' | 'ANSWERED';
  answer: string | null;
  createdAt: string;
  answeredAt: string | null;
}

function toQuestion(row: typeof questions.$inferSelect): QuestionRow {
  return {
    id: row.id,
    workItemId: row.workItemId,
    runId: row.runId,
    agentId: row.agentId,
    question: row.question,
    status: row.status as 'PENDING' | 'ANSWERED',
    answer: row.answer,
    createdAt: row.createdAt,
    answeredAt: row.answeredAt,
  };
}

export function createQuestion(db: Db, input: {
  workItemId: string;
  runId?: string | null;
  agentId?: string | null;
  question: string;
}): QuestionRow {
  const id = newId.question();
  db.transaction((tx) => {
    tx.insert(questions)
      .values({
        id,
        workItemId: input.workItemId,
        runId: input.runId ?? null,
        agentId: input.agentId ?? null,
        question: input.question,
        status: 'PENDING',
        createdAt: new Date().toISOString(),
      })
      .run();
    writeAudit(tx, {
      actorUserId: null,
      action: 'question.created',
      subjectType: 'question',
      subjectId: id,
      detail: { workItemId: input.workItemId, runId: input.runId ?? null },
    });
  });
  return toQuestion(db.select().from(questions).where(eq(questions.id, id)).get()!);
}

export function pendingQuestion(db: Db, workItemId: string): QuestionRow | null {
  const rows = db
    .select()
    .from(questions)
    .where(eq(questions.workItemId, workItemId))
    .all()
    .map(toQuestion)
    .filter((row) => row.status === 'PENDING')
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return rows[0] ?? null;
}

export function answerQuestion(db: Db, id: string, answer: string, answeredBy: string): QuestionRow {
  const row = db.select().from(questions).where(eq(questions.id, id)).get();
  if (!row) throw new AppError('resource_not_found', 'Question not found', 404);
  if (row.status === 'ANSWERED') {
    throw new AppError('conflict', 'This question has already been answered', 409);
  }
  db.transaction((tx) => {
    tx.update(questions)
      .set({ status: 'ANSWERED', answer, answeredBy, answeredAt: new Date().toISOString() })
      .where(eq(questions.id, id))
      .run();
    writeAudit(tx, {
      actorUserId: answeredBy,
      action: 'question.answered',
      subjectType: 'question',
      subjectId: id,
      detail: { workItemId: row.workItemId },
    });
  });
  return toQuestion(db.select().from(questions).where(eq(questions.id, id)).get()!);
}

/** Alias kept for the plan's interface name; resolves a pending question. */
export const resolveQuestion = answerQuestion;

/** The most recent non-terminal pull request for a work item, if any. */
export function openPrForWorkItem(db: Db, workItemId: string): typeof pullRequests.$inferSelect | null {
  const rows = db
    .select()
    .from(pullRequests)
    .where(eq(pullRequests.workItemId, workItemId))
    .all()
    .filter((row) => row.status !== 'MERGED' && row.status !== 'CLOSED')
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return rows[0] ?? null;
}

/**
 * §8.4 gate checks. These decide whether the next dispatch is allowed; the
 * routes call them before mutating, and the worker calls them before enqueueing.
 */
export function requireSpecApproval(db: Db, workItemId: string): boolean {
  return !hasApprovedSpec(db, workItemId);
}

export type DispatchGate = 'benchmark' | 'human_checkpoint' | 'spec_approval';

export interface DispatchGateInput {
  workItemId: string;
  stage: WorkItemStage;
  checkpoint: Checkpoint;
  status: string;
  isBenchmark: boolean;
}

/**
 * The gate that stops the dispatcher from advancing a work item, or `null` when
 * it may dispatch. `nextDispatchFor` and `retryBlockReason` share this one
 * predicate, so a gate added here applies to a retry too; each caller renders
 * its own message for the gate.
 */
export function dispatchGateFor(db: Db, input: DispatchGateInput): DispatchGate | null {
  if (input.isBenchmark) return 'benchmark';
  if (input.status === 'WAITING_ON_HUMAN' && input.checkpoint !== 'NONE') return 'human_checkpoint';
  if (input.stage === 'IMPLEMENT' && requireSpecApproval(db, input.workItemId)) return 'spec_approval';
  return null;
}

export function requirePrReview(db: Db, workItemId: string): boolean {
  return openPrForWorkItem(db, workItemId) !== null;
}

export function requireMerge(db: Db, workItemId: string): typeof pullRequests.$inferSelect | null {
  return openPrForWorkItem(db, workItemId);
}
