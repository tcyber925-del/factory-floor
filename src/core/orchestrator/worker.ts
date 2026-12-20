import { copyFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import type { Db } from '../../db/client';
import { agents, factories, repositories, runs, skills, workItems } from '../../db/schema';
import type { Config, RuntimeConfig } from '../../shared/config';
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
import { normalizeModelOrHarness } from '../defaults';
import { parseJson } from '../json';
import { createArtifact } from '../artifacts';
import {
  branchExists,
  createWorktree,
  deleteBranch,
  detachWorktree,
  diffAgainstBase,
  pruneWorktrees,
  removeWorktree,
} from '../git';
import { readFactoryConfig } from '../harness/factory-config';
import { getHarness } from '../harness/registry';
import type { HarnessContext, HarnessEvent, HarnessResult } from '../harness/types';
import { openPr } from '../pull-requests';
import { claimNextRun, enqueueRun, finishRun, getRun, recordRunEvent, startRun } from '../runs';
import { revealSecret } from '../secrets';
import { branchNameFor, primaryRepository, repoPathFor, workspacePathFor } from '../workspaces';
import { createAttention } from '../attention';
import { bumpRevision, transitionWorkItem, type EventPublisher } from '../work-items';
import { createSpecReview, requireSpecApproval } from './gates';
import { hasVerifyAgent, isBenchmarkWorkItem, nextDispatchFor } from './lifecycle';

export interface WorkerDeps {
  db: Db;
  events: EventPublisher;
  dataDir: string;
  secretKey: string;
  allowCommands: boolean;
  demoSpeed: number;
  keepWorkspaces: boolean;
  /** Wall-clock budget for one run; mirrors the stale-run recovery timeout. */
  runTimeoutMs: number;
  /** How often to re-read the run row while the harness executes. */
  cancelPollMs?: number;
  /** Opt-in live forge; off unless the caller supplies it from `RuntimeConfig`. */
  liveMode?: boolean;
  /** GitHub credential for the live forge. */
  githubToken?: string;
  /** Resolved app config, so a live harness reads the same settings as the worker. */
  config?: Config;
}

/** One construction of `WorkerDeps` for every caller that starts runs. */
export function buildWorkerDeps(input: {
  db: Db;
  events: EventPublisher;
  config: RuntimeConfig;
}): WorkerDeps {
  return {
    db: input.db,
    events: input.events,
    dataDir: input.config.dataDir,
    secretKey: input.config.secretKey ?? '',
    allowCommands: input.config.allowAgentCommands,
    demoSpeed: input.config.demoSpeed,
    keepWorkspaces: input.config.keepWorkspaces,
    runTimeoutMs: input.config.runTimeoutMs,
    liveMode: input.config.liveMode,
    githubToken: input.config.githubToken,
    config: input.config,
  };
}

function toAgentDto(row: typeof agents.$inferSelect): AgentDto {
  return {
    ...row,
    model: normalizeModelOrHarness(row.model),
    harness: normalizeModelOrHarness(row.harness),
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
 * SPEC isolates harness side effects; REVIEW reads the run branch; IMPLEMENT and
 * VERIFY operate on the branch. Running them in the main checkout would mutate
 * it or diff an unchanged tree.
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

function cleanup(
  repoDir: string | null,
  workspace: string,
  created: boolean,
  keep: boolean,
  branch: string,
  deleteRef: boolean,
): void {
  if (!repoDir || !created) return;
  let worktreePresent = existsSync(workspace);
  if (!keep) {
    try {
      removeWorktree(repoDir, workspace);
      worktreePresent = false;
    } catch {
      // A leftover worktree is harmless; never fail a completed run on cleanup.
    }
  }
  // A branch checked out in a surviving worktree cannot be deleted, and the
  // next stage cannot check it out either. Detach first so the branch is free
  // even when the worktree is kept for debugging or removal failed.
  if (worktreePresent) {
    try {
      detachWorktree(workspace);
    } catch {
      // Fall through to prune: a stale registration may still block the delete.
    }
  }
  if (!deleteRef) return;
  try {
    pruneWorktrees(repoDir);
  } catch {
    // A stale registration is harmless on its own; never fail a completed run.
  }
  try {
    deleteBranch(repoDir, branch);
  } catch {
    // A leftover branch is harmless; never fail a completed run on cleanup.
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
  const primaryRepo = primaryRepository(repoRows);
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

  const baseBranch = run.baseBranch ?? primaryRepo?.defaultBranch ?? 'main';
  const repoDir = primaryRepo ? repoPathFor(primaryRepo, deps.dataDir) : null;
  const workspace = workspacePathFor(deps.dataDir, runId);
  const branch = branchForWorkItem(run, workItem);
  const usesWs = usesWorktree(run.stage);

  if (run.cancelRequested) {
    recordRunEvent(deps.db, runId, { type: 'cancelled', title: 'Run cancelled before start' });
    return finishRun(deps.db, deps.events, runId, { status: 'CANCELLED' });
  }

  startRun(deps.db, runId, { timeoutMs: deps.runTimeoutMs });
  // `recordRunEvent` publishes the `run.event` itself, so the worker never
  // hand-builds a payload: one shape for every producer.
  recordRunEvent(
    deps.db,
    runId,
    {
      type: 'run.started',
      title: `Run started (${run.stage})`,
      payload: { harness: run.harness, stage: run.stage },
    },
    deps.events,
  );

  const controller = new AbortController();
  activeControllers.set(runId, controller);
  const emit = async (event: HarnessEvent): Promise<void> => {
    recordRunEvent(deps.db, runId, event, deps.events);
  };
  // Every exit path clears the controller, so a later interrupt never aborts a
  // run that already returned.
  const releaseController = (): void => {
    if (activeControllers.get(runId) === controller) activeControllers.delete(runId);
    abortReasons.delete(runId);
  };

  try {
    return await executeRun(deps, {
      run,
      runId,
      factory,
      factoryRow,
      workItem,
      agent,
      repoDtos,
      skillRows,
      repoDir,
      workspace,
      branch,
      baseBranch,
      usesWs,
      primaryRepo,
      controller,
      emit,
    });
  } finally {
    releaseController();
  }
}

interface ExecuteRunInput {
  run: RunDto;
  runId: string;
  factory: FactorySummary;
  factoryRow: typeof factories.$inferSelect;
  workItem: WorkItemDto;
  agent: AgentDto;
  repoDtos: RepositoryDto[];
  skillRows: { name: string; content: string }[];
  repoDir: string | null;
  workspace: string;
  branch: string;
  baseBranch: string;
  usesWs: boolean;
  primaryRepo: { id: string } | null;
  controller: AbortController;
  emit(event: HarnessEvent): Promise<void>;
}

async function executeRun(deps: WorkerDeps, input: ExecuteRunInput): Promise<RunDto> {
  // One source of truth when the resolved config is present; the legacy field
  // remains for callers that build deps by hand.
  const liveMode = deps.config?.liveMode ?? deps.liveMode === true;
  const {
    run,
    runId,
    factory,
    factoryRow,
    workItem,
    agent,
    repoDtos,
    skillRows,
    repoDir,
    workspace,
    branch,
    baseBranch,
    usesWs,
    primaryRepo,
    controller,
    emit,
  } = input;

  const harness = getHarness(normalizeModelOrHarness(run.harness) ?? normalizeModelOrHarness(agent.harness) ?? 'demo', {
    liveMode,
    config: deps.config,
  });
  const availability = await harness.isAvailable();
  if (!availability.available) {
    await emit({ type: 'error', title: 'Harness unavailable', detail: availability.reason ?? '' });
    return finishRun(deps.db, deps.events, runId, {
      status: 'FAILED',
      error: availability.reason ?? 'harness unavailable',
    });
  }

  if (repoDir && usesWs && !existsSync(join(repoDir, '.git'))) {
    const detail = `repository not cloned at ${repoDir}; clone it before running, for example: git clone <repository-url> ${repoDir}`;
    await emit({ type: 'error', title: 'Repository not cloned', detail });
    return finishRun(deps.db, deps.events, runId, {
      status: 'FAILED',
      error: detail,
    });
  }

  const branchExistedBefore = repoDir !== null && branchExists(repoDir, branch);
  const deleteSpecBranch = run.stage === 'SPEC' && !branchExistedBefore;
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
    // `factory.config.json` is local configuration, not tracked source. A new
    // worktree does not inherit it, and the harness needs it before the first
    // command (the demo REVIEW otherwise reports "no test command"). The copy is
    // best-effort: a failed copy must not strand the just-created worktree, and
    // the harness reports the missing config itself.
    try {
      const configSource = join(repoDir, 'factory.config.json');
      const configTarget = join(workspace, 'factory.config.json');
      if (existsSync(configSource) && !existsSync(configTarget)) {
        copyFileSync(configSource, configTarget);
      }
    } catch (error) {
      await emit({ type: 'step', title: 'Factory config not copied', detail: String(error) });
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
  // A run cancelled or timed out while executing must also stop: nothing else
  // re-reads the row once the run has started.
  let stopReason: 'cancelled' | 'timeout' | 'interrupted' | null = null;
  const requestStop = (reason: 'cancelled' | 'timeout' | 'interrupted'): void => {
    stopReason ??= reason;
    controller.abort();
  };
  const pollMs = deps.cancelPollMs ?? 1000;
  const watcher = setInterval(() => {
    if (stopReason) return;
    const current = deps.db.select().from(runs).where(eq(runs.id, runId)).get();
    if (!current) return;
    if (current.cancelRequested) {
      requestStop('cancelled');
      return;
    }
    if (current.timeoutAt && current.timeoutAt <= new Date().toISOString()) {
      requestStop('timeout');
    }
  }, pollMs);
  watcher.unref?.();

  let harnessPromise: Promise<HarnessResult>;
  let outcome: HarnessOutcome;
  try {
    harnessPromise = harness.run(context);
    outcome = await raceHarness(harnessPromise, controller.signal);
  } catch (error) {
    clearInterval(watcher);
    // `harness.run` may throw before it returns a promise; that must still
    // finish the run rather than leave it INPROGRESS holding a global slot.
    const message = error instanceof Error ? error.message : String(error);
    await emit({ type: 'error', title: 'Harness threw', detail: message });
    cleanup(repoDir, workspace, worktreeCreated, deps.keepWorkspaces, branch, deleteSpecBranch);
    return finishRun(deps.db, deps.events, runId, { status: 'FAILED', error: message });
  }
  clearInterval(watcher);

  if (outcome.kind === 'aborted') {
    // A caller that aborted the run directly records why; the poll watcher may
    // not have ticked yet, and without this the run would report INTERRUPTED.
    stopReason ??= abortReasons.get(runId) ?? null;
    abortReasons.delete(runId);
    // A harness that ignores the signal keeps running in the background; its
    // result is discarded, so it must not reject unhandled.
    harnessPromise.catch(() => undefined);
    cleanup(repoDir, workspace, worktreeCreated, deps.keepWorkspaces, branch, deleteSpecBranch);
    if (stopReason === 'timeout') {
      await emit({
        type: 'error',
        title: 'Run timed out',
        detail: 'The run exceeded its wall-clock budget and was stopped.',
      });
      return finishRun(deps.db, deps.events, runId, {
        status: 'FAILED',
        error: 'run exceeded its timeout',
      });
    }
    if (stopReason === 'cancelled') {
      await emit({ type: 'cancelled', title: 'Run cancelled', detail: 'Cancellation was requested.' });
      return finishRun(deps.db, deps.events, runId, {
        status: 'CANCELLED',
        error: 'cancelled by request',
      });
    }
    if (stopReason === 'interrupted') {
      await emit({ type: 'error', title: 'Run interrupted', detail: 'An interrupt was requested.' });
      return finishRun(deps.db, deps.events, runId, {
        status: 'INTERRUPTED',
        error: 'interrupted by request',
      });
    }
    await emit({ type: 'error', title: 'Run interrupted', detail: 'The worker stopped mid-run.' });
    return finishRun(deps.db, deps.events, runId, {
      status: 'INTERRUPTED',
      error: 'worker stopped',
    });
  }

  if (outcome.kind === 'error') {
    const error = outcome.error;
    const message = error instanceof Error ? error.message : String(error);
    await emit({ type: 'error', title: 'Harness threw', detail: message });
    cleanup(repoDir, workspace, worktreeCreated, deps.keepWorkspaces, branch, deleteSpecBranch);
    return finishRun(deps.db, deps.events, runId, { status: 'FAILED', error: message });
  }

  const allowSpecPr =
    run.stage !== 'SPEC' ||
    readFactoryConfig(workspace).specPullRequest === true;

  let finalized: RunDto;
  try {
    finalized = await finalizeSuccessfulRun(deps, {
      run,
      runId,
      workItem,
      outcome: outcome.value,
      repoDir,
      workspace,
      branch,
      baseBranch,
      usesWs,
      worktreeCreated,
      primaryRepo,
      allowSpecPr,
      emit,
    });
  } catch (error) {
    // An exception between a successful harness run and `finishRun` (artifact
    // write, PR open) must still finish the run: leaving it INPROGRESS would
    // hold a global slot until the next restart.
    const message = error instanceof Error ? error.message : String(error);
    await emit({ type: 'error', title: 'Run finalization failed', detail: message });
    return finishRun(deps.db, deps.events, runId, { status: 'FAILED', error: message });
  } finally {
    // Keep the spec branch only when this run will actually open a PR.
    const deleteRef =
      deleteSpecBranch &&
      (outcome.kind !== 'result' ||
        outcome.value.pullRequest === undefined ||
        !allowSpecPr);
    cleanup(repoDir, workspace, worktreeCreated, deps.keepWorkspaces, branch, deleteRef);
  }

  // §9.1/§8.5: nothing else queues the next stage, so a run that advanced the
  // item hands off here. Decide from the item's resulting state, not the run's
  // status: a BLOCKED review that bumped the revision advances the item to
  // IMPLEMENT and must hand off, while a BLOCKED review at the revision cap
  // leaves it BLOCKED at REVIEW and must not re-queue itself forever.
  // `dispatchNextRun` refuses at a human gate, on a terminal stage, and when no
  // agent of the required type exists.
  const settled = deps.db.select().from(workItems).where(eq(workItems.id, workItem.id)).get();
  if (settled && settled.status === 'ACTIVE') {
    dispatchNextRun(deps, {
      factoryId: run.factoryId,
      workItemId: workItem.id,
      title: workItem.title,
      prompt: run.prompt,
      requesterUserId: run.createdByUserId ?? workItem.requesterUserId,
      baseBranch,
    });
  }
  return finalized;
}

interface FinalizeSuccessfulInput {
  run: RunDto;
  runId: string;
  workItem: WorkItemDto;
  outcome: HarnessResult;
  repoDir: string | null;
  workspace: string;
  branch: string;
  baseBranch: string;
  usesWs: boolean;
  worktreeCreated: boolean;
  primaryRepo: { id: string } | null;
  allowSpecPr: boolean;
  emit(event: HarnessEvent): Promise<void>;
}

async function finalizeSuccessfulRun(
  deps: WorkerDeps,
  input: FinalizeSuccessfulInput,
): Promise<RunDto> {
  const { run, runId, workItem, workspace, branch, baseBranch, primaryRepo, emit } = input;
  const result: HarnessResult = input.outcome;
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
    await emit({
      type: 'artifact',
      title: `Artifact ${artifact.name}`,
      payload: { kind: artifact.kind },
    });
  }

  let diff: { diff: string; additions: number; deletions: number; filesChanged: number } | null = null;
  if (input.repoDir && input.usesWs && input.worktreeCreated) {
    try {
      diff = diffAgainstBase(workspace, result.diffBase ?? baseBranch);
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
  if (result.pullRequest && primaryRepo && input.allowSpecPr) {
    const pr = await openPr(
      deps.db,
      deps.events,
      {
        factoryId: run.factoryId,
        workItemId: workItem.id,
        runId,
        repositoryId: primaryRepo.id,
        title: result.pullRequest.title,
        body: result.pullRequest.body,
        branch: result.pullRequest.branch,
        baseBranch: result.pullRequest.baseBranch,
        diff: diff?.diff ?? '',
        additions: diff?.additions ?? 0,
        deletions: diff?.deletions ?? 0,
        filesChanged: diff?.filesChanged ?? 0,
        authorType: 'AGENT',
        url: result.pullRequest.url ?? null,
        number: result.pullRequest.number ?? null,
        draft: run.stage === 'IMPLEMENT' ? false : result.pullRequest.draft,
      },
      {
        liveMode: deps.config?.liveMode ?? deps.liveMode === true,
        githubToken: deps.githubToken,
        repoDir: input.repoDir,
      },
    );
    pullRequestId = pr.id;
  }

  return finalizeRun(deps, {
    run,
    workItem,
    result,
    commitSha: result.commitSha ?? null,
    branch: result.branch ?? branch,
    baseBranch: result.baseBranch ?? baseBranch,
    pullRequestId,
  });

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
      // §8.5: the foreman decision routes the item — SPEC, or straight to
      // IMPLEMENT for a small explicit change. Default to SPEC when the harness
      // gave no decision.
      if (result.nextStage === 'IMPLEMENT') {
        // Skipping spec is legitimate, but the IMPLEMENT gate reads the latest
        // spec review, so record the skip as an approved review instead of
        // leaving the item stranded behind a gate it never met.
        createSpecReview(deps.db, {
          workItemId: workItem.id,
          runId: run.id,
          status: 'APPROVED',
          requestedBy: workItem.requesterUserId,
          comment: 'Spec skipped by foreman decision (§8.5).',
        });
      }
      return finishRun(deps.db, deps.events, run.id, {
        status: 'SUCCEEDED',
        advanceTo: result.nextStage === 'IMPLEMENT' ? 'IMPLEMENT' : 'SPEC',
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
    isBenchmark: isBenchmarkWorkItem(row.sourceRef),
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
const idleWaiters: Array<() => void> = [];

export type WorkerStatus = 'stopped' | 'stopping' | 'idle' | 'running';

/**
 * The loop is stopped when no interval exists; `running` covers the whole
 * runOnce call. After `stopWorker` clears the interval, an in-flight run may
 * still be unwinding: report `stopping` until its guard clears.
 */
export function getWorkerStatus(): WorkerStatus {
  if (!interval) return running ? 'stopping' : 'stopped';
  return running ? 'running' : 'idle';
}

/** Resolves when the in-flight runOnce call, if any, has unwound. */
export function whenWorkerIdle(): Promise<void> {
  if (!running) return Promise.resolve();
  return new Promise((resolve) => idleWaiters.push(resolve));
}

/**
 * Controllers of the runs executing right now, keyed by run id. A run is
 * interruptible only while its harness is in flight, so this is the handle the
 * interrupt route needs; the worker owns it and clears it on every exit path.
 */
const activeControllers = new Map<string, AbortController>();
// The reason an abort was requested, so the run finishes CANCELLED rather than
// INTERRUPTED when a caller aborts before the poll watcher observes the flag.
const abortReasons = new Map<string, 'cancelled' | 'timeout' | 'interrupted'>();

/** Stops the harness of an executing run. Returns false if it is not running. */
export function abortRun(
  runId: string,
  reason: 'cancelled' | 'timeout' | 'interrupted' = 'cancelled',
): boolean {
  const controller = activeControllers.get(runId);
  if (!controller) return false;
  abortReasons.set(runId, reason);
  controller.abort();
  activeControllers.delete(runId);
  return true;
}

/** Starts the poll loop, guarded against overlapping ticks. */
export function startWorker(deps: WorkerDeps, intervalMs = 500): void {
  if (interval) return;
  interval = setInterval(() => {
    if (running) return;
    running = true;
    void runOnce(deps)
      .catch((error: unknown) => {
        // runOnce finishes its own run on every path it can observe; anything
        // reaching here is unexpected, so log it instead of failing silently.
        console.error('[worker] runOnce failed:', error);
      })
      .finally(() => {
        running = false;
        for (const resolve of idleWaiters.splice(0)) resolve();
      });
  }, intervalMs);
  interval.unref?.();
}

export function stopWorker(): void {
  if (interval) {
    clearInterval(interval);
    interval = null;
  }
  // `running` stays true until the aborted run's own finally clears it. Clearing
  // it here would let a restart start a second run while the first unwinds.
  for (const controller of activeControllers.values()) controller.abort();
  activeControllers.clear();
}
