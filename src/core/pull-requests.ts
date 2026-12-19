import { and, desc, eq, lt, or } from 'drizzle-orm';
import type { Db } from '../db/client';
import {
  factories,
  pullRequests,
  repositories,
  selfImprovementProposals,
  workItems,
} from '../db/schema';
import type {
  PullRequestAuthor,
  PullRequestDto,
  PullRequestListItem,
  PullRequestStatus,
} from '../shared/types';
import { AppError } from '../shared/errors';
import { writeAudit } from './audit';
import { assertPushableBranch, canonicalGithubRemote, pushBranch } from './git';
import { newId, uuid } from './ids';
import { parseJson } from './json';
import {
  fetchForgeChecks,
  fetchForgePr,
  forgePrEnabled,
  markForgePrReady,
  openForgePr,
  type ForgePr,
  type ForgePrState,
} from './live/forge';
import { redact } from './live/http';
import { isBenchmarkWorkItem } from './orchestrator/lifecycle';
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
  /** Existing forge PR opened by a live harness; the local row adopts it. */
  url?: string | null;
  number?: number | null;
  /** True when the adopted PR is a draft; the local row stays DRAFT. */
  draft?: boolean;
}

/**
 * Stamps `first_review_at` the first time a row is written as `OPEN`. Every
 * write path that can produce `OPEN` calls this, so a PR adopted from the forge
 * is not skipped by the review-stage medians in `metrics.ts`. An existing stamp
 * is never replaced.
 */
function firstReviewAtOnOpen(
  next: PullRequestStatus,
  current: string | null,
  timestamp: string,
): string | null {
  if (current !== null) return current;
  return next === 'OPEN' ? timestamp : null;
}

function nextPrNumber(
  siblings: Array<{ id: string; number: number }>,
  existingId: string | null,
  requested: number | null | undefined,
  fallback: number,
): number {
  const taken = new Set(
    siblings.filter((row) => row.id !== existingId).map((row) => row.number),
  );
  let number = requested ?? fallback;
  while (taken.has(number)) number += 1;
  return number;
}

/** The one reusable row per repository/branch: closed and merged rows are history. */
function findReusableRow(
  db: Db,
  repositoryId: string,
  branch: string,
): typeof pullRequests.$inferSelect | undefined {
  return db
    .select()
    .from(pullRequests)
    .where(eq(pullRequests.repositoryId, repositoryId))
    .all()
    .find((row) => row.branch === branch && row.status !== 'MERGED' && row.status !== 'CLOSED');
}

/**
 * What the current write did to the row, so a failed forge call can undo only
 * its own changes: a pre-existing review stamp is never cleared by a later
 * promotion that fails.
 */
export interface ForgePromotion {
  /** This call left the row OPEN when it was not OPEN before. */
  opened: boolean;
  /** This call created the first-review stamp; the row had none before. */
  stampAdded: boolean;
}

export function openLocalPr(db: Db, events: EventPublisher, input: OpenLocalPrInput): PullRequestDto {
  const factory = db.select().from(factories).where(eq(factories.id, input.factoryId)).get();
  if (!factory) throw new AppError('resource_not_found', 'Factory not found', 404);
  const workItem = db.select().from(workItems).where(eq(workItems.id, input.workItemId)).get();
  if (!workItem) throw new AppError('resource_not_found', 'Work item not found', 404);

  const id = newId.pullRequest();
  const uid = uuid();
  const timestamp = new Date().toISOString();
  const existing = findReusableRow(db, input.repositoryId, input.branch);

  // Spec creates the draft PR; implement updates it. One open PR per branch.
  if (existing) {
    db.transaction((tx) => {
      const siblings = tx
        .select({ id: pullRequests.id, number: pullRequests.number })
        .from(pullRequests)
        .where(eq(pullRequests.repositoryId, input.repositoryId))
        .all();
      const number = nextPrNumber(siblings, existing.id, input.number, existing.number);
      const opensLocally =
        !input.url &&
        existing.status === 'DRAFT' &&
        existing.url === null &&
        !existing.forgeDraftIntent;
      const promotesForgeDraft =
        !input.url && input.draft === false && existing.status === 'DRAFT';
      const promotesToOpen = opensLocally || promotesForgeDraft;
      const status = input.url
        ? input.draft === true
          ? 'DRAFT'
          : input.draft === false
            ? existing.status === 'DRAFT' || existing.status === 'OPEN'
              ? 'OPEN'
              : existing.status
            : existing.status
        : promotesToOpen
          ? 'OPEN'
          : existing.status;
      const clearingProvisional = existing.firstReviewProvisional && status !== 'OPEN';
      const checks = input.url
        ? JSON.stringify([
            ...(input.url === existing.url
              ? withoutForgeCheck(parseJson<unknown[]>(existing.checks, []))
              : withoutGithubChecks(withoutForgeCheck(parseJson<unknown[]>(existing.checks, [])))),
            {
              name: 'forge',
              status: 'success',
              summary: `adopted #${input.number ?? number}`,
            },
          ])
        : existing.checks;
      tx.update(pullRequests)
        .set({
          number,
          title: input.title,
          body: input.body ?? existing.body,
          status,
          url: input.url ?? existing.url,
          firstReviewAt: clearingProvisional
            ? null
            : firstReviewAtOnOpen(
                status as PullRequestStatus,
                existing.firstReviewAt,
                timestamp,
              ),
          firstReviewProvisional: clearingProvisional
            ? false
            : input.url
              ? status === 'OPEN'
                ? existing.status === 'DRAFT' && existing.firstReviewAt === null
                : existing.firstReviewProvisional
              : promotesForgeDraft
                ? existing.firstReviewAt === null
                : opensLocally
                  ? existing.firstReviewAt === null
                  : existing.firstReviewProvisional,
          ...(input.url ? { forgeDraftIntent: false } : {}),
          checks,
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
          number,
          previousNumber: existing.number,
          from: existing.status,
          to: status,
          draft: input.draft ?? null,
          url: input.url ?? existing.url,
          forgeNumber: input.number ?? null,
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
      data: { prUid: existing.uid, number: updated.number, status: updated.status },
    });
    return updated;
  }

  db.transaction((tx) => {
    const siblings = tx
      .select({ id: pullRequests.id, number: pullRequests.number })
      .from(pullRequests)
      .where(eq(pullRequests.repositoryId, input.repositoryId))
      .all();
    const maxNumber = siblings.reduce((max, row) => Math.max(max, row.number), 0);
    const number = nextPrNumber(siblings, null, input.number, maxNumber + 1);
    const status = input.draft === false ? 'OPEN' : 'DRAFT';
    const provisional = status === 'OPEN';
    tx.insert(pullRequests)
      .values({
        id,
        uid,
        factoryId: input.factoryId,
        workItemId: input.workItemId,
        runId: input.runId,
        repositoryId: input.repositoryId,
        number,
        title: input.title,
        body: input.body ?? '',
        branch: input.branch,
        baseBranch: input.baseBranch,
        status,
        url: input.url ?? null,
        firstReviewAt: firstReviewAtOnOpen(status, null, timestamp),
        firstReviewProvisional: provisional,
        checks: input.url
          ? JSON.stringify([
              {
                name: 'forge',
                status: 'success',
                summary: `adopted #${input.number ?? number}`,
              },
            ])
          : '[]',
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
      detail: {
        uid,
        number,
        url: input.url ?? null,
        forgeNumber: input.number ?? null,
        branch: input.branch,
        status,
        draft: input.draft ?? null,
      },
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

export interface ForgeSettings {
  liveMode: boolean;
  githubToken?: string;
  /** Local clone whose branch ref is pushed; null when the run had no checkout. */
  repoDir: string | null;
  /** Test seam: override the GitHub API origin. */
  baseUrl?: string;
}

export interface ForgePublication {
  pr: PullRequestDto;
  /** True when this call published its own `pr.updated` event. */
  published: boolean;
}

/**
 * Creates the local PR row, then pushes and opens the forge PR when live mode,
 * a token, and a clone URL are all present (spec §10.4). The network work runs
 * after `openLocalPr` commits, so no `fetch` or `git push` holds the write lock.
 */
export async function openPr(
  db: Db,
  events: EventPublisher,
  input: OpenLocalPrInput,
  forge: ForgeSettings,
): Promise<PullRequestDto> {
  const before = findReusableRow(db, input.repositoryId, input.branch);
  const pr = openLocalPr(db, events, input);
  const promotion: ForgePromotion = {
    opened: (before?.status ?? null) !== 'OPEN' && pr.status === 'OPEN',
    stampAdded: (before?.firstReviewAt ?? null) === null && pr.firstReviewAt !== null,
  };
  const result = await publishForgePr(db, events, pr, forge, promotion);
  return result.pr;
}

/**
 * The async tail shared by `openPr` and self-improvement: validate the branch,
 * push it, open the forge PR, then write the real number and URL onto the
 * existing row.
 *
 * Never throws. A push or provider failure is recorded on the row (a `checks`
 * entry) and in the audit log, and the row stays as it was — a failed forge must
 * not fabricate a number or fail the run (design D2). A failure while recording
 * that outcome is logged and the unchanged row is returned. Benchmark trials
 * keep their local row but never reach the forge: a measurement sample is not
 * delivery work.
 */
export async function publishForgePr(
  db: Db,
  events: EventPublisher,
  pr: PullRequestDto,
  forge: ForgeSettings,
  promotion?: ForgePromotion,
): Promise<ForgePublication> {
  try {
    return await publishForgePrInner(db, events, pr, forge, promotion);
  } catch (error) {
    // The provider may have opened a PR; the unchanged row retries and adopts
    // it through the 422 path.
    const message = redact(errorMessage(error), [forge.githubToken]);
    console.error(`[pull-requests] forge outcome could not be recorded: ${message}`);
    return { pr, published: false };
  }
}

async function publishForgePrInner(
  db: Db,
  events: EventPublisher,
  pr: PullRequestDto,
  forge: ForgeSettings,
  promotion?: ForgePromotion,
): Promise<ForgePublication> {
  const repository = db
    .select()
    .from(repositories)
    .where(eq(repositories.id, pr.repositoryId))
    .get();
  if (!repository) {
    clearProvisionalMarker(db, pr);
    return { pr, published: false };
  }
  if (
    !forgePrEnabled({
      liveMode: forge.liveMode,
      token: forge.githubToken,
      cloneUrl: repository.cloneUrl,
      codeForge: repository.codeForge,
    })
  ) {
    clearProvisionalMarker(db, pr);
    return { pr, published: false };
  }
  const workItem = db.select().from(workItems).where(eq(workItems.id, pr.workItemId)).get();
  if (isBenchmarkWorkItem(workItem?.sourceRef)) {
    clearProvisionalMarker(db, pr);
    return { pr, published: false };
  }

  const token = forge.githubToken!;
  const secrets = [token, repository.cloneUrl];
  const fail = (target: PullRequestDto, reason: string, preserve = false): PullRequestDto =>
    recordForgeFailure(db, events, target, reason, secrets, preserve, promotion);
  let staleCleared = false;
  if (pr.url !== null) {
    const expectedPrefix = `https://github.com/${repository.owner}/${repository.name}/pull/`;
    if (!pr.url.toLowerCase().startsWith(expectedPrefix.toLowerCase())) {
      return {
        pr: fail(pr, 'the stored pull request URL does not belong to this repository'),
        published: true,
      };
    }
    const number = pullRequestNumberFromUrl(pr.url);
    if (number === null) {
      return {
        pr: fail(pr, 'the stored pull request URL has no pull request number'),
        published: true,
      };
    }
    let state: ForgePrState | null;
    try {
      state = await fetchForgePr({
        owner: repository.owner,
        repo: repository.name,
        number,
        token,
        baseUrl: forge.baseUrl,
      });
    } catch (error) {
      return {
        pr: fail(pr, `stored pull request lookup failed: ${errorMessage(error)}`),
        published: true,
      };
    }
    if (state?.state === 'open') {
      if (state.baseRef === pr.baseBranch) {
        if (pr.status === 'OPEN' && state.draft === true) {
          if (state.nodeId === null) {
            return {
              pr: fail(pr, `pull request #${number} has no node id for a ready mutation`),
              published: true,
            };
          }
          try {
            await markForgePrReady({
              number,
              nodeId: state.nodeId,
              token,
              baseUrl: forge.baseUrl,
            });
            state = { ...state, draft: false };
          } catch (error) {
            return {
              pr: fail(
                pr,
                `could not mark pull request #${number} ready: ${errorMessage(error)}`,
              ),
              published: true,
            };
          }
        }
        const reconciled = reconcileVerifiedForge(db, events, pr, state);
        return { pr: reconciled.pr, published: reconciled.changed };
      }
      return {
        pr: fail(
          pr,
          `stored pull request #${number} targets ${state.baseRef ?? 'an unknown base'}, not ${pr.baseBranch}`,
        ),
        published: true,
      };
    }
    pr = clearStaleForgeLink(db, events, pr, {
      number,
      state: state?.state ?? 'missing',
      baseRef: state?.baseRef ?? null,
    });
    staleCleared = true;
  }
  if (!forge.repoDir) {
    return {
      pr: fail(pr, 'the local repository checkout is not available', staleCleared),
      published: true,
    };
  }

  const remoteUrl = canonicalGithubRemote(repository.cloneUrl!, repository.owner, repository.name);
  if (!remoteUrl) {
    return {
      pr: fail(pr, 'the repository clone URL does not match its owner and name', staleCleared),
      published: true,
    };
  }

  try {
    assertPushableBranch(forge.repoDir, pr.branch, pr.baseBranch);
    await pushBranch(forge.repoDir, pr.branch, { remoteUrl, token });
  } catch (error) {
    return {
      pr: fail(pr, `push failed: ${errorMessage(error)}`, staleCleared),
      published: true,
    };
  }

  let opened: ForgePr;
  try {
    opened = await openForgePr({
      owner: repository.owner,
      repo: repository.name,
      branch: pr.branch,
      baseBranch: pr.baseBranch,
      title: pr.title,
      body: pr.body,
      draft: pr.status === 'DRAFT',
      token,
      baseUrl: forge.baseUrl,
    });
  } catch (error) {
    return {
      pr: fail(pr, `pull request creation failed: ${errorMessage(error)}`, staleCleared),
      published: true,
    };
  }

  return { pr: recordForgeSuccess(db, events, pr, opened), published: true };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function pullRequestNumberFromUrl(url: string): number | null {
  let pathname: string;
  try {
    pathname = new URL(url).pathname;
  } catch {
    return null;
  }
  const match = /^\/[^/]+\/[^/]+\/pull\/(\d+)(?:\/|$)/i.exec(pathname);
  const raw = match?.[1];
  if (raw === undefined) return null;
  const number = Number(raw);
  return Number.isInteger(number) && number > 0 ? number : null;
}

function clearStaleForgeLink(
  db: Db,
  events: EventPublisher,
  pr: PullRequestDto,
  stale: { number: number; state: string; baseRef: string | null },
): PullRequestDto {
  db.transaction((tx) => {
    const row = tx.select().from(pullRequests).where(eq(pullRequests.id, pr.id)).get();
    if (!row) return;
    const checks = withoutGithubChecks(withoutForgeCheck(parseJson<unknown[]>(row.checks, [])));
    tx.update(pullRequests)
      .set({
        url: null,
        forgeDraftIntent: row.status === 'DRAFT',
        checks: JSON.stringify([
          ...checks,
          {
            name: 'forge',
            status: 'failure',
            summary: `stale PR #${stale.number} is ${stale.state}`,
          },
        ]),
      })
      .where(eq(pullRequests.id, pr.id))
      .run();
    writeAudit(tx, {
      actorUserId: null,
      action: 'pull_request.forge_link_stale',
      subjectType: 'pull_request',
      subjectId: pr.id,
      detail: {
        uid: pr.uid,
        branch: pr.branch,
        number: stale.number,
        state: stale.state,
        baseRef: stale.baseRef,
        previousUrl: pr.url,
      },
    });
  });
  return publishRefreshed(db, events, pr);
}

function reconcileVerifiedForge(
  db: Db,
  events: EventPublisher,
  pr: PullRequestDto,
  state: ForgePrState,
): { pr: PullRequestDto; changed: boolean } {
  let changed = false;
  db.transaction((tx) => {
    const row = tx.select().from(pullRequests).where(eq(pullRequests.id, pr.id)).get();
    if (!row) return;
    const current = parseJson<unknown[]>(row.checks, []);
    const checks = current.filter(
      (entry) =>
        typeof entry !== 'object' ||
        entry === null ||
        (entry as { name?: unknown }).name !== 'forge' ||
        (entry as { status?: unknown }).status !== 'failure',
    );
    const canReconcile = row.status === 'DRAFT' || row.status === 'OPEN';
    const nextStatus =
      canReconcile && state.draft === true
        ? 'DRAFT'
        : canReconcile && state.draft === false
          ? 'OPEN'
          : row.status;
    const statusChanged = nextStatus !== row.status;
    const stampFirstReview = nextStatus === 'OPEN' && row.firstReviewAt === null;
    const clearProvisional = nextStatus === 'DRAFT' && row.firstReviewProvisional;
    const verifyOpen = nextStatus === 'OPEN' && state.draft !== true && row.firstReviewProvisional;
    const clearMarker = clearProvisional || verifyOpen;
    if (checks.length === current.length && !statusChanged && !stampFirstReview && !clearMarker) {
      return;
    }
    changed = true;
    const timestamp = new Date().toISOString();
    tx.update(pullRequests)
      .set({
        checks: JSON.stringify(checks),
        ...(statusChanged
          ? {
              status: nextStatus,
              firstReviewAt: clearProvisional
                ? null
                : firstReviewAtOnOpen(
                    nextStatus as PullRequestStatus,
                    row.firstReviewAt,
                    timestamp,
                  ),
              firstReviewProvisional: false,
            }
          : stampFirstReview
            ? { firstReviewAt: timestamp, firstReviewProvisional: false }
            : clearMarker
              ? {
                  firstReviewProvisional: false,
                  ...(clearProvisional ? { firstReviewAt: null } : {}),
                }
              : {}),
      })
      .where(eq(pullRequests.id, pr.id))
      .run();
    writeAudit(tx, {
      actorUserId: null,
      action: statusChanged ? 'pull_request.status_changed' : 'pull_request.updated',
      subjectType: 'pull_request',
      subjectId: pr.id,
      detail: statusChanged
        ? { uid: pr.uid, branch: pr.branch, from: row.status, to: nextStatus, reason: 'forge link re-verified' }
        : { uid: pr.uid, branch: pr.branch, reason: 'forge link re-verified' },
    });
  });
  if (!changed) return { pr: getPr(db, pr.id) ?? pr, changed: false };
  return { pr: publishRefreshed(db, events, pr), changed: true };
}

function recordForgeFailure(
  db: Db,
  events: EventPublisher,
  pr: PullRequestDto,
  reason: string,
  secrets: Array<string | undefined | null>,
  preserveStatus = false,
  promotion?: ForgePromotion,
): PullRequestDto {
  const message = redact(reason, secrets);
  db.transaction((tx) => {
    const row = tx.select().from(pullRequests).where(eq(pullRequests.id, pr.id)).get();
    if (!row) return;
    const checks = withoutForgeCheck(parseJson<unknown[]>(row.checks, []));
    const update: {
      status?: 'DRAFT';
      firstReviewAt?: null;
      firstReviewProvisional?: false;
      checks: string;
    } = {
      checks: JSON.stringify([...checks, { name: 'forge', status: 'failure', summary: message }]),
    };
    // openLocalPr flips a reused DRAFT row to OPEN. A failed forge must leave
    // it DRAFT again, or criterion 5 no longer holds on the second stage. Only
    // a stamp this call created is cleared; an earlier legitimate review stamp
    // survives the demotion. A promotion is rolled back even when a stale link
    // was cleared first, because the OPEN status itself is still unverified.
    const demote =
      row.status === 'OPEN' &&
      (promotion?.opened === true ||
        (!preserveStatus && (row.url === null || row.firstReviewProvisional)));
    if (demote) {
      update.status = 'DRAFT';
      if (row.firstReviewProvisional || promotion?.stampAdded === true) {
        update.firstReviewAt = null;
        update.firstReviewProvisional = false;
      }
    }
    tx.update(pullRequests).set(update).where(eq(pullRequests.id, pr.id)).run();
    writeAudit(tx, {
      actorUserId: null,
      action: 'pull_request.forge_failed',
      subjectType: 'pull_request',
      subjectId: pr.id,
      detail: { uid: pr.uid, branch: pr.branch, reason: message },
    });
  });
  return publishRefreshed(db, events, pr);
}

function withoutForgeCheck(checks: unknown[]): unknown[] {
  return checks.filter(
    (entry) =>
      typeof entry !== 'object' ||
      entry === null ||
      (entry as { name?: unknown }).name !== 'forge',
  );
}

function clearProvisionalMarker(db: Db, pr: PullRequestDto): void {
  db.transaction((tx) => {
    const row = tx.select().from(pullRequests).where(eq(pullRequests.id, pr.id)).get();
    if (!row?.firstReviewProvisional) return;
    tx.update(pullRequests)
      .set({ firstReviewProvisional: false })
      .where(eq(pullRequests.id, pr.id))
      .run();
    writeAudit(tx, {
      actorUserId: null,
      action: 'pull_request.updated',
      subjectType: 'pull_request',
      subjectId: pr.id,
      detail: {
        uid: pr.uid,
        branch: pr.branch,
        reason: 'forge not attempted; local first review is final',
      },
    });
  });
}

function recordForgeSuccess(
  db: Db,
  events: EventPublisher,
  pr: PullRequestDto,
  opened: ForgePr,
): PullRequestDto {
  db.transaction((tx) => {
    const row = tx.select().from(pullRequests).where(eq(pullRequests.id, pr.id)).get();
    const checks = withoutGithubChecks(withoutForgeCheck(parseJson<unknown[]>(row?.checks ?? '[]', [])));
    const siblings = tx
      .select({ id: pullRequests.id, number: pullRequests.number })
      .from(pullRequests)
      .where(eq(pullRequests.repositoryId, pr.repositoryId))
      .all();
    const taken = new Set(siblings.filter((row) => row.id !== pr.id).map((row) => row.number));
    // `pull_requests_repo_number_idx` is unique on (repository_id, number). A
    // forge number that a local row already uses is bumped to the next free
    // number rather than thrown; the audit keeps the provider's own number.
    let number = opened.number;
    while (taken.has(number)) number += 1;
    const from = row?.status ?? null;
    const status =
      opened.draft === true ? 'DRAFT' : opened.draft === false ? 'OPEN' : undefined;
    const provisional = row?.firstReviewProvisional ?? false;
    const clearingProvisional = opened.draft === true && provisional;
    const timestamp = new Date().toISOString();
    tx.update(pullRequests)
      .set({
        number,
        url: opened.url,
        ...(status
          ? {
              status,
              firstReviewAt: clearingProvisional
                ? null
                : firstReviewAtOnOpen(
                    status,
                    row?.firstReviewAt ?? null,
                    timestamp,
                  ),
            }
          : {}),
        forgeDraftIntent: false,
        firstReviewProvisional: false,
        checks: JSON.stringify([
          ...checks,
          {
            name: 'forge',
            status: 'success',
            summary: `${opened.adopted ? 'adopted' : 'opened'} #${opened.number}`,
          },
        ]),
      })
      .where(eq(pullRequests.id, pr.id))
      .run();
    writeAudit(tx, {
      actorUserId: null,
      action: 'pull_request.forge_opened',
      subjectType: 'pull_request',
      subjectId: pr.id,
      detail: {
        uid: pr.uid,
        branch: pr.branch,
        number,
        forgeNumber: opened.number,
        url: opened.url,
        draft: opened.draft ?? null,
        adopted: opened.adopted === true,
        from,
        to: status ?? from,
      },
    });
  });
  return publishRefreshed(db, events, pr);
}

function publishRefreshed(db: Db, events: EventPublisher, pr: PullRequestDto): PullRequestDto {
  const updated = getPr(db, pr.id) ?? pr;
  const factory = db.select().from(factories).where(eq(factories.id, updated.factoryId)).get();
  const workItem = db.select().from(workItems).where(eq(workItems.id, updated.workItemId)).get();
  if (factory && workItem) {
    events.publish({
      type: 'pr.updated',
      factoryId: updated.factoryId,
      factoryUid: factory.uid,
      workItemUid: workItem.uid,
      data: { prUid: updated.uid, number: updated.number, status: updated.status },
    });
  }
  return updated;
}

export interface RefreshForgeChecksSettings {
  liveMode: boolean;
  githubToken?: string;
  /** Test seam: override the GitHub API origin. */
  baseUrl?: string;
  actorUserId?: string | null;
}

/**
 * Replaces this pull request's prior `github:` check entries with the current
 * GitHub check runs. Local entries such as `forge` stay put. The provider read
 * runs before the transaction, so a failed lookup leaves the row untouched.
 */
export async function refreshForgeChecks(
  db: Db,
  events: EventPublisher,
  pr: PullRequestDto,
  forge: RefreshForgeChecksSettings,
): Promise<PullRequestDto> {
  const repository = db
    .select()
    .from(repositories)
    .where(eq(repositories.id, pr.repositoryId))
    .get();
  if (
    !repository ||
    !forgePrEnabled({
      liveMode: forge.liveMode,
      token: forge.githubToken,
      cloneUrl: repository.cloneUrl,
      codeForge: repository.codeForge,
    })
  ) {
    throw new AppError(
      'integration_disabled',
      'Live GitHub checks are disabled for this repository',
      409,
    );
  }
  const number = forgePrNumber(pr.url, repository);
  if (number === null) {
    throw new AppError('conflict', 'This pull request has no forge URL', 409);
  }
  const token = forge.githubToken!;
  const fetched = await fetchForgeChecks({
    owner: repository.owner,
    repo: repository.name,
    number,
    token,
    baseUrl: forge.baseUrl,
  });

  db.transaction((tx) => {
    const row = tx.select().from(pullRequests).where(eq(pullRequests.id, pr.id)).get();
    if (!row) throw new AppError('resource_not_found', 'Pull request not found', 404);
    const checks = withoutGithubChecks(parseJson<unknown[]>(row.checks, []));
    tx.update(pullRequests)
      .set({ checks: JSON.stringify([...checks, ...fetched]) })
      .where(eq(pullRequests.id, pr.id))
      .run();
    writeAudit(tx, {
      actorUserId: forge.actorUserId ?? null,
      action: 'pull_request.checks_refreshed',
      subjectType: 'pull_request',
      subjectId: pr.id,
      detail: { uid: pr.uid, number, checks: fetched.length },
    });
  });
  return publishRefreshed(db, events, pr);
}

function forgePrNumber(
  url: string | null,
  repository?: { owner: string; name: string },
): number | null {
  if (typeof url !== 'string' || url === '') return null;
  if (repository) {
    const prefix = `https://github.com/${repository.owner}/${repository.name}/pull/`;
    if (!url.toLowerCase().startsWith(prefix.toLowerCase())) return null;
  }
  return pullRequestNumberFromUrl(url);
}

function withoutGithubChecks(checks: unknown[]): unknown[] {
  return checks.filter(
    (entry) =>
      typeof entry !== 'object' ||
      entry === null ||
      typeof (entry as { name?: unknown }).name !== 'string' ||
      !(entry as { name: string }).name.startsWith('github:'),
  );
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
  const stampedNow = status === 'OPEN' && row.firstReviewAt === null;
  const clearProvisional = status !== 'OPEN' && row.firstReviewProvisional;
  db.transaction((tx) => {
    tx.update(pullRequests)
      .set({
        status,
        firstReviewAt: clearProvisional
          ? null
          : firstReviewAtOnOpen(status, row.firstReviewAt, timestamp),
        firstReviewProvisional:
          status === 'OPEN' && !stampedNow ? row.firstReviewProvisional : false,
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
