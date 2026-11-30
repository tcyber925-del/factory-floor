import { and, desc, eq, lt, or } from 'drizzle-orm';
import type { Db } from '../db/client';
import { factories, pullRequests, selfImprovementProposals, workItems } from '../db/schema';
import type {
  PullRequestAuthor,
  PullRequestDto,
  PullRequestListItem,
  PullRequestStatus,
} from '../shared/types';
import { AppError } from '../shared/errors';
import { writeAudit } from './audit';
import { newId, uuid } from './ids';
import { parseJson } from './json';
import type { EventPublisher } from './work-items';

function toDto(row: typeof pullRequests.$inferSelect): PullRequestDto {
  return {
    id: row.id,
    uid: row.uid,
    factoryId: row.factoryId,
    workItemId: row.workItemId,
    runId: row.runId,
    repositoryId: row.repositoryId,
    number: row.number,
    title: row.title,
    body: row.body,
    branch: row.branch,
    baseBranch: row.baseBranch,
    status: row.status as PullRequestStatus,
    authorType: row.authorType as PullRequestAuthor,
    url: row.url,
    diff: row.diff,
    additions: row.additions,
    deletions: row.deletions,
    filesChanged: row.filesChanged,
    checks: parseJson<unknown[]>(row.checks, []),
    humanPushCount: row.humanPushCount,
    createdAt: row.createdAt,
    firstReviewAt: row.firstReviewAt,
    mergedAt: row.mergedAt,
    closedAt: row.closedAt,
  };
}

export function getPr(db: Db, id: string): PullRequestDto | null {
  const row = db.select().from(pullRequests).where(eq(pullRequests.id, id)).get();
  return row ? toDto(row) : null;
}

export function listPrsForWorkItem(db: Db, workItemId: string): PullRequestDto[] {
  return db
    .select()
    .from(pullRequests)
    .where(eq(pullRequests.workItemId, workItemId))
    .all()
    .map(toDto)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export interface ListPrsForFactoryOptions {
  limit: number;
  /** Return rows strictly after this `(createdAt, id)` position. */
  after?: { createdAt: string; id: string } | null;
}

/**
 * One page of a factory's pull requests in `(createdAt, id)` descending order.
 * Fetches `limit + 1` rows so the caller can tell whether another page exists.
 *
 * The SQL ordering and the JS `compareDesc` agree only because both keys are
 * canonical: `createdAt` is an ISO-8601 UTC string (`decodeCursor` normalizes
 * any offset before it reaches here) and `id` is a fixed-width ULID. Changing
 * either format would break the cursor contract.
 */
export function listPrsForFactory(
  db: Db,
  factoryId: string,
  options: ListPrsForFactoryOptions,
): PullRequestListItem[] {
  const conditions = [eq(pullRequests.factoryId, factoryId)];
  const after = options.after;
  if (after) {
    const older = or(
      lt(pullRequests.createdAt, after.createdAt),
      and(eq(pullRequests.createdAt, after.createdAt), lt(pullRequests.id, after.id)),
    );
    if (older) conditions.push(older);
  }
  const rows = db
    .select({
      id: pullRequests.id,
      uid: pullRequests.uid,
      workItemId: pullRequests.workItemId,
      repositoryId: pullRequests.repositoryId,
      number: pullRequests.number,
      title: pullRequests.title,
      branch: pullRequests.branch,
      baseBranch: pullRequests.baseBranch,
      status: pullRequests.status,
      authorType: pullRequests.authorType,
      url: pullRequests.url,
      additions: pullRequests.additions,
      deletions: pullRequests.deletions,
      filesChanged: pullRequests.filesChanged,
      createdAt: pullRequests.createdAt,
    })
    .from(pullRequests)
    .where(and(...conditions))
    .orderBy(desc(pullRequests.createdAt), desc(pullRequests.id))
    .limit(options.limit + 1)
    .all();
  return rows.map((row) => ({
    ...row,
    status: row.status as PullRequestStatus,
    authorType: row.authorType as PullRequestAuthor,
  }));
}

export interface OpenLocalPrInput {
  factoryId: string;
  workItemId: string;
  runId: string | null;
  repositoryId: string;
  title: string;
  body?: string;
  branch: string;
  baseBranch: string;
  diff?: string;
  additions?: number;
  deletions?: number;
  filesChanged?: number;
  authorType?: PullRequestAuthor;
}

export function openLocalPr(db: Db, events: EventPublisher, input: OpenLocalPrInput): PullRequestDto {
  const factory = db.select().from(factories).where(eq(factories.id, input.factoryId)).get();
  if (!factory) throw new AppError('resource_not_found', 'Factory not found', 404);
  const workItem = db.select().from(workItems).where(eq(workItems.id, input.workItemId)).get();
  if (!workItem) throw new AppError('resource_not_found', 'Work item not found', 404);

  const id = newId.pullRequest();
  const uid = uuid();
  const timestamp = new Date().toISOString();
  const existing = db
    .select()
    .from(pullRequests)
    .where(eq(pullRequests.repositoryId, input.repositoryId))
    .all()
    .find(
      (row) =>
        row.branch === input.branch && row.status !== 'MERGED' && row.status !== 'CLOSED',
    );

  // Spec creates the draft PR; implement updates it. One open PR per branch.
  if (existing) {
    db.transaction((tx) => {
      tx.update(pullRequests)
        .set({
          title: input.title,
          body: input.body ?? existing.body,
          status: existing.status === 'DRAFT' ? 'OPEN' : existing.status,
          runId: input.runId ?? existing.runId,
          diff: input.diff ?? existing.diff,
          additions: input.additions ?? existing.additions,
          deletions: input.deletions ?? existing.deletions,
          filesChanged: input.filesChanged ?? existing.filesChanged,
        })
        .where(eq(pullRequests.id, existing.id))
        .run();
      writeAudit(tx, {
        actorUserId: null,
        action: 'pull_request.updated',
        subjectType: 'pull_request',
        subjectId: existing.id,
        detail: {
          uid: existing.uid,
          number: existing.number,
          from: existing.status,
          to: existing.status === 'DRAFT' ? 'OPEN' : existing.status,
          runId: input.runId ?? existing.runId,
        },
      });
    });
    const updated = getPr(db, existing.id)!;
    events.publish({
      type: 'pr.updated',
      factoryId: input.factoryId,
      factoryUid: factory.uid,
      workItemUid: workItem.uid,
      data: { prUid: existing.uid, number: existing.number, status: updated.status },
    });
    return updated;
  }

  db.transaction((tx) => {
    const maxNumber = tx
      .select()
      .from(pullRequests)
      .where(eq(pullRequests.repositoryId, input.repositoryId))
      .all()
      .reduce((max, row) => Math.max(max, row.number), 0);
    tx.insert(pullRequests)
      .values({
        id,
        uid,
        factoryId: input.factoryId,
        workItemId: input.workItemId,
        runId: input.runId,
        repositoryId: input.repositoryId,
        number: maxNumber + 1,
        title: input.title,
        body: input.body ?? '',
        branch: input.branch,
        baseBranch: input.baseBranch,
        status: 'DRAFT',
        authorType: input.authorType ?? 'AGENT',
        diff: input.diff ?? '',
        additions: input.additions ?? 0,
        deletions: input.deletions ?? 0,
        filesChanged: input.filesChanged ?? 0,
        createdAt: timestamp,
      })
      .run();
    writeAudit(tx, {
      actorUserId: null,
      action: 'pull_request.opened',
      subjectType: 'pull_request',
      subjectId: id,
      detail: { uid, number: maxNumber + 1, branch: input.branch },
    });
  });
  const pr = getPr(db, id)!;
  events.publish({
    type: 'pr.updated',
    factoryId: input.factoryId,
    factoryUid: factory.uid,
    workItemUid: workItem.uid,
    data: { prUid: uid, number: pr.number, status: pr.status },
  });
  return pr;
}

export function updatePrStatus(
  db: Db,
  events: EventPublisher,
  id: string,
  status: PullRequestStatus,
  actorUserId: string | null = null,
): PullRequestDto {
  const row = db.select().from(pullRequests).where(eq(pullRequests.id, id)).get();
  if (!row) throw new AppError('resource_not_found', 'Pull request not found', 404);
  const timestamp = new Date().toISOString();
  db.transaction((tx) => {
    tx.update(pullRequests)
      .set({
        status,
        firstReviewAt: row.firstReviewAt ?? (status === 'OPEN' ? timestamp : null),
        mergedAt: status === 'MERGED' ? timestamp : row.mergedAt,
        closedAt: status === 'CLOSED' ? timestamp : row.closedAt,
      })
      .where(eq(pullRequests.id, id))
      .run();
    writeAudit(tx, {
      actorUserId,
      action: 'pull_request.status_changed',
      subjectType: 'pull_request',
      subjectId: id,
      detail: { uid: row.uid, from: row.status, to: status },
    });
    if (status === 'MERGED' || status === 'CLOSED') {
      const proposals = tx
        .select()
        .from(selfImprovementProposals)
        .where(eq(selfImprovementProposals.pullRequestId, id))
        .all();
      for (const proposal of proposals) {
        if (proposal.status === status) continue;
        tx.update(selfImprovementProposals)
          .set({ status })
          .where(eq(selfImprovementProposals.id, proposal.id))
          .run();
        writeAudit(tx, {
          actorUserId,
          action: 'self_improvement.proposal_status_changed',
          subjectType: 'self_improvement_proposal',
          subjectId: proposal.id,
          detail: { uid: proposal.uid, from: proposal.status, to: status, pullRequestUid: row.uid },
        });
      }
    }
  });
  const factory = db.select().from(factories).where(eq(factories.id, row.factoryId)).get()!;
  const workItem = db.select().from(workItems).where(eq(workItems.id, row.workItemId)).get()!;
  const pr = getPr(db, id)!;
  events.publish({
    type: 'pr.updated',
    factoryId: row.factoryId,
    factoryUid: factory.uid,
    workItemUid: workItem.uid,
    data: { prUid: row.uid, number: row.number, status },
  });
  return pr;
}

/** Records a human push to the PR branch; used to detect agent-frozen branches. */
export function recordHumanPush(db: Db, id: string): PullRequestDto {
  const row = db.select().from(pullRequests).where(eq(pullRequests.id, id)).get();
  if (!row) throw new AppError('resource_not_found', 'Pull request not found', 404);
  db.transaction((tx) => {
    tx.update(pullRequests)
      .set({ humanPushCount: row.humanPushCount + 1, authorType: 'HUMAN' })
      .where(eq(pullRequests.id, id))
      .run();
    writeAudit(tx, {
      actorUserId: null,
      action: 'pull_request.human_push',
      subjectType: 'pull_request',
      subjectId: id,
      detail: { uid: row.uid, humanPushCount: row.humanPushCount + 1 },
    });
  });
  return getPr(db, id)!;
}
