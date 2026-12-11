import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { pullRequests, runs, specReviews, workItems } from '../../src/db/schema';
import { createWorkItem, transitionWorkItem } from '../../src/core/work-items';
import { enqueueRun, finishRun } from '../../src/core/runs';
import { createSpecReview, createQuestion } from '../../src/core/orchestrator/gates';
import { openLocalPr, updatePrStatus } from '../../src/core/pull-requests';
import { closeApp, loginAs, loginAsRealHuman, makeApp, type TestContext } from './helpers';

const PAYMENTS = 'fac_demo_payments';

let ctx: TestContext;

beforeEach(async () => {
  ctx = await makeApp();
});

afterEach(async () => {
  await closeApp(ctx);
});

function agentId(factoryId: string, agentType: string): string {
  const row = ctx.sqlite
    .prepare('select id from agents where factory_id=? and agent_type=? limit 1')
    .get(factoryId, agentType) as { id: string } | undefined;
  if (!row) throw new Error(`no ${agentType} agent seeded for ${factoryId}`);
  return row.id;
}

function makeItem(title = 'Health endpoint') {
  return createWorkItem(ctx.db, {
    factoryId: PAYMENTS,
    requesterUserId: 'usr_sam',
    title,
    prompt: 'Add a health endpoint that reports readiness',
  });
}

/** Puts a work item at SPEC/WAITING_ON_HUMAN/SPEC_APPROVAL with a pending review. */
function itemAwaitingSpecApproval() {
  const item = makeItem();
  transitionWorkItem(ctx.db, ctx.events, {
    workItemId: item.id,
    actorUserId: null,
    toStage: 'SPEC',
    reason: 'triage done',
  });
  const run = enqueueRun(ctx.db, ctx.events, {
    factoryId: PAYMENTS,
    workItemId: item.id,
    agentId: agentId(PAYMENTS, 'SPEC'),
    stage: 'SPEC',
    title: 'Spec',
    prompt: item.prompt,
  });
  createSpecReview(ctx.db, {
    workItemId: item.id,
    runId: run.id,
    status: 'PENDING',
    requestedBy: 'usr_sam',
  });
  // The spec run completes (holding the item at the gate), as the worker does.
  finishRun(ctx.db, ctx.events, run.id, {
    status: 'SUCCEEDED',
    advanceTo: 'SPEC',
    advanceToCheckpoint: 'SPEC_APPROVAL',
  });
  return item;
}

function workItemRow(id: string) {
  return ctx.db.select().from(workItems).where(eq(workItems.id, id)).get()!;
}

/** Creates an agent-owned API key for Ada and returns the bearer token. */
async function agentToken(): Promise<string> {
  const cookie = await loginAs(ctx.app, 'ada@acme.dev');
  const response = await ctx.app.inject({
    method: 'POST',
    url: '/api/app/api-keys',
    headers: { cookie },
    payload: { name: 'reviewer-bot', actorType: 'AGENT' },
  });
  expect(response.statusCode).toBe(201);
  return (response.json() as { key: string }).key;
}

describe('agent prohibition on human gates', () => {
  it('rejects an agent key approving a spec, and mutates nothing', async () => {
    const item = itemAwaitingSpecApproval();
    const before = workItemRow(item.id);
    const token = await agentToken();
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/work-items/${item.uid}/approve-spec`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode).toBe(403);
    const after = workItemRow(item.id);
    expect(after.stage).toBe(before.stage);
    expect(after.checkpoint).toBe(before.checkpoint);
    const reviews = ctx.db.select().from(specReviews).where(eq(specReviews.workItemId, item.id)).all();
    expect(reviews.every((review) => review.status === 'PENDING')).toBe(true);
  });

  it('rejects an agent key merging a pull request, and mutates nothing', async () => {
    const item = makeItem('Merge me');
    const pr = openLocalPr(ctx.db, ctx.events, {
      factoryId: PAYMENTS,
      workItemId: item.id,
      runId: null,
      repositoryId: repoId(),
      title: 'Merge me',
      branch: 'factory/abc-merge-me',
      baseBranch: 'main',
    });
    const token = await agentToken();
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/work-items/${item.uid}/merge`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode).toBe(403);
    const row = ctx.db.select().from(pullRequests).where(eq(pullRequests.id, pr.id)).get()!;
    expect(row.status).toBe('DRAFT');
  });
});

describe('demo mode lets seeded identities use the human gates', () => {
  it('reports working capabilities to a seeded demo user', async () => {
    const item = makeItem('Demo capabilities');
    const cookie = await loginAs(ctx.app, 'sam@acme.dev');
    const response = await ctx.app.inject({
      method: 'GET',
      url: `/api/app/work-items/${item.uid}`,
      headers: { cookie },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().capabilities).toEqual({
      approveSpec: true,
      merge: true,
      answer: true,
      cancel: true,
    });
  });

  it('approves a spec as a seeded demo user', async () => {
    const item = itemAwaitingSpecApproval();
    const cookie = await loginAs(ctx.app, 'sam@acme.dev');
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/work-items/${item.uid}/approve-spec`,
      headers: { cookie },
    });
    expect(response.statusCode).toBe(200);
    expect(workItemRow(item.id).stage).toBe('IMPLEMENT');
  });

  it('merges a pull request as a seeded demo user', async () => {
    const item = makeItem('Demo merge');
    for (const stage of ['SPEC', 'IMPLEMENT', 'REVIEW'] as const) {
      transitionWorkItem(ctx.db, ctx.events, {
        workItemId: item.id,
        actorUserId: null,
        toStage: stage,
        reason: stage,
      });
    }
    const repoDir = repoDirOf();
    const branch = 'factory/demo-merge';
    execFileSync('git', ['checkout', '-b', branch], { cwd: repoDir });
    execFileSync('sh', ['-c', 'echo change >> README.md'], { cwd: repoDir });
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-am', 'change'], {
      cwd: repoDir,
    });
    execFileSync('git', ['checkout', 'main'], { cwd: repoDir });

    const pr = openLocalPr(ctx.db, ctx.events, {
      factoryId: PAYMENTS,
      workItemId: item.id,
      runId: null,
      repositoryId: repoId(),
      title: 'Demo merge',
      branch,
      baseBranch: 'main',
      authorType: 'AGENT',
    });
    const cookie = await loginAs(ctx.app, 'sam@acme.dev');
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/work-items/${item.uid}/merge`,
      headers: { cookie },
    });
    expect(response.statusCode).toBe(200);
    expect(ctx.db.select().from(pullRequests).where(eq(pullRequests.id, pr.id)).get()?.status).toBe(
      'MERGED',
    );
  });

  it('answers a gate question as a seeded demo user', async () => {
    const item = makeItem('Demo answer');
    transitionWorkItem(ctx.db, ctx.events, {
      workItemId: item.id,
      actorUserId: null,
      toStage: 'SPEC',
      reason: 'triage done',
    });
    createQuestion(ctx.db, {
      workItemId: item.id,
      runId: null,
      agentId: null,
      question: 'Which region?',
    });
    transitionWorkItem(ctx.db, ctx.events, {
      workItemId: item.id,
      actorUserId: null,
      toCheckpoint: 'QUESTION',
      reason: 'awaiting an answer',
    });
    const cookie = await loginAs(ctx.app, 'sam@acme.dev');
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/work-items/${item.uid}/answer`,
      headers: { cookie },
      payload: { answer: 'eu-west-1' },
    });
    expect(response.statusCode).toBe(200);
  });

  it('cancels a work item as a seeded demo user', async () => {
    const item = makeItem('Demo cancel');
    const cookie = await loginAs(ctx.app, 'sam@acme.dev');
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/work-items/${item.uid}/cancel`,
      headers: { cookie },
    });
    expect(response.statusCode).toBe(200);
    expect(workItemRow(item.id).stage).toBe('CANCELLED');
  });
});

describe('synthetic identity prohibition on human gates in live mode', () => {
  beforeEach(async () => {
    await closeApp(ctx);
    ctx = await makeApp({ demoMode: false, liveMode: true });
  });

  it('rejects a seeded user approving a spec, and mutates nothing', async () => {
    const item = itemAwaitingSpecApproval();
    const before = workItemRow(item.id);
    const cookie = await loginAs(ctx.app, 'sam@acme.dev');
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/work-items/${item.uid}/approve-spec`,
      headers: { cookie },
    });
    expect(response.statusCode).toBe(403);
    const after = workItemRow(item.id);
    expect(after.stage).toBe(before.stage);
    expect(after.checkpoint).toBe(before.checkpoint);
    const reviews = ctx.db.select().from(specReviews).where(eq(specReviews.workItemId, item.id)).all();
    expect(reviews.every((review) => review.status === 'PENDING')).toBe(true);
  });

  it('rejects a seeded user merging a pull request, and mutates nothing', async () => {
    const item = makeItem('Synthetic merge');
    const pr = openLocalPr(ctx.db, ctx.events, {
      factoryId: PAYMENTS,
      workItemId: item.id,
      runId: null,
      repositoryId: repoId(),
      title: 'Synthetic merge',
      branch: 'factory/abc-synthetic-merge',
      baseBranch: 'main',
    });
    const cookie = await loginAs(ctx.app, 'sam@acme.dev');
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/work-items/${item.uid}/merge`,
      headers: { cookie },
    });
    expect(response.statusCode).toBe(403);
    const row = ctx.db.select().from(pullRequests).where(eq(pullRequests.id, pr.id)).get()!;
    expect(row.status).toBe('DRAFT');
  });

  it('rejects a seeded user answering a gate question', async () => {
    const item = makeItem('Synthetic answer');
    transitionWorkItem(ctx.db, ctx.events, {
      workItemId: item.id,
      actorUserId: null,
      toStage: 'SPEC',
      reason: 'triage done',
    });
    const question = createQuestion(ctx.db, {
      workItemId: item.id,
      runId: null,
      agentId: null,
      question: 'Which region?',
    });
    transitionWorkItem(ctx.db, ctx.events, {
      workItemId: item.id,
      actorUserId: null,
      toCheckpoint: 'QUESTION',
      reason: 'awaiting an answer',
    });
    const cookie = await loginAs(ctx.app, 'sam@acme.dev');
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/work-items/${item.uid}/answer`,
      headers: { cookie },
      payload: { answer: 'eu-west-1' },
    });
    expect(response.statusCode).toBe(403);
    const row = ctx.sqlite
      .prepare('select status, answer from questions where id=?')
      .get(question.id) as { status: string; answer: string | null };
    expect(row.status).toBe('PENDING');
    expect(row.answer).toBeNull();
  });

  it('reports no gate capabilities to a seeded user in live mode', async () => {
    const item = makeItem('Live capabilities');
    const cookie = await loginAs(ctx.app, 'sam@acme.dev');
    const response = await ctx.app.inject({
      method: 'GET',
      url: `/api/app/work-items/${item.uid}`,
      headers: { cookie },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().capabilities).toEqual({
      approveSpec: false,
      merge: false,
      answer: false,
      cancel: false,
    });
  });

  it('allows a real human to approve a spec in live mode', async () => {
    const item = itemAwaitingSpecApproval();
    const cookie = await loginAsRealHuman(ctx);
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/work-items/${item.uid}/approve-spec`,
      headers: { cookie },
    });
    expect(response.statusCode).toBe(200);
    expect(workItemRow(item.id).stage).toBe('IMPLEMENT');
  });
});

describe('demo mode does not weaken gates when live execution is enabled', () => {
  beforeEach(async () => {
    await closeApp(ctx);
    ctx = await makeApp({ demoMode: true, liveMode: true });
  });

  it('rejects a seeded user approving a spec and reports no capabilities', async () => {
    const item = itemAwaitingSpecApproval();
    const before = workItemRow(item.id);
    const cookie = await loginAs(ctx.app, 'sam@acme.dev');

    const detail = await ctx.app.inject({
      method: 'GET',
      url: `/api/app/work-items/${item.uid}`,
      headers: { cookie },
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().capabilities).toEqual({
      approveSpec: false,
      merge: false,
      answer: false,
      cancel: false,
    });

    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/work-items/${item.uid}/approve-spec`,
      headers: { cookie },
    });
    expect(response.statusCode).toBe(403);
    const after = workItemRow(item.id);
    expect(after.stage).toBe(before.stage);
    expect(after.checkpoint).toBe(before.checkpoint);
  });

  it('rejects a seeded user cancelling a work item', async () => {
    const item = makeItem('Demo plus live cancel');
    const cookie = await loginAs(ctx.app, 'sam@acme.dev');
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/work-items/${item.uid}/cancel`,
      headers: { cookie },
    });
    expect(response.statusCode).toBe(403);
    expect(workItemRow(item.id).stage).toBe('TRIAGE');
  });
});

describe('agent prohibition covers every human gate', () => {
  it('rejects an agent key answering a gate question', async () => {
    const item = makeItem('Needs an answer');
    transitionWorkItem(ctx.db, ctx.events, {
      workItemId: item.id,
      actorUserId: null,
      toStage: 'SPEC',
      reason: 'triage done',
    });
    const question = createQuestion(ctx.db, {
      workItemId: item.id,
      runId: null,
      agentId: null,
      question: 'Which region?',
    });
    transitionWorkItem(ctx.db, ctx.events, {
      workItemId: item.id,
      actorUserId: null,
      toCheckpoint: 'QUESTION',
      reason: 'awaiting an answer',
    });
    const token = await agentToken();
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/work-items/${item.uid}/answer`,
      headers: { authorization: `Bearer ${token}` },
      payload: { answer: 'eu-west-1' },
    });
    expect(response.statusCode).toBe(403);
    const row = ctx.sqlite
      .prepare('select status, answer from questions where id=?')
      .get(question.id) as { status: string; answer: string | null };
    expect(row.status).toBe('PENDING');
    expect(row.answer).toBeNull();
  });

  it('rejects an agent key cancelling a work item', async () => {
    const item = makeItem('Cancel me');
    const token = await agentToken();
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/work-items/${item.uid}/cancel`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode).toBe(403);
    expect(workItemRow(item.id).stage).toBe('TRIAGE');
  });
});

describe('gate routes refuse before mutating', () => {
  it('leaves the spec review pending when an active run blocks the dispatch', async () => {
    const item = itemAwaitingSpecApproval();
    // An active stage-advancing run makes the post-approval dispatch conflict.
    enqueueRun(ctx.db, ctx.events, {
      factoryId: PAYMENTS,
      workItemId: item.id,
      agentId: agentId(PAYMENTS, 'IMPLEMENT'),
      stage: 'IMPLEMENT',
      title: 'already running',
      prompt: 'p',
    });
    const cookie = await loginAsRealHuman(ctx);
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/work-items/${item.uid}/approve-spec`,
      headers: { cookie },
    });
    expect(response.statusCode).toBe(409);
    const reviews = ctx.db.select().from(specReviews).where(eq(specReviews.workItemId, item.id)).all();
    expect(reviews.every((review) => review.status === 'PENDING')).toBe(true);
    expect(workItemRow(item.id).stage).toBe('SPEC');
  });
});

/**
 * The seed records repository paths but does not initialise git, so a merge
 * test has to build a real repository where the row points.
 */
function repoDirOf(): string {
  const row = ctx.sqlite
    .prepare('select local_path from repositories where factory_id=? limit 1')
    .get(PAYMENTS) as { local_path: string } | undefined;
  if (!row?.local_path) throw new Error('no repository local path seeded');
  mkdirSync(row.local_path, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', args, { cwd: row.local_path });
  if (!existsSync(join(row.local_path, '.git'))) {
    git('init', '-q', '-b', 'main');
    writeFileSync(join(row.local_path, 'README.md'), '# repo\n');
    git('add', '.');
    git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
  }
  return row.local_path;
}

function repoId(): string {
  const row = ctx.sqlite
    .prepare('select id from repositories where factory_id=? limit 1')
    .get(PAYMENTS) as { id: string } | undefined;
  if (!row) throw new Error('no repository seeded');
  return row.id;
}

describe('spec approval gate', () => {
  it('approves the spec, clears the checkpoint, and advances to IMPLEMENT', async () => {
    const item = itemAwaitingSpecApproval();
    const cookie = await loginAsRealHuman(ctx);
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/work-items/${item.uid}/approve-spec`,
      headers: { cookie },
    });
    expect(response.statusCode).toBe(200);
    const row = workItemRow(item.id);
    expect(row.stage).toBe('IMPLEMENT');
    expect(row.checkpoint).toBe('NONE');
    expect(row.status).toBe('ACTIVE');
    const review = ctx.db.select().from(specReviews).where(eq(specReviews.workItemId, item.id)).all()[0]!;
    expect(review.status).toBe('APPROVED');
    const queued = ctx.db.select().from(runs).where(eq(runs.workItemId, item.id)).all();
    expect(queued.some((run) => run.stage === 'IMPLEMENT')).toBe(true);
  });

  it('requesting changes returns the item to SPEC and re-queues a spec run', async () => {
    const item = itemAwaitingSpecApproval();
    const cookie = await loginAsRealHuman(ctx);
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/work-items/${item.uid}/request-spec-changes`,
      headers: { cookie },
      payload: { comment: 'Cover the failure path' },
    });
    expect(response.statusCode).toBe(200);
    const row = workItemRow(item.id);
    expect(row.stage).toBe('SPEC');
    expect(row.checkpoint).toBe('NONE');
    const review = ctx.db.select().from(specReviews).where(eq(specReviews.workItemId, item.id)).all()[0]!;
    expect(review.status).toBe('CHANGES_REQUESTED');
    const queued = ctx.db.select().from(runs).where(eq(runs.workItemId, item.id)).all();
    expect(queued.filter((run) => run.stage === 'SPEC').length).toBeGreaterThan(1);
  });

  it('forbids a viewer from approving a spec', async () => {
    const item = itemAwaitingSpecApproval();
    const cookie = await loginAsRealHuman(ctx, { role: 'VIEWER' });
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/work-items/${item.uid}/approve-spec`,
      headers: { cookie },
    });
    expect(response.statusCode).toBe(403);
    expect(workItemRow(item.id).checkpoint).toBe('SPEC_APPROVAL');
  });
});

describe('question gate', () => {
  it('records an answer, resolves the question, and resumes', async () => {
    const item = makeItem('Needs an answer');
    transitionWorkItem(ctx.db, ctx.events, {
      workItemId: item.id,
      actorUserId: null,
      toStage: 'SPEC',
      reason: 'triage done',
    });
    const question = createQuestion(ctx.db, {
      workItemId: item.id,
      runId: null,
      agentId: null,
      question: 'Which region should this deploy to?',
    });
    transitionWorkItem(ctx.db, ctx.events, {
      workItemId: item.id,
      actorUserId: null,
      toCheckpoint: 'QUESTION',
      reason: 'awaiting an answer',
    });
    const cookie = await loginAsRealHuman(ctx);
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/work-items/${item.uid}/answer`,
      headers: { cookie },
      payload: { answer: 'eu-west-1' },
    });
    expect(response.statusCode).toBe(200);
    const row = workItemRow(item.id);
    expect(row.checkpoint).toBe('NONE');
    const answered = ctx.sqlite
      .prepare('select status, answer from questions where id=?')
      .get(question.id) as { status: string; answer: string };
    expect(answered.status).toBe('ANSWERED');
    expect(answered.answer).toBe('eu-west-1');
  });
});

describe('merge gate', () => {
  it('merges the branch, marks the PR merged, and completes the work item', async () => {
    const item = makeItem('Merge works');
    transitionWorkItem(ctx.db, ctx.events, {
      workItemId: item.id,
      actorUserId: null,
      toStage: 'SPEC',
      reason: 'triage',
    });
    transitionWorkItem(ctx.db, ctx.events, {
      workItemId: item.id,
      actorUserId: null,
      toStage: 'IMPLEMENT',
      reason: 'spec approved',
    });
    transitionWorkItem(ctx.db, ctx.events, {
      workItemId: item.id,
      actorUserId: null,
      toStage: 'REVIEW',
      reason: 'implemented',
    });

    // A real repo with a branch carrying one commit over main.
    const repoDir = repoDirOf();
    const branch = 'factory/merge-works';
    execFileSync('git', ['checkout', '-b', branch], { cwd: repoDir });
    execFileSync('sh', ['-c', 'echo change >> README.md'], { cwd: repoDir });
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-am', 'change'], {
      cwd: repoDir,
    });
    execFileSync('git', ['checkout', 'main'], { cwd: repoDir });

    const pr = openLocalPr(ctx.db, ctx.events, {
      factoryId: PAYMENTS,
      workItemId: item.id,
      runId: null,
      repositoryId: repoId(),
      title: 'Merge works',
      branch,
      baseBranch: 'main',
      authorType: 'AGENT',
    });
    const cookie = await loginAsRealHuman(ctx);
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/work-items/${item.uid}/merge`,
      headers: { cookie },
    });
    expect(response.statusCode).toBe(200);
    const merged = ctx.db.select().from(pullRequests).where(eq(pullRequests.id, pr.id)).get()!;
    expect(merged.status).toBe('MERGED');
    const row = workItemRow(item.id);
    expect(row.stage).toBe('COMPLETE');
  });

  it('merges cleanly when the base has moved ahead of the branch', async () => {
    const item = makeItem('Diverged but clean');
    for (const stage of ['SPEC', 'IMPLEMENT', 'REVIEW'] as const) {
      transitionWorkItem(ctx.db, ctx.events, {
        workItemId: item.id,
        actorUserId: null,
        toStage: stage,
        reason: stage,
      });
    }
    // Both sides add a different file, so the branches diverge without a
    // content conflict: a fast-forward-only merge would report this as one.
    const repoDir = repoDirOf();
    const branch = 'factory/diverged-clean';
    execFileSync('git', ['checkout', '-b', branch], { cwd: repoDir });
    writeFileSync(join(repoDir, 'feature.txt'), 'feature\n');
    execFileSync('git', ['add', '.'], { cwd: repoDir });
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'feature'], {
      cwd: repoDir,
    });
    execFileSync('git', ['checkout', 'main'], { cwd: repoDir });
    writeFileSync(join(repoDir, 'other.txt'), 'other\n');
    execFileSync('git', ['add', '.'], { cwd: repoDir });
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'other'], {
      cwd: repoDir,
    });

    const pr = openLocalPr(ctx.db, ctx.events, {
      factoryId: PAYMENTS,
      workItemId: item.id,
      runId: null,
      repositoryId: repoId(),
      title: 'Diverged but clean',
      branch,
      baseBranch: 'main',
      authorType: 'AGENT',
    });
    updatePrStatus(ctx.db, ctx.events, pr.id, 'OPEN');
    const cookie = await loginAsRealHuman(ctx);
    // A merge commit needs a message. `GIT_MERGE_AUTOEDIT=yes` is a common
    // global setting, and with it git opens an editor unless told not to. A
    // server has no editor, so the merge must not depend on one.
    const previousEditor = process.env.GIT_EDITOR;
    const previousAutoEdit = process.env.GIT_MERGE_AUTOEDIT;
    process.env.GIT_EDITOR = 'false';
    process.env.GIT_MERGE_AUTOEDIT = 'yes';
    let response;
    try {
      response = await ctx.app.inject({
        method: 'POST',
        url: `/api/app/work-items/${item.uid}/merge`,
        headers: { cookie },
      });
    } finally {
      if (previousEditor === undefined) delete process.env.GIT_EDITOR;
      else process.env.GIT_EDITOR = previousEditor;
      if (previousAutoEdit === undefined) delete process.env.GIT_MERGE_AUTOEDIT;
      else process.env.GIT_MERGE_AUTOEDIT = previousAutoEdit;
    }
    expect(response.statusCode).toBe(200);
    expect(ctx.db.select().from(pullRequests).where(eq(pullRequests.id, pr.id)).get()?.status).toBe(
      'MERGED',
    );
    // The merge commit brought the feature file into main.
    expect(existsSync(join(repoDir, 'feature.txt'))).toBe(true);
  });

  it('returns 409 and leaves the PR open when the merge conflicts', async () => {
    const item = makeItem('Conflict');
    transitionWorkItem(ctx.db, ctx.events, {
      workItemId: item.id,
      actorUserId: null,
      toStage: 'SPEC',
      reason: 'triage',
    });
    transitionWorkItem(ctx.db, ctx.events, {
      workItemId: item.id,
      actorUserId: null,
      toStage: 'IMPLEMENT',
      reason: 'spec approved',
    });
    transitionWorkItem(ctx.db, ctx.events, {
      workItemId: item.id,
      actorUserId: null,
      toStage: 'REVIEW',
      reason: 'implemented',
    });

    const repoDir = repoDirOf();
    const branch = 'factory/conflict';
    execFileSync('git', ['checkout', '-b', branch], { cwd: repoDir });
    execFileSync('sh', ['-c', 'printf "branch\\n" > README.md'], { cwd: repoDir });
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-am', 'branch'], {
      cwd: repoDir,
    });
    execFileSync('git', ['checkout', 'main'], { cwd: repoDir });
    execFileSync('sh', ['-c', 'printf "main\\n" > README.md'], { cwd: repoDir });
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-am', 'main'], {
      cwd: repoDir,
    });

    const pr = openLocalPr(ctx.db, ctx.events, {
      factoryId: PAYMENTS,
      workItemId: item.id,
      runId: null,
      repositoryId: repoId(),
      title: 'Conflict',
      branch,
      baseBranch: 'main',
      authorType: 'AGENT',
    });
    updatePrStatus(ctx.db, ctx.events, pr.id, 'OPEN');
    const cookie = await loginAsRealHuman(ctx);
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/work-items/${item.uid}/merge`,
      headers: { cookie },
    });
    expect(response.statusCode).toBe(409);
    const row = ctx.db.select().from(pullRequests).where(eq(pullRequests.id, pr.id)).get()!;
    expect(row.status).toBe('OPEN');
    expect(workItemRow(item.id).stage).toBe('REVIEW');
  });

  it('reports a broken repository as a server error, not a conflict', async () => {
    const item = makeItem('Broken repo');
    transitionWorkItem(ctx.db, ctx.events, {
      workItemId: item.id,
      actorUserId: null,
      toStage: 'SPEC',
      reason: 'triage',
    });
    transitionWorkItem(ctx.db, ctx.events, {
      workItemId: item.id,
      actorUserId: null,
      toStage: 'IMPLEMENT',
      reason: 'spec approved',
    });
    transitionWorkItem(ctx.db, ctx.events, {
      workItemId: item.id,
      actorUserId: null,
      toStage: 'REVIEW',
      reason: 'implemented',
    });
    const repoDir = repoDirOf();
    const pr = openLocalPr(ctx.db, ctx.events, {
      factoryId: PAYMENTS,
      workItemId: item.id,
      runId: null,
      repositoryId: repoId(),
      title: 'Broken',
      branch: 'factory/missing',
      baseBranch: 'main',
      authorType: 'AGENT',
    });
    updatePrStatus(ctx.db, ctx.events, pr.id, 'OPEN');
    // A branch that does not exist makes git fail before any merge starts:
    // that is an environment problem, and calling it a conflict would tell the
    // reviewer to resolve a conflict that does not exist.
    rmSync(repoDir, { recursive: true, force: true });
    const cookie = await loginAsRealHuman(ctx);
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/work-items/${item.uid}/merge`,
      headers: { cookie },
    });
    expect(response.statusCode).toBe(500);
    expect((response.json() as { error: { code: string } }).error.code).toBe('internal_error');
    const row = ctx.db.select().from(pullRequests).where(eq(pullRequests.id, pr.id)).get()!;
    expect(row.status).toBe('OPEN');
  });

  it('refuses to merge a branch before touching git when the item cannot complete', async () => {
    // A blocking review returns the item to IMPLEMENT while its PR stays open,
    // and IMPLEMENT → COMPLETE is not a legal edge. Checking the stage after the
    // merge would leave the branch merged, the PR MERGED, and the caller with a
    // 409 — an unrecoverable mixed state.
    const item = makeItem('Blocked review');
    for (const stage of ['SPEC', 'IMPLEMENT', 'REVIEW', 'IMPLEMENT'] as const) {
      transitionWorkItem(ctx.db, ctx.events, {
        workItemId: item.id,
        actorUserId: null,
        toStage: stage,
        reason: stage,
      });
    }
    const repoDir = repoDirOf();
    const branch = 'factory/blocked-review';
    execFileSync('git', ['checkout', '-b', branch], { cwd: repoDir });
    writeFileSync(join(repoDir, 'blocked.txt'), 'blocked\n');
    execFileSync('git', ['add', '.'], { cwd: repoDir });
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'blocked'], {
      cwd: repoDir,
    });
    execFileSync('git', ['checkout', 'main'], { cwd: repoDir });

    const pr = openLocalPr(ctx.db, ctx.events, {
      factoryId: PAYMENTS,
      workItemId: item.id,
      runId: null,
      repositoryId: repoId(),
      title: 'Blocked review',
      branch,
      baseBranch: 'main',
      authorType: 'AGENT',
    });
    updatePrStatus(ctx.db, ctx.events, pr.id, 'OPEN');

    const cookie = await loginAsRealHuman(ctx);
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/work-items/${item.uid}/merge`,
      headers: { cookie },
    });
    expect(response.statusCode).toBe(409);
    // The branch never reached main, and the PR is still open for review.
    expect(existsSync(join(repoDir, 'blocked.txt'))).toBe(false);
    expect(ctx.db.select().from(pullRequests).where(eq(pullRequests.id, pr.id)).get()?.status).toBe(
      'OPEN',
    );
    expect(workItemRow(item.id).stage).toBe('IMPLEMENT');
  });

  it('forbids a viewer from merging', async () => {
    const item = makeItem('Viewer merge');
    const cookie = await loginAsRealHuman(ctx, { role: 'VIEWER' });
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/work-items/${item.uid}/merge`,
      headers: { cookie },
    });
    expect(response.statusCode).toBe(403);
  });
});
