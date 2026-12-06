import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, sep } from 'node:path';
import { and, eq } from 'drizzle-orm';
import type { Db } from '../db/client';
import {
  agents,
  factories,
  pullRequests,
  repositories,
  runs,
  scorerResults,
  scorers,
  selfImprovementProposals,
} from '../db/schema';
import type {
  FailureGroupDto,
  ProposalStatus,
  PullRequestStatus,
  SelfImprovementProposalDto,
} from '../shared/types';
import { AppError } from '../shared/errors';
import { writeAudit } from './audit';
import { commitAll, createWorktree, diffAgainstBase, removeWorktree } from './git';
import { newId, uuid } from './ids';
import { parseJson } from './json';
import { isBenchmarkRun } from './metrics';
import { openLocalPr, publishForgePr } from './pull-requests';
import { createWorkItem, type EventPublisher } from './work-items';
import { primaryRepository, proposalWorkspacePathFor, repoPathFor } from './workspaces';

/**
 * Spec §7.1 names `factories.settings.selfImprovement.failedRunThreshold` but
 * the column is free-form JSON, so the value is validated on read. Three is the
 * documented fallback: a single failure is noise, three identical failures are a
 * pattern worth a proposal.
 */
export const DEFAULT_FAILED_RUN_THRESHOLD = 3;

export interface SelfImprovementSettings {
  failedRunThreshold: number;
  reviewerType: string | null;
  reviewerEmails: string[];
}

export interface CreateProposalOptions {
  dataDir: string;
  actorUserId?: string | null;
  /** Overrides the default first-repository selection. */
  repositoryId?: string;
  /** Opt-in live forge; off unless the caller supplies it from `RuntimeConfig`. */
  liveMode?: boolean;
  /** GitHub credential for the live forge. */
  githubToken?: string;
  /** Test seam: override the GitHub API origin. */
  forgeBaseUrl?: string;
}

export interface GenerateProposalsOptions extends CreateProposalOptions {
  logger?: { warn: (obj: unknown, msg: string) => void };
}

export interface GenerateProposalsResult {
  created: SelfImprovementProposalDto[];
  skipped: string[];
}

export interface ProposalSummaryInput {
  scorerName: string;
  pattern: string;
  count: number;
  agentName: string | null;
  threshold: number;
}

const FAILURE_PREFIX = /^(?:Completed run|Run ended [A-Z_]+):\s*/;
const NEGATIVE_FINDINGS = [
  /^no test output$/,
  /^no review artifact$/,
  /^no diff artifact$/,
  /^test output present but reports failures$/,
  /^test output present without a clear outcome$/,
  /^review present without a file-and-line finding$/,
  /^review contains blocking findings$/,
  /^diff spans \d+ files$/,
  /^no artifacts were recorded/,
];

/**
 * Deterministic failure pattern for a verdict's reasoning. The demo judge emits
 * a `;`-separated list of findings; keeping only the negative ones stops a
 * passing side finding from splitting an otherwise identical failure group, and
 * replacing numbers lets `diff spans 12 files` and `diff spans 40 files` group.
 */
export function failurePattern(reasoning: string): string {
  const body = reasoning.trim().replace(FAILURE_PREFIX, '').replace(/\.\s*$/, '');
  const findings = body
    .split(';')
    .map((finding) => finding.trim().toLowerCase())
    .filter((finding) => finding.length > 0);
  const negatives = findings.filter((finding) =>
    NEGATIVE_FINDINGS.some((pattern) => pattern.test(finding)),
  );
  const chosen = negatives.length > 0 ? negatives : findings;
  const normalized = chosen
    .map((finding) => finding.replace(/\d+/g, 'N'))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return normalized.length > 0 ? normalized.join('; ') : 'unspecified failure';
}

function agentLabel(agentName: string | null): string {
  return agentName?.trim() || 'the factory agent';
}

/**
 * The demo analyzer's concrete suggestion. It recommends a prompt or criteria
 * change but never edits a definition: a proposal is a suggestion document for
 * human review, and the affected agent owns the implementation.
 */
export function proposalChange(pattern: string, agentName: string | null): string {
  const agent = agentLabel(agentName);
  if (pattern.includes('no test output')) {
    return `Consider adding an explicit step to the ${agent} prompt: run the test suite and attach its output before finishing.`;
  }
  if (pattern.includes('test output present but reports failures')) {
    return `Consider requiring the ${agent} prompt to fix failing tests before finishing; a run with failing test output must not be reported as complete.`;
  }
  if (pattern.includes('review present without a file-and-line finding')) {
    return `Consider clarifying the ${agent} review criteria so every finding cites a file and line.`;
  }
  if (pattern.includes('review contains blocking findings')) {
    return `Consider requiring the ${agent} prompt to resolve blocking review findings before requesting review.`;
  }
  if (pattern.includes('no review artifact')) {
    return `Consider requiring the ${agent} prompt to attach a review artifact for every implementation run.`;
  }
  if (pattern.includes('no diff artifact')) {
    return `Consider requiring the ${agent} prompt to attach the diff as an artifact.`;
  }
  if (pattern.includes('diff spans')) {
    return `Consider narrowing the ${agent} prompt to the smallest coherent change so the diff stays reviewable.`;
  }
  if (pattern.includes('no artifacts were recorded')) {
    return `Consider requiring the ${agent} prompt to attach its evidence artifacts before finishing.`;
  }
  return `Consider adding an instruction to the ${agent} prompt that addresses this failure pattern: ${pattern}.`;
}

export function proposalSummary(input: ProposalSummaryInput): string {
  const change = proposalChange(input.pattern, input.agentName);
  return `${input.scorerName} failed ${input.count} runs (threshold ${input.threshold}) with pattern "${input.pattern}". Suggestion for human review (not applied): ${change}`;
}

/** Reads and validates the free-form `factories.settings` self-improvement block. */
export function parseSelfImprovementSettings(settings: string): SelfImprovementSettings {
  const parsed = parseJson<unknown>(settings, {});
  const config =
    parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  const block = config.selfImprovement;
  if (typeof block !== 'object' || block === null) {
    return { failedRunThreshold: DEFAULT_FAILED_RUN_THRESHOLD, reviewerType: null, reviewerEmails: [] };
  }
  const value = block as Record<string, unknown>;
  const rawThreshold = value.failedRunThreshold;
  const failedRunThreshold =
    typeof rawThreshold === 'number' && Number.isInteger(rawThreshold) && rawThreshold >= 1
      ? rawThreshold
      : DEFAULT_FAILED_RUN_THRESHOLD;
  const reviewerType = typeof value.reviewerType === 'string' ? value.reviewerType : null;
  const reviewerEmails = Array.isArray(value.reviewerEmails)
    ? value.reviewerEmails.filter((email): email is string => typeof email === 'string')
    : [];
  return { failedRunThreshold, reviewerType, reviewerEmails };
}

function groupKeyFor(scorerId: string, agentId: string | null, pattern: string): string {
  const hash = createHash('sha256').update(pattern).digest('hex').slice(0, 16);
  return `${scorerId}:${agentId ?? 'unassigned'}:${hash}`;
}

function slugify(value: string, fallback: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return slug || fallback;
}

function toProposalDto(
  db: Db,
  row: typeof selfImprovementProposals.$inferSelect,
): SelfImprovementProposalDto {
  const pr =
    row.pullRequestId === null
      ? undefined
      : db.select().from(pullRequests).where(eq(pullRequests.id, row.pullRequestId)).get();
  return {
    id: row.id,
    uid: row.uid,
    factoryId: row.factoryId,
    status: row.status as ProposalStatus,
    summary: row.summary,
    analysisModel: row.analysisModel,
    runId: row.runId,
    pullRequestId: row.pullRequestId,
    createdAt: row.createdAt,
    groupKey: row.groupKey,
    pullRequest: pr
      ? {
          uid: pr.uid,
          number: pr.number,
          url: pr.url,
          status: pr.status as PullRequestStatus,
          branch: pr.branch,
          baseBranch: pr.baseBranch,
        }
      : null,
  };
}

/**
 * Groups failing scorer results by `(scorer, agent, pattern)`. Benchmark trial
 * runs are skipped: they measure the factory rather than deliver work, so their
 * synthetic failures must never become a proposal. Only scorers with
 * self-improvement enabled (and not disabled) contribute.
 */
export function groupFailures(db: Db, factoryId: string): FailureGroupDto[] {
  const factory = db.select().from(factories).where(eq(factories.id, factoryId)).get();
  if (!factory) throw new AppError('resource_not_found', 'Factory not found', 404);
  const threshold = parseSelfImprovementSettings(factory.settings).failedRunThreshold;

  const rows = db
    .select({ result: scorerResults, scorer: scorers, run: runs, agent: agents })
    .from(scorerResults)
    .innerJoin(scorers, eq(scorers.id, scorerResults.scorerId))
    .innerJoin(runs, eq(runs.id, scorerResults.runId))
    .leftJoin(agents, eq(agents.id, runs.agentId))
    .where(and(eq(scorers.factoryId, factoryId), eq(scorerResults.passing, false)))
    .all();

  const proposalRows = db
    .select({
      uid: selfImprovementProposals.uid,
      groupKey: selfImprovementProposals.groupKey,
      status: selfImprovementProposals.status,
      createdAt: selfImprovementProposals.createdAt,
    })
    .from(selfImprovementProposals)
    .where(eq(selfImprovementProposals.factoryId, factoryId))
    .all();
  const proposed = new Map(
    proposalRows
      .filter((row) => row.status === 'OPEN')
      .map((row) => [row.groupKey, row.uid] as const),
  );
  const latestProposal = new Map<string, { status: string; createdAt: string }>();
  for (const row of proposalRows) {
    const current = latestProposal.get(row.groupKey);
    if (!current || row.createdAt > current.createdAt) {
      latestProposal.set(row.groupKey, { status: row.status, createdAt: row.createdAt });
    }
  }

  const groups = new Map<string, FailureGroupDto>();
  for (const row of rows) {
    if (!row.scorer.selfImprovement || !row.scorer.enabled) continue;
    if (isBenchmarkRun({ metadata: row.run.metadata })) continue;
    const pattern = failurePattern(row.result.reasoning);
    const groupKey = groupKeyFor(row.scorer.id, row.agent?.id ?? null, pattern);
    // A resolved proposal closes the window: only failures after it can make
    // the group eligible again. An OPEN proposal already blocks the group, so
    // its historical failures stay visible.
    const latest = latestProposal.get(groupKey);
    if (latest && latest.status !== 'OPEN' && row.result.createdAt <= latest.createdAt) continue;
    const existing = groups.get(groupKey);
    if (existing) {
      existing.count += 1;
      existing.runUids.push(row.run.uid);
      continue;
    }
    groups.set(groupKey, {
      factoryId,
      groupKey,
      scorerId: row.scorer.id,
      scorerUid: row.scorer.uid,
      scorerName: row.scorer.name,
      agentId: row.agent?.id ?? null,
      agentName: row.agent?.name ?? null,
      pattern,
      count: 1,
      threshold,
      eligible: false,
      proposedUid: proposed.get(groupKey) ?? null,
      runUids: [row.run.uid],
    });
  }

  const result = [...groups.values()];
  for (const group of result) group.eligible = group.count >= threshold;
  return result.sort(
    (a, b) =>
      b.count - a.count ||
      a.scorerName.localeCompare(b.scorerName) ||
      (a.agentName ?? '').localeCompare(b.agentName ?? '') ||
      a.pattern.localeCompare(b.pattern),
  );
}

export function listProposals(
  db: Db,
  factoryId: string,
  status?: ProposalStatus,
): SelfImprovementProposalDto[] {
  const rows = status
    ? db
        .select()
        .from(selfImprovementProposals)
        .where(
          and(
            eq(selfImprovementProposals.factoryId, factoryId),
            eq(selfImprovementProposals.status, status),
          ),
        )
        .all()
    : db
        .select()
        .from(selfImprovementProposals)
        .where(eq(selfImprovementProposals.factoryId, factoryId))
        .all();
  return rows
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.uid.localeCompare(b.uid))
    .map((row) => toProposalDto(db, row));
}

function hasWorkingTreeChanges(workspace: string): boolean {
  return execFileSync('git', ['status', '--porcelain'], {
    cwd: workspace,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim().length > 0;
}

function fileExistsOnBranch(repoDir: string, branch: string, path: string): boolean {
  try {
    execFileSync('git', ['cat-file', '-e', `${branch}:${path.split(sep).join('/')}`], {
      cwd: repoDir,
      stdio: 'ignore',
    });
    return true;
  } catch {
    return false;
  }
}

function isUniqueProposalConflict(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code = (error as { code?: string }).code ?? '';
  const cause = (error as { cause?: unknown }).cause;
  const causeCode = cause instanceof Error ? ((cause as { code?: string }).code ?? '') : '';
  const text = `${code} ${causeCode} ${error.message} ${cause instanceof Error ? cause.message : ''}`;
  return (
    /SQLITE_CONSTRAINT_UNIQUE|UNIQUE constraint failed/i.test(text) &&
    /self_improvement_proposals/i.test(text)
  );
}

/**
 * Writes a suggestion document, not a factory definition. The definition tree
 * lives under `agents/<name>/agent.md` with schema-validated frontmatter, and
 * the definition source is the factory's definition repository, not the code
 * repository this proposal targets. Writing a definition-shaped file here would
 * look mergeable but could not apply. The explicit "not applied" status keeps
 * the PR honest.
 */
function writeSuggestionDocument(
  workspace: string,
  input: {
    scorerName: string;
    agentName: string | null;
    pattern: string;
    count: number;
    threshold: number;
    runUids: string[];
    change: string;
    suggestionId: string;
  },
): string {
  const relative = join(
    'self-improvement',
    'proposals',
    `${slugify(input.scorerName, 'scorer')}-${input.suggestionId}.md`,
  );
  const absolute = join(workspace, relative);
  const lines = [
    `# Self-improvement suggestion: ${input.scorerName}`,
    '',
    'Status: suggestion only. This document is not a factory definition and is not applied automatically.',
    '',
    `- Scorer: ${input.scorerName}`,
    `- Agent: ${input.agentName ?? 'unassigned'}`,
    `- Failure pattern: \`${input.pattern}\``,
    `- Failed runs: ${input.count} (threshold ${input.threshold})`,
    '- Analysis model: demo-analyzer',
    '',
    '## Suggested guidance',
    '',
    input.change,
    '',
    '## Evidence',
    '',
    ...input.runUids.slice(0, 10).map((uid) => `- ${uid}`),
    '',
  ];
  mkdirSync(dirname(absolute), { recursive: true });
  writeFileSync(absolute, lines.join('\n'));
  return relative;
}

/**
 * Creates one proposal as a real work item, branch, commit, and draft PR.
 *
 * `openLocalPr` only records a PR row, so the branch and commit are made here
 * with the existing Git helpers. The group is re-read from the database before
 * anything is written: a caller cannot turn a fabricated or stale group into a
 * proposal, and a group below the threshold is refused. Nothing is ever merged
 * or applied; the PR is a draft for human review.
 *
 * The local rows commit first; the live forge (push + provider call) runs after
 * that transaction, so no network call holds the SQLite write lock (design D7).
 */
export async function createProposal(
  db: Db,
  events: EventPublisher,
  group: Pick<FailureGroupDto, 'factoryId' | 'groupKey'>,
  options: CreateProposalOptions,
): Promise<SelfImprovementProposalDto> {
  const current = groupFailures(db, group.factoryId).find(
    (candidate) => candidate.groupKey === group.groupKey,
  );
  if (!current) {
    throw new AppError('resource_not_found', 'Failure group not found', 404);
  }
  if (!current.eligible) {
    throw new AppError(
      'invalid_request',
      `The failure group has ${current.count} failures, below the threshold of ${current.threshold}`,
      400,
      { count: current.count, threshold: current.threshold },
    );
  }
  if (current.proposedUid) {
    throw new AppError('conflict', 'A proposal already exists for this failure group', 409);
  }

  const repoRows = db
    .select()
    .from(repositories)
    .where(eq(repositories.factoryId, current.factoryId))
    .all();
  const repository = options.repositoryId
    ? (repoRows.find((row) => row.id === options.repositoryId) ?? null)
    : primaryRepository(repoRows);
  if (!repository) {
    throw new AppError(
      'invalid_request',
      'A repository is required to create a self-improvement proposal',
      400,
      { reason: 'repository_required' },
    );
  }

  if (repository.localPath !== null && !isAbsolute(repository.localPath)) {
    throw new AppError(
      'resource_unavailable',
      'The factory repository localPath must be absolute; no proposal was created',
      409,
      { reason: 'repository_unavailable', repositoryId: repository.id },
    );
  }

  const factory = db.select().from(factories).where(eq(factories.id, current.factoryId)).get();
  if (!factory) throw new AppError('resource_not_found', 'Factory not found', 404);

  const repoDir = repoPathFor(repository, options.dataDir);
  if (!existsSync(join(repoDir, '.git'))) {
    throw new AppError(
      'resource_unavailable',
      'The factory repository is unavailable on disk; no proposal was created',
      409,
      { reason: 'repository_unavailable', repositoryId: repository.id },
    );
  }
  const appRoot = realpathSync(process.cwd());
  let repoRoot: string;
  try {
    repoRoot = realpathSync(repoDir);
  } catch {
    throw new AppError(
      'resource_unavailable',
      'The factory repository could not be resolved; no proposal was created',
      409,
      { reason: 'repository_unavailable', repositoryId: repository.id },
    );
  }
  if (repoRoot === appRoot || appRoot.startsWith(`${repoRoot}${sep}`)) {
    throw new AppError(
      'resource_unavailable',
      'The factory repository resolves to the application checkout; no proposal was created',
      409,
      { reason: 'repository_unavailable', repositoryId: repository.id },
    );
  }

  const proposalId = newId.selfImprovementProposal();
  const proposalUid = uuid();
  const baseBranch = repository.defaultBranch || 'main';
  const suggestionId = createHash('sha256')
    .update(current.groupKey)
    .digest('hex')
    .slice(0, 8);
  const scorerSlug = slugify(current.scorerName, 'scorer');
  const baseSuggestion = join(
    'self-improvement',
    'proposals',
    `${scorerSlug}-${suggestionId}.md`,
  );
  // A merged proposal puts this file on the base branch. A new proposal for the
  // same group then needs its own branch and file, or the diff would be empty.
  const uniqueSuffix = fileExistsOnBranch(repoDir, baseBranch, baseSuggestion)
    ? `-${proposalUid.replace(/-/g, '').slice(0, 8)}`
    : '';
  const suggestionFileId = `${suggestionId}${uniqueSuffix}`;
  const branch = `self-improvement/${scorerSlug}-${suggestionFileId}`;
  const workspace = proposalWorkspacePathFor(options.dataDir, branch);
  const summary = proposalSummary(current);
  const change = proposalChange(current.pattern, current.agentName);
  const commitMessage = `chore(self-improvement): record suggestion for ${current.scorerName}`;

  let diff: ReturnType<typeof diffAgainstBase> | null = null;
  try {
    // `createWorktree` creates the branch from base when it is missing, so no
    // separate checkout of the main repository is needed.
    createWorktree(repoDir, workspace, branch, baseBranch);
    const suggestionPath = writeSuggestionDocument(workspace, {
      scorerName: current.scorerName,
      agentName: current.agentName,
      pattern: current.pattern,
      count: current.count,
      threshold: current.threshold,
      runUids: current.runUids,
      change,
      suggestionId: suggestionFileId,
    });
    if (hasWorkingTreeChanges(workspace)) {
      commitAll(workspace, commitMessage);
    }
    // The worktree's HEAD is the proposal branch; the repository root is back on
    // the base branch, so the diff must be read before the worktree is removed.
    diff = diffAgainstBase(workspace, baseBranch);
    if (diff.filesChanged === 0 || diff.diff.trim() === '') {
      throw new AppError(
        'conflict',
        `The proposal branch has no change to propose (${suggestionPath})`,
        409,
        { reason: 'empty_proposal_diff' },
      );
    }
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError(
      'resource_unavailable',
      `The factory repository could not be written; no proposal was created: ${(error as Error).message}`,
      409,
      { reason: 'repository_unavailable', repositoryId: repository.id },
    );
  } finally {
    try {
      removeWorktree(repoDir, workspace);
    } catch {
      // A leftover worktree is less useful than the original failure; do not
      // replace the intended error with a raw 500.
    }
  }
  if (diff === null) {
    throw new AppError('internal_error', 'The proposal diff was not produced', 500);
  }
  const diffResult = diff;

  const body = [
    '## Self-improvement suggestion',
    '',
    `- Scorer: **${current.scorerName}**`,
    `- Agent: **${current.agentName ?? 'unassigned'}**`,
    `- Failure pattern: \`${current.pattern}\``,
    `- Failed runs: ${current.count} (threshold ${current.threshold})`,
    '',
    '### Suggested guidance (not applied)',
    '',
    change,
    '',
    'This is a suggestion document, not a factory definition edit. Merging it does not change any agent prompt, and nothing here is applied automatically.',
  ].join('\n');

  const silentEvents: EventPublisher = { publish: () => undefined };
  let created: {
    workItem: ReturnType<typeof createWorkItem>;
    pr: ReturnType<typeof openLocalPr>;
  } | null = null;
  const createdAt = new Date().toISOString();
  try {
    created = db.transaction((tx) => {
      // Drizzle's transaction handle has the same query surface as the root
      // database. Passing it to the existing helpers keeps their writes in this
      // transaction, so a failed proposal insert cannot leave an orphan work
      // item or PR behind.
      const txDb = tx as unknown as Db;
      const workItem = createWorkItem(txDb, {
        factoryId: current.factoryId,
        requesterUserId: options.actorUserId ?? null,
        title: `Self-improvement suggestion: ${current.scorerName} — ${current.pattern}`,
        prompt: summary,
        sourceType: 'API',
        sourceRef: { kind: 'self_improvement_proposal', proposalUid, groupKey: current.groupKey },
        labels: ['self-improvement'],
      });
      const pr = openLocalPr(txDb, silentEvents, {
        factoryId: current.factoryId,
        workItemId: workItem.id,
        runId: null,
        repositoryId: repository.id,
        title: `Self-improvement suggestion: ${current.scorerName}`,
        body,
        branch,
        baseBranch,
        diff: diffResult.diff,
        additions: diffResult.additions,
        deletions: diffResult.deletions,
        filesChanged: diffResult.filesChanged,
        authorType: 'AGENT',
      });
      tx.insert(selfImprovementProposals)
        .values({
          id: proposalId,
          uid: proposalUid,
          factoryId: current.factoryId,
          status: 'OPEN',
          summary,
          // Phase 5 only ships the deterministic demo analyzer; a live model is
          // Phase 6 work, so recording the factory's configured model here would
          // claim an analysis that did not happen.
          analysisModel: 'demo-analyzer',
          runId: null,
          pullRequestId: pr.id,
          createdAt,
          groupKey: current.groupKey,
        })
        .run();
      writeAudit(tx, {
        actorUserId: options.actorUserId ?? null,
        action: 'self_improvement.proposal_created',
        subjectType: 'self_improvement_proposal',
        subjectId: proposalId,
        detail: {
          uid: proposalUid,
          groupKey: current.groupKey,
          scorerId: current.scorerId,
          agentId: current.agentId,
          pattern: current.pattern,
          count: current.count,
          threshold: current.threshold,
          workItemId: workItem.id,
          pullRequestId: pr.id,
          branch,
        },
      });
      return { workItem, pr };
    });
  } catch (error) {
    if (isUniqueProposalConflict(error)) {
      throw new AppError('conflict', 'A proposal already exists for this failure group', 409);
    }
    throw error;
  }
  if (created === null) {
    throw new AppError('internal_error', 'The proposal writes did not complete', 500);
  }
  const forged = await publishForgePr(db, events, created.pr, {
    liveMode: options.liveMode === true,
    githubToken: options.githubToken,
    repoDir: repoPathFor(repository, options.dataDir),
    baseUrl: options.forgeBaseUrl,
  });
  // `publishForgePr` publishes its own update when it changes the row; the
  // local-create event is only needed when the forge path did not run.
  if (forged === created.pr) {
    events.publish({
      type: 'pr.updated',
      factoryId: current.factoryId,
      factoryUid: factory.uid,
      workItemUid: created.workItem.uid,
      data: {
        prUid: created.pr.uid,
        number: created.pr.number,
        status: created.pr.status,
      },
    });
  }

  const row = db
    .select()
    .from(selfImprovementProposals)
    .where(eq(selfImprovementProposals.id, proposalId))
    .get();
  if (!row) throw new AppError('internal_error', 'Proposal disappeared after creation', 500);
  return toProposalDto(db, row);
}

/**
 * Creates a proposal for every eligible group that does not have one yet. A
 * conflict from a concurrent creator is treated as a skip, because the unique
 * `(factory_id, group_key)` index is the real guard. Per-group operational
 * errors are logged and skipped so one bad repository cannot block the rest.
 */
export async function generateProposals(
  db: Db,
  events: EventPublisher,
  factoryId: string,
  options: GenerateProposalsOptions,
): Promise<GenerateProposalsResult> {
  const created: SelfImprovementProposalDto[] = [];
  const skipped: string[] = [];
  for (const group of groupFailures(db, factoryId)) {
    if (!group.eligible || group.proposedUid) {
      skipped.push(group.groupKey);
      continue;
    }
    try {
      created.push(await createProposal(db, events, group, options));
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      // An internal error is a bug, not a per-group operational failure.
      if (error.code === 'internal_error') throw error;
      options.logger?.warn(
        {
          groupKey: group.groupKey,
          code: error.code,
          reason: (error.details as { reason?: string } | null)?.reason,
        },
        'self-improvement proposal skipped',
      );
      skipped.push(group.groupKey);
    }
  }
  return { created, skipped };
}
