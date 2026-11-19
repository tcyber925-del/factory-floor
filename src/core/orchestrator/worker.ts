import { eq } from 'drizzle-orm';
import type { Db } from '../../db/client';
import { agents, factories, repositories, skills, workItems } from '../../db/schema';
import type {
  AgentDto,
  FactorySummary,
  RepositoryDto,
  RunDto,
  RunStage,
  WorkItemDto,
} from '../../shared/types';
import { AppError } from '../../shared/errors';
import { deriveKey } from '../crypto';
import { parseJson } from '../json';
import { createArtifact } from '../artifacts';
import { createWorktree, diffAgainstBase, removeWorktree } from '../git';
import { getHarness } from '../harness/registry';
import type { HarnessContext, HarnessEvent, HarnessResult } from '../harness/types';
import { openLocalPr } from '../pull-requests';
import { claimNextRun, enqueueRun, finishRun, getRun, recordRunEvent, startRun } from '../runs';
import { revealSecret } from '../secrets';
import { branchNameFor, repoPathFor, workspacePathFor } from '../workspaces';
import { createAttention } from '../attention';
import { bumpRevision, transitionWorkItem, type EventPublisher } from '../work-items';
import { createSpecReview, requireSpecApproval } from './gates';
import { hasVerifyAgent, nextDispatchFor } from './lifecycle';

export interface WorkerDeps {
  db: Db;
  events: EventPublisher;
  dataDir: string;
  secretKey: string;
  allowCommands: boolean;
  demoSpeed: number;
  keepWorkspaces: boolean;
}

function toAgentDto(row: typeof agents.$inferSelect): AgentDto {
  return {
    ...row,
    agentType: row.agentType as AgentDto['agentType'],
    runnerName: null,
    environmentName: null,
    settings: parseJson<Record<string, unknown>>(row.settings, {}),
    metadata: parseJson<Record<string, unknown>>(row.metadata, {}),
  };
}

function toFactorySummary(row: typeof factories.$inferSelect): FactorySummary {
  return {
    id: row.id,
    uid: row.uid,
    teamId: row.teamId,
    name: row.name,
    alias: row.alias,
    description: row.description,
    avatar: row.avatar,
    definitionMode: row.definitionMode,
  };
}

function toWorkItemDto(row: typeof workItems.$inferSelect, factory: FactorySummary): WorkItemDto {
  return {
    id: row.id,
    uid: row.uid,
    factoryId: row.factoryId,
    factoryUid: factory.uid,
    factoryName: factory.name,
    title: row.title,
    prompt: row.prompt,
    stage: row.stage as WorkItemDto['stage'],
    status: row.status as WorkItemDto['status'],
    checkpoint: row.checkpoint as WorkItemDto['checkpoint'],
    priority: row.priority as WorkItemDto['priority'],
    requesterUserId: row.requesterUserId,
    labels: parseJson<string[]>(row.labels, []),
    revisionCount: row.revisionCount,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    completedAt: row.completedAt,
  };
}

function branchForWorkItem(run: RunDto, workItem: WorkItemDto): string {
  if (run.branch) return run.branch;
  const slug = workItem.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40);
  return branchNameFor(workItem.uid, slug || 'work');
}

/**
 * REVIEW reads the run branch, so it needs a worktree checked out at that
 * branch; running it in the repo's main checkout would diff an unchanged tree.
 */
function usesWorktree(stage: RunStage): boolean {
  return stage === 'SPEC' || stage === 'IMPLEMENT' || stage === 'REVIEW' || stage === 'VERIFY';
}

const FOREMAN_POLICY = [
  'Foreman policy:',
  '- Always run triage unless the request is short, explicit, and names a file or change.',
  '- Run spec when the request is long, mentions architecture/design/migration/multiple repos.',
  '- Skip spec for docs-only, typo, or single-file changes when specApproval is auto.',
  '- Never skip review. Send blocking review findings back to implement.',
  '- Hand off after review even with advisory findings; list them for the human.',
].join('\n');

function buildInstructions(agent: AgentDto): string {
  return agent.agentType === 'FOREMAN'
    ? `${agent.instructions}\n\n${FOREMAN_POLICY}`
    : agent.instructions;
}

function loadSecrets(deps: WorkerDeps, agent: AgentDto): Record<string, string> {
  if (!agent.authSecretId) return {};
  try {
    return { [agent.name]: revealSecret(deps.db, agent.authSecretId, deriveKey(deps.secretKey), null) };
  } catch {
    // A missing or undecryptable secret must not fail the run.
    return {};
  }
}

function cleanup(repoDir: string | null, workspace: string, created: boolean, keep: boolean): void {
  if (!repoDir || !created || keep) return;
  try {
    removeWorktree(repoDir, workspace);
  } catch {
    // A leftover worktree is harmless; never fail a completed run on cleanup.
  }
}

function whenAborted(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
}

type HarnessOutcome =
  | { kind: 'result'; value: HarnessResult; error: null }
  | { kind: 'error'; value: null; error: unknown }
  | { kind: 'aborted'; value: null; error: null };

/** Settles with whichever happens first: the harness result, its rejection, or the abort. */
function raceHarness(promise: Promise<HarnessResult>, signal: AbortSignal): Promise<HarnessOutcome> {
  return Promise.race<HarnessOutcome>([
    promise.then(
      (value) => ({ kind: 'result', value, error: null }),
      (error: unknown) => ({ kind: 'error', value: null, error }),
    ),
    whenAborted(signal).then(() => ({ kind: 'aborted', value: null, error: null })),
  ]);
}

/**
 * §9.2 run execution. Claims one queued run and executes it. Deterministic:
 * tests call `runOnce` directly rather than starting the interval.
 */
export async function runOnce(deps: WorkerDeps): Promise<RunDto | null> {
  const claimed = claimNextRun(deps.db);
  if (!claimed) return null;
  const runId = claimed.id;

  const run = getRun(deps.db, runId)!;
  const workItemRow = deps.db.select().from(workItems).where(eq(workItems.id, run.workItemId)).get()!;
  const factoryRow = deps.db.select().from(factories).where(eq(factories.id, run.factoryId)).get()!;
  const factory = toFactorySummary(factoryRow);
  const workItem = toWorkItemDto(workItemRow, factory);
  const agentRow = deps.db.select().from(agents).where(eq(agents.id, run.agentId)).get()!;
  const agent = toAgentDto(agentRow);
  const repoRows = deps.db
    .select()
    .from(repositories)
    .all()
    .filter((row) => row.factoryId === run.factoryId);
  const repoDtos: RepositoryDto[] = repoRows.map((row) => ({
    ...row,
    codeForge: row.codeForge as RepositoryDto['codeForge'],
  }));
  const skillRows = deps.db
    .select()
    .from(skills)
    .all()
    .filter(
      (row) => row.factoryId === run.factoryId && (row.agentId === null || row.agentId === run.agentId),
    );

  const baseBranch = run.baseBranch ?? repoDtos[0]?.defaultBranch ?? 'main';
  const repoDir = repoRows[0] ? repoPathFor(repoRows[0], deps.dataDir) : null;
  const workspace = workspacePathFor(deps.dataDir, runId);
  const branch = branchForWorkItem(run, workItem);
  const usesWs = usesWorktree(run.stage);

  if (run.cancelRequested) {
    recordRunEvent(deps.db, runId, { type: 'cancelled', title: 'Run cancelled before start' });
    return finishRun(deps.db, deps.events, runId, { status: 'CANCELLED' });
  }

  startRun(deps.db, runId);
  const started = recordRunEvent(deps.db, runId, {
    type: 'run.started',
    title: `Run started (${run.stage})`,
    payload: { harness: run.harness, stage: run.stage },
  });
  deps.events.publish({
    type: 'run.event',
    factoryId: run.factoryId,
    factoryUid: factory.uid,
    workItemUid: workItem.uid,
    data: { runUid: run.uid, seq: started.seq, eventType: 'run.started' },
  });

  const controller = new AbortController();
  activeController = controller;
  const emit = async (event: HarnessEvent): Promise<void> => {
    const stored = recordRunEvent(deps.db, runId, event);
    deps.events.publish({
      type: 'run.event',
      factoryId: run.factoryId,
      factoryUid: factory.uid,
      workItemUid: workItem.uid,
      data: { runUid: run.uid, seq: stored.seq, eventType: event.type, title: event.title },
    });
  };

  const harness = getHarness(run.harness ?? agent.harness);
  const availability = await harness.isAvailable();
  if (!availability.available) {
    await emit({ type: 'error', title: 'Harness unavailable', detail: availability.reason ?? '' });
    return finishRun(deps.db, deps.events, runId, {
      status: 'FAILED',
      error: availability.reason ?? 'harness unavailable',
    });
  }

  let worktreeCreated = false;
  if (repoDir && usesWs) {
    try {
      createWorktree(repoDir, workspace, branch, baseBranch);
      worktreeCreated = true;
    } catch (error) {
      await emit({ type: 'error', title: 'Workspace setup failed', detail: String(error) });
      return finishRun(deps.db, deps.events, runId, {
        status: 'FAILED',
        error: 'workspace setup failed',
      });
    }
  }

  const context: HarnessContext = {
    run,
    workItem,
    factory: {
      id: factory.id,
      uid: factory.uid,
      name: factory.name,
      alias: factory.alias,
      settings: parseJson<Record<string, unknown>>(factoryRow.settings, {}),
    },
    agent,
    repositories: repoDtos,
    workspace: repoDir && usesWs ? workspace : repoDir ?? workspace,
    instructions: buildInstructions(agent),
    skills: skillRows.map((row) => ({ name: row.name, content: row.content })),
    secrets: loadSecrets(deps, agent),
    allowCommands: deps.allowCommands,
    hasVerifyAgent: hasVerifyAgent(deps.db, run.factoryId),
    demoSpeed: deps.demoSpeed,
    signal: controller.signal,
    emit,
  };

  // §9.3: `stopWorker` aborts the in-flight run. The harness may not observe the
  // signal itself, so race it against the abort and finish INTERRUPTED.
  const harnessPromise = harness.run(context);
  let outcome: HarnessOutcome;
  try {
    outcome = await raceHarness(harnessPromise, controller.signal);
  } finally {
    if (activeController === controller) activeController = null;
  }

  if (outcome.kind === 'aborted') {
    // A harness that ignores the signal keeps running in the background; its
    // result is discarded, so it must not reject unhandled.
    harnessPromise.catch(() => undefined);
    await emit({ type: 'error', title: 'Run interrupted', detail: 'The worker stopped mid-run.' });
    cleanup(repoDir, workspace, worktreeCreated, deps.keepWorkspaces);
    return finishRun(deps.db, deps.events, runId, {
      status: 'INTERRUPTED',
      error: 'worker stopped',
    });
  }

  if (outcome.kind === 'error') {
    const error = outcome.error;
    const message = error instanceof Error ? error.message : String(error);
    await emit({ type: 'error', title: 'Harness threw', detail: message });
    cleanup(repoDir, workspace, worktreeCreated, deps.keepWorkspaces);
    return finishRun(deps.db, deps.events, runId, { status: 'FAILED', error: message });
  }

  const result: HarnessResult = outcome.value;

  const artifactIds: string[] = [];
  for (const artifact of result.artifacts) {
    const stored = createArtifact(deps.db, {
      runId,
      workItemId: workItem.id,
      kind: artifact.kind,
      name: artifact.name,
      content: artifact.content,
      mime: artifact.mime,
      dataDir: deps.dataDir,
    });
    artifactIds.push(stored.id);
    await emit({ type: 'artifact', title: `Artifact ${artifact.name}`, payload: { kind: artifact.kind } });
  }

  let diff: { diff: string; additions: number; deletions: number; filesChanged: number } | null = null;
  if (repoDir && usesWs && worktreeCreated) {
    try {
      diff = diffAgainstBase(workspace, baseBranch);
    } catch {
      diff = null;
    }
  }
  if (diff && diff.filesChanged > 0) {
    const stored = createArtifact(deps.db, {
      runId,
      workItemId: workItem.id,
      kind: 'DIFF',
      name: 'diff.patch',
      content: diff.diff,
      mime: 'text/x-patch',
      dataDir: deps.dataDir,
    });
    artifactIds.push(stored.id);
  }

  let pullRequestId: string | null = null;
  if (result.pullRequest && repoDtos[0]) {
    const pr = openLocalPr(deps.db, deps.events, {
      factoryId: run.factoryId,
      workItemId: workItem.id,
      runId,
      repositoryId: repoDtos[0].id,
      title: result.pullRequest.title,
      body: result.pullRequest.body,
      branch: result.pullRequest.branch,
      baseBranch: result.pullRequest.baseBranch,
      diff: diff?.diff ?? '',
      additions: diff?.additions ?? 0,
      deletions: diff?.deletions ?? 0,
      filesChanged: diff?.filesChanged ?? 0,
      authorType: 'AGENT',
    });
    pullRequestId = pr.id;
  }

  const finalized = finalizeRun(deps, {
    run,
    workItem,
    result,
    commitSha: result.commitSha ?? null,
    branch: result.branch ?? branch,
    baseBranch: result.baseBranch ?? baseBranch,
    pullRequestId,
  });

  cleanup(repoDir, workspace, worktreeCreated, deps.keepWorkspaces);
  return finalized;
}

interface FinalizeInput {
  run: RunDto;
  workItem: WorkItemDto;
  result: HarnessResult;
  commitSha: string | null;
  branch: string;
  baseBranch: string;
  pullRequestId: string | null;
}

/**
 * Applies the §8.5 stage transitions. Spec runs stop at `SPEC_APPROVAL` when the
 * factory requires approval; review runs hand off to the human at `PR_REVIEW`.
 */
function finalizeRun(deps: WorkerDeps, input: FinalizeInput): RunDto {
  const { run, workItem, result } = input;
  const common = {
    commitSha: input.commitSha,
    branch: input.branch,
    baseBranch: input.baseBranch,
    pullRequestId: input.pullRequestId,
    inputTokens: result.inputTokens ?? null,
    outputTokens: result.outputTokens ?? null,
    costCents: result.costCents ?? null,
  };

  if (result.status === 'FAILED') {
    return finishRun(deps.db, deps.events, run.id, {
      status: 'FAILED',
      error: result.error ?? 'failed',
      ...common,
    });
  }

  if (result.status === 'BLOCKED') {
    if (run.stage === 'REVIEW') {
      // §8.5: blocking findings send the item back to implement with a bumped
      // revision. At the revision cap no further revision is allowed, so the
      // item stays blocked for a human instead of looping forever.
      const revised = tryBumpRevision(deps, workItem.id);
      return finishRun(deps.db, deps.events, run.id, {
        status: 'BLOCKED',
        error: result.error ?? 'blocking review findings',
        ...(revised ? { advanceTo: 'IMPLEMENT' as const } : {}),
        ...common,
      });
    }
    return finishRun(deps.db, deps.events, run.id, {
      status: 'BLOCKED',
      error: result.error ?? 'blocked',
      ...common,
    });
  }

  switch (run.stage) {
    case 'TRIAGE':
      return finishRun(deps.db, deps.events, run.id, {
        status: 'SUCCEEDED',
        advanceTo: 'SPEC',
        ...common,
      });
    case 'SPEC': {
      const approval = specApprovalOf(deps, run.factoryId);
      createSpecReview(deps.db, {
        workItemId: workItem.id,
        runId: run.id,
        status: approval === 'required' ? 'PENDING' : 'APPROVED',
        requestedBy: workItem.requesterUserId,
      });
      const finished = finishRun(deps.db, deps.events, run.id, {
        status: 'SUCCEEDED',
        ...(approval === 'required' ? {} : { advanceTo: 'IMPLEMENT' as const }),
        ...common,
      });
      if (approval === 'required') {
        // §8.4: hold at SPEC until a human approves the spec.
        transitionWorkItem(deps.db, deps.events, {
          workItemId: workItem.id,
          actorUserId: null,
          toCheckpoint: 'SPEC_APPROVAL',
          reason: `run ${run.uid} awaits spec approval`,
        });
        notifyHuman(deps, workItem, run.id, 'SPEC_REVIEW');
      }
      return finished;
    }
    case 'IMPLEMENT':
      return finishRun(deps.db, deps.events, run.id, {
        status: 'SUCCEEDED',
        advanceTo: 'REVIEW',
        ...common,
      });
    case 'REVIEW': {
      const finished = finishRun(deps.db, deps.events, run.id, {
        status: 'SUCCEEDED',
        ...common,
      });
      // §8.4: the human reviews and merges. Hold at REVIEW with PR_REVIEW.
      transitionWorkItem(deps.db, deps.events, {
        workItemId: workItem.id,
        actorUserId: null,
        toCheckpoint: 'PR_REVIEW',
        reason: `run ${run.uid} awaits pull request review`,
      });
      notifyHuman(deps, workItem, run.id, 'PR_REVIEW');
      return finished;
    }
    default:
      return finishRun(deps.db, deps.events, run.id, { status: 'SUCCEEDED', ...common });
  }
}

/**
 * Bumps the revision, capped at `MAX_REVISIONS`. Returns false at the cap so the
 * caller can keep the item at its gate instead of looping.
 */
function tryBumpRevision(deps: WorkerDeps, workItemId: string): boolean {
  try {
    bumpRevision(deps.db, workItemId, null);
    return true;
  } catch (error) {
    if (error instanceof AppError && error.code === 'conflict') return false;
    throw error;
  }
}

function notifyHuman(
  deps: WorkerDeps,
  workItem: WorkItemDto,
  runId: string,
  kind: 'SPEC_REVIEW' | 'PR_REVIEW',
): void {
  const userId = workItem.requesterUserId;
  if (!userId) return;
  createAttention(deps.db, deps.events, {
    userId,
    workItemId: workItem.id,
    runId,
    kind,
  });
}

function specApprovalOf(deps: WorkerDeps, factoryId: string): 'required' | 'auto' | 'never' {
  const factory = deps.db.select().from(factories).where(eq(factories.id, factoryId)).get();
  const settings = parseJson<Record<string, unknown>>(factory?.settings ?? '{}', {});
  const value = settings.specApproval;
  return value === 'auto' || value === 'never' ? value : 'required';
}

export interface DispatchAfterInput {
  factoryId: string;
  workItemId: string;
  title: string;
  prompt: string;
  requesterUserId: string | null;
  baseBranch?: string | null;
}

/** Enqueues the next stage-advancing run for a work item, if one is due. */
export function dispatchNextRun(deps: WorkerDeps, input: DispatchAfterInput): RunDto | null {
  const row = deps.db.select().from(workItems).where(eq(workItems.id, input.workItemId)).get();
  if (!row) return null;
  // §8.4: the gate is the source of truth for IMPLEMENT, not the checkpoint
  // alone. A cleared checkpoint with no approved spec still must not implement.
  if (row.stage === 'IMPLEMENT' && requireSpecApproval(deps.db, input.workItemId)) {
    return null;
  }
  const dispatch = nextDispatchFor(deps.db, {
    factoryId: input.factoryId,
    stage: row.stage as WorkItemDto['stage'],
    checkpoint: row.checkpoint as WorkItemDto['checkpoint'],
    status: row.status,
  });
  if (!dispatch) return null;
  return enqueueRun(deps.db, deps.events, {
    factoryId: input.factoryId,
    workItemId: input.workItemId,
    agentId: dispatch.agent.id,
    stage: dispatch.stage,
    title: input.title,
    prompt: input.prompt,
    createdByUserId: input.requesterUserId,
    harness: dispatch.agent.harness ?? 'demo',
    baseBranch: input.baseBranch ?? null,
  });
}

let interval: NodeJS.Timeout | null = null;
let running = false;
let activeController: AbortController | null = null;

/** Starts the poll loop, guarded against overlapping ticks. */
export function startWorker(deps: WorkerDeps, intervalMs = 500): void {
  if (interval) return;
  interval = setInterval(() => {
    if (running) return;
    running = true;
    void runOnce(deps)
      .catch(() => undefined)
      .finally(() => {
        running = false;
      });
  }, intervalMs);
  interval.unref?.();
}

export function stopWorker(): void {
  if (interval) {
    clearInterval(interval);
    interval = null;
  }
  activeController?.abort();
  activeController = null;
}
