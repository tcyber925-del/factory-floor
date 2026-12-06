import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_FAILED_RUN_THRESHOLD,
  createProposal,
  failurePattern,
  generateProposals,
  groupFailures,
  parseSelfImprovementSettings,
  proposalChange,
  proposalSummary,
} from '../../src/core/self-improvement';
import { createScorer } from '../../src/core/scorers';
import { createWorktree } from '../../src/core/git';
import { updatePrStatus } from '../../src/core/pull-requests';
import { materializeRepo } from '../../src/core/repo-materialize';
import { proposalWorkspacePathFor } from '../../src/core/workspaces';
import { EventBus } from '../../src/server/events';
import { createDb } from '../../src/db/client';
import { migrate } from '../../src/db/migrate';
import {
  auditLog,
  pullRequests,
  repositories,
  selfImprovementProposals,
  workItems,
} from '../../src/db/schema';
import { AppError } from '../../src/shared/errors';

const START = '2026-01-01T00:00:00.000Z';
const THRESHOLD = 3;
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

afterEach(() => {
  vi.unstubAllGlobals();
});

interface FixtureOptions {
  threshold?: number;
  settings?: string;
  repoPath?: string;
}

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

function fixture(options: FixtureOptions = {}) {
  const { sqlite, db } = createDb(':memory:');
  migrate(sqlite);
  const dataDir = mkdtempSync(join(tmpdir(), 'wf-self-improvement-'));
  const repoPath = options.repoPath ?? join(dataDir, 'repos', 'payments-api');
  materializeRepo({
    templateDir: join(dataDir, 'missing-template'),
    repoPath,
    defaultBranch: 'main',
  });

  const settings =
    options.settings ??
    JSON.stringify({
      selfImprovement: { failedRunThreshold: options.threshold ?? THRESHOLD },
    });

  sqlite.exec(`
    insert into teams (id,name,slug,created_at) values ('team_demo','Acme','acme','${START}');
    insert into users (id,name,email,password_hash,avatar_color,created_at)
      values ('usr_1','Ada','ada@acme.dev','x','#000','${START}');
    insert into factories (id,uid,team_id,name,alias,settings,created_at,updated_at) values
      ('fac_1','${randomUUID()}','team_demo','Payments','payments','${settings.replace(/'/g, "''")}','${START}','${START}');
    insert into agents (id,uid,factory_id,name,display_name,agent_type,created_at,updated_at) values
      ('agt_impl','${randomUUID()}','fac_1','implementer','Implementer','IMPLEMENT','${START}','${START}'),
      ('agt_rev','${randomUUID()}','fac_1','reviewer','Reviewer','REVIEW','${START}','${START}');
    insert into work_items (id,uid,factory_id,title,prompt,created_at,updated_at) values
      ('wi_1','${randomUUID()}','fac_1','Work','Do the work','${START}','${START}');
  `);
  sqlite
    .prepare(
      `insert into repositories (id,factory_id,owner,name,code_forge,default_branch,local_path,is_primary,created_at)
       values (?,?,?,?,?,?,?,?,?)`,
    )
    .run('repo_1', 'fac_1', 'acme', 'payments-api', 'GITHUB', 'main', repoPath, 1, START);

  function addRun(input: { id: string; agentId?: string; metadata?: string }): string {
    sqlite
      .prepare(
        `insert into runs (id,uid,factory_id,work_item_id,agent_id,title,prompt,stage,status,
           source,harness,model,cost_cents,queued_at,created_at,updated_at,metadata)
         values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        input.id,
        randomUUID(),
        'fac_1',
        'wi_1',
        input.agentId ?? 'agt_impl',
        input.id,
        input.id,
        'IMPLEMENT',
        'SUCCEEDED',
        'MANUAL',
        'demo',
        'gpt-5',
        10,
        START,
        START,
        START,
        input.metadata ?? '{}',
      );
    return input.id;
  }

  function addResult(input: {
    scorerId: string;
    runId: string;
    reasoning: string;
    passing?: boolean;
    createdAt?: string;
  }): string {
    const id = `scr_${randomUUID()}`;
    sqlite
      .prepare(
        `insert into scorer_results (id,scorer_id,run_id,classification,score,passing,reasoning,created_at)
         values (?,?,?,?,?,?,?,?)`,
      )
      .run(
        id,
        input.scorerId,
        input.runId,
        input.passing ? 'good' : 'poor',
        input.passing ? 1 : 0,
        input.passing ? 1 : 0,
        input.reasoning,
        input.createdAt ?? START,
      );
    return id;
  }

  return { sqlite, db, dataDir, repoPath, addRun, addResult };
}

const LABELS = [
  { value: 'poor', description: '', score: 0 },
  { value: 'good', description: '', score: 1 },
];

function makeScorer(
  db: ReturnType<typeof fixture>['db'],
  overrides: Partial<Parameters<typeof createScorer>[1]> = {},
) {
  return createScorer(db, {
    factoryId: 'fac_1',
    name: `Quality ${randomUUID()}`,
    labels: LABELS,
    passingScore: 0.5,
    samplingRate: 100,
    agentNames: ['implementer'],
    selfImprovement: true,
    ...overrides,
  });
}

const FAILING = 'Completed run: no test output; no diff artifact.';

describe('self-improvement failure pattern', () => {
  it('extracts failing findings and normalises numbers', () => {
    expect(failurePattern(FAILING)).toBe('no diff artifact; no test output');
    expect(failurePattern('Completed run: diff spans 12 files; test output present and passing.')).toBe(
      'diff spans N files',
    );
    expect(failurePattern('Run ended FAILED: no review artifact.')).toBe('no review artifact');
    expect(failurePattern('')).toBe('unspecified failure');
  });

  it('groups the same findings in a different order and wording into one pattern', () => {
    const a = failurePattern('Completed run: no test output; no diff artifact.');
    const b = failurePattern('Completed run: no diff artifact; no test output.');
    expect(a).toBe(b);
  });

  it('proposes a concrete change that names the agent and the pattern', () => {
    const pattern = failurePattern(FAILING);
    const change = proposalChange(pattern, 'implementer');
    expect(change).toMatch(/implementer/i);
    expect(change).toMatch(/test/i);
    const summary = proposalSummary({
      scorerName: 'Quality',
      pattern,
      count: 4,
      agentName: 'implementer',
      threshold: 3,
    });
    expect(summary).toContain('Quality');
    expect(summary).toContain(pattern);
  });
});

describe('self-improvement settings', () => {
  it('falls back to the documented threshold when the key is absent or invalid', () => {
    expect(parseSelfImprovementSettings('{}').failedRunThreshold).toBe(DEFAULT_FAILED_RUN_THRESHOLD);
    expect(
      parseSelfImprovementSettings(JSON.stringify({ selfImprovement: { failedRunThreshold: 0 } }))
        .failedRunThreshold,
    ).toBe(DEFAULT_FAILED_RUN_THRESHOLD);
    expect(
      parseSelfImprovementSettings(JSON.stringify({ selfImprovement: { failedRunThreshold: 2.5 } }))
        .failedRunThreshold,
    ).toBe(DEFAULT_FAILED_RUN_THRESHOLD);
  });

  it('falls back to defaults when the settings JSON literal is null', () => {
    expect(parseSelfImprovementSettings('null')).toEqual({
      failedRunThreshold: DEFAULT_FAILED_RUN_THRESHOLD,
      reviewerType: null,
      reviewerEmails: [],
    });
  });

  it('reads a valid threshold and the reviewer fields', () => {
    const settings = parseSelfImprovementSettings(
      JSON.stringify({
        selfImprovement: {
          failedRunThreshold: 2,
          reviewerType: 'team',
          reviewerEmails: ['ada@acme.dev'],
        },
      }),
    );
    expect(settings).toEqual({
      failedRunThreshold: 2,
      reviewerType: 'team',
      reviewerEmails: ['ada@acme.dev'],
    });
  });
});

describe('failure grouping', () => {
  it('groups by scorer, agent, and pattern and excludes benchmark trials', () => {
    const { db, addRun, addResult } = fixture();
    const scorer = makeScorer(db);
    const other = makeScorer(db);

    const run1 = addRun({ id: 'run_1' });
    const run2 = addRun({ id: 'run_2' });
    const run3 = addRun({ id: 'run_3' });
    const otherAgentRun = addRun({ id: 'run_4', agentId: 'agt_rev' });
    const benchmarkRun = addRun({
      id: 'run_5',
      metadata: JSON.stringify({ benchmarkRunId: 'bmr_1', trialId: 'bmtl_1' }),
    });

    addResult({ scorerId: scorer.id, runId: run1, reasoning: FAILING });
    addResult({ scorerId: scorer.id, runId: run2, reasoning: FAILING });
    addResult({ scorerId: scorer.id, runId: run3, reasoning: FAILING });
    addResult({ scorerId: scorer.id, runId: otherAgentRun, reasoning: FAILING });
    addResult({ scorerId: scorer.id, runId: benchmarkRun, reasoning: FAILING });
    addResult({ scorerId: other.id, runId: run1, reasoning: FAILING });

    const groups = groupFailures(db, 'fac_1');
    expect(groups).toHaveLength(3);
    const implementerGroup = groups.find(
      (group) => group.scorerId === scorer.id && group.agentName === 'implementer',
    );
    expect(implementerGroup?.count).toBe(3);
    expect(implementerGroup?.eligible).toBe(true);
    expect(implementerGroup?.runUids).toHaveLength(3);
    expect(groups.some((group) => group.runUids.includes('run_5'))).toBe(false);
    expect(groups.find((group) => group.agentName === 'reviewer')?.count).toBe(1);
  });

  it('does not create a group or proposal from benchmark trial failures', async () => {
    const { db, dataDir, addRun, addResult } = fixture();
    const scorer = makeScorer(db, { name: 'Benchmark only' });
    for (const id of ['run_bm_1', 'run_bm_2', 'run_bm_3']) {
      addResult({
        scorerId: scorer.id,
        runId: addRun({
          id,
          metadata: JSON.stringify({ benchmarkRunId: 'bmr_1', trialId: `bmtl_${id}` }),
        }),
        reasoning: FAILING,
      });
    }

    expect(groupFailures(db, 'fac_1')).toEqual([]);
    const generated = await generateProposals(db, new EventBus(), 'fac_1', {
      dataDir,
      actorUserId: 'usr_1',
    });
    expect(generated).toEqual({ created: [], skipped: [] });
    expect(db.select().from(selfImprovementProposals).all()).toHaveLength(0);
    expect(db.select().from(pullRequests).all()).toHaveLength(0);
    expect(db.select().from(workItems).all()).toHaveLength(1);
  });

  it('does not group a scorer with self-improvement disabled or disabled entirely', () => {
    const { db, addRun, addResult } = fixture();
    const off = makeScorer(db, { selfImprovement: false });
    const disabled = makeScorer(db, { enabled: false });
    const run = addRun({ id: 'run_off' });
    addResult({ scorerId: off.id, runId: run, reasoning: FAILING });
    addResult({ scorerId: disabled.id, runId: run, reasoning: FAILING });
    expect(groupFailures(db, 'fac_1')).toEqual([]);
  });

  it('honours the factory threshold and marks groups below it ineligible', () => {
    const { db, addRun, addResult } = fixture({ threshold: 2 });
    const scorer = makeScorer(db);
    const run1 = addRun({ id: 'run_a' });
    const run2 = addRun({ id: 'run_b' });
    addResult({ scorerId: scorer.id, runId: run1, reasoning: FAILING });
    const one = groupFailures(db, 'fac_1');
    expect(one[0]?.count).toBe(1);
    expect(one[0]?.eligible).toBe(false);
    expect(one[0]?.threshold).toBe(2);
    addResult({ scorerId: scorer.id, runId: run2, reasoning: FAILING });
    const two = groupFailures(db, 'fac_1');
    expect(two[0]?.count).toBe(2);
    expect(two[0]?.eligible).toBe(true);
  });
});

describe('proposal creation', () => {
  it('creates a real work item, branch, commit, and draft PR without touching main', async () => {
    const { db, dataDir, repoPath, addRun, addResult } = fixture();
    const scorer = makeScorer(db, { name: 'Tests must run' });
    for (const id of ['run_1', 'run_2', 'run_3']) {
      addResult({ scorerId: scorer.id, runId: addRun({ id }), reasoning: FAILING });
    }
    const before = git(repoPath, ['rev-parse', 'main']);
    const group = groupFailures(db, 'fac_1')[0]!;
    const events = new EventBus();

    const proposal = await createProposal(db, events, group, {
      dataDir,
      actorUserId: 'usr_1',
    });

    expect(proposal.status).toBe('OPEN');
    expect(proposal.uid).toMatch(UUID_V4);
    expect(proposal.pullRequestId).not.toBeNull();
    expect(proposal.analysisModel).toBe('demo-analyzer');
    expect(proposal.groupKey).toBe(group.groupKey);
    expect(proposal.summary).toContain('Tests must run');
    expect(proposal.summary).toContain(group.pattern);
    expect(proposal.summary).toContain('Suggestion for human review (not applied)');

    const pr = db.select().from(pullRequests).where(eq(pullRequests.id, proposal.pullRequestId!)).get()!;
    expect(pr.status).toBe('DRAFT');
    expect(pr.baseBranch).toBe('main');
    expect(pr.branch).toMatch(/^self-improvement\//);
    expect(pr.filesChanged).toBeGreaterThan(0);
    expect(pr.additions).toBeGreaterThan(0);

    const item = db.select().from(workItems).where(eq(workItems.id, pr.workItemId)).get()!;
    expect(item.stage).toBe('TRIAGE');
    expect(item.sourceType).toBe('API');
    expect(item.title).toContain('Tests must run');

    expect(git(repoPath, ['rev-parse', 'main'])).toBe(before);
    expect(git(repoPath, ['rev-parse', '--verify', `refs/heads/${pr.branch}`]).trim()).toHaveLength(40);
    const suffix = pr.branch.slice('self-improvement/'.length);
    const suggestionPath = `self-improvement/proposals/${suffix}.md`;
    const file = git(repoPath, ['show', `${pr.branch}:${suggestionPath}`]);
    expect(file).toContain('# Self-improvement suggestion: Tests must run');
    expect(file).toContain('Status: suggestion only');
    expect(file).toContain('not applied automatically');
    expect(file).toContain('implementer');
    expect(file).toContain(group.pattern);
    expect(file).toContain('Consider adding an explicit step to the implementer prompt');
    const paths = git(repoPath, ['ls-tree', '-r', '--name-only', pr.branch]);
    expect(paths).not.toContain('factory/prompts/');
    expect(paths).not.toContain('agents/implementer/agent.md');

    expect(existsSync(join(dataDir, 'workspaces', proposal.id))).toBe(false);

    const audit = db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'self_improvement.proposal_created'))
      .all();
    expect(audit).toHaveLength(1);
    expect(audit[0]?.actorUserId).toBe('usr_1');
    expect(audit[0]?.subjectId).toBe(proposal.id);
  });

  it('pushes and opens the forge PR after the proposal transaction commits', async () => {
    const { db, sqlite, dataDir, repoPath, addRun, addResult } = fixture();
    const remote = join(mkdtempSync(join(tmpdir(), 'wf-forge-remote-')), 'remote.git');
    execFileSync('git', ['init', '--bare', remote], { cwd: dataDir, encoding: 'utf8' });
    const cloneUrl = 'https://github.com/acme/payments-api.git';
    git(repoPath, ['config', `url.file://${remote}.insteadOf`, cloneUrl]);
    db.update(repositories).set({ cloneUrl }).where(eq(repositories.id, 'repo_1')).run();
    const scorer = makeScorer(db, { name: 'Live forge' });
    for (const id of ['run_1', 'run_2', 'run_3']) {
      addResult({ scorerId: scorer.id, runId: addRun({ id }), reasoning: FAILING });
    }
    const group = groupFailures(db, 'fac_1')[0]!;
    const events = new EventBus();
    let transactionOpenAtFetch: boolean | null = null;
    const fetchStub = vi.fn(async () => {
      transactionOpenAtFetch = sqlite.inTransaction;
      // The local rows must be committed before the provider is called.
      expect(db.select().from(selfImprovementProposals).all()).toHaveLength(1);
      return new Response(
        JSON.stringify({
          number: 12,
          html_url: 'https://github.com/acme/payments-api/pull/12',
        }),
        { status: 201, headers: { 'content-type': 'application/json' } },
      );
    });
    vi.stubGlobal('fetch', fetchStub);

    const proposal = await createProposal(db, events, group, {
      dataDir,
      actorUserId: 'usr_1',
      liveMode: true,
      githubToken: 'ghp-test',
    });

    expect(transactionOpenAtFetch).toBe(false);
    expect(fetchStub).toHaveBeenCalledTimes(1);
    expect(proposal.pullRequest?.number).toBe(12);
    expect(proposal.pullRequest?.url).toBe('https://github.com/acme/payments-api/pull/12');
    const pr = db
      .select()
      .from(pullRequests)
      .where(eq(pullRequests.id, proposal.pullRequestId!))
      .get()!;
    expect(pr.status).toBe('DRAFT');
    expect(pr.number).toBe(12);
    expect(git(remote, ['rev-parse', '--verify', `refs/heads/${pr.branch}`]).trim()).toHaveLength(
      40,
    );
    const actions = db.select().from(auditLog).all().map((row) => row.action);
    expect(actions).toContain('pull_request.forge_opened');
  });

  it('creates exactly one proposal per group and skips it on a re-run', async () => {
    const { db, dataDir, addRun, addResult } = fixture();
    const scorer = makeScorer(db);
    for (const id of ['run_1', 'run_2', 'run_3']) {
      addResult({ scorerId: scorer.id, runId: addRun({ id }), reasoning: FAILING });
    }
    const events = new EventBus();
    const first = await generateProposals(db, events, 'fac_1', { dataDir, actorUserId: 'usr_1' });
    expect(first.created).toHaveLength(1);
    const second = await generateProposals(db, events, 'fac_1', { dataDir, actorUserId: 'usr_1' });
    expect(second.created).toHaveLength(0);
    expect(second.skipped).toContain(first.created[0]!.groupKey);
    expect(db.select().from(selfImprovementProposals).all()).toHaveLength(1);
  });

  it('reuses an already-committed suggestion when a failed attempt is retried', async () => {
    const { db, dataDir, repoPath, addRun, addResult } = fixture();
    const scorer = makeScorer(db, { name: 'Retry safe' });
    for (const id of ['run_1', 'run_2', 'run_3']) {
      addResult({ scorerId: scorer.id, runId: addRun({ id }), reasoning: FAILING });
    }
    const group = groupFailures(db, 'fac_1')[0]!;
    const events = new EventBus();
    const first = await createProposal(db, events, group, { dataDir, actorUserId: 'usr_1' });
    const firstPr = db
      .select()
      .from(pullRequests)
      .where(eq(pullRequests.id, first.pullRequestId!))
      .get()!;
    const firstBranch = firstPr.branch;
    const firstWorkItemId = firstPr.workItemId;

    // Simulate a crash after the branch commit but before the proposal row was
    // written: the branch is still checked out at the deterministic worktree
    // path, while the DB rows are gone.
    const staleWorkspace = proposalWorkspacePathFor(dataDir, firstBranch);
    createWorktree(repoPath, staleWorkspace, firstBranch, 'main');
    db.delete(pullRequests).where(eq(pullRequests.id, firstPr.id)).run();
    db.delete(workItems).where(eq(workItems.id, firstWorkItemId)).run();
    db.delete(selfImprovementProposals).where(eq(selfImprovementProposals.id, first.id)).run();

    const second = await createProposal(db, events, group, { dataDir, actorUserId: 'usr_1' });
    expect(second.uid).not.toBe(first.uid);
    expect(second.groupKey).toBe(first.groupKey);
    const secondPr = db
      .select()
      .from(pullRequests)
      .where(eq(pullRequests.id, second.pullRequestId!))
      .get()!;
    expect(secondPr.branch).toBe(firstBranch);
    const suffix = firstBranch.slice('self-improvement/'.length);
    expect(
      git(repoPath, ['show', `${firstBranch}:self-improvement/proposals/${suffix}.md`]),
    ).toContain('Retry safe');
    expect(db.select().from(selfImprovementProposals).all()).toHaveLength(1);
    expect(existsSync(staleWorkspace)).toBe(false);
  });

  it('recovers when the main repo is left on the proposal branch', async () => {
    const { db, dataDir, repoPath, addRun, addResult } = fixture();
    const scorer = makeScorer(db, { name: 'Main branch left' });
    for (const id of ['run_1', 'run_2', 'run_3']) {
      addResult({ scorerId: scorer.id, runId: addRun({ id }), reasoning: FAILING });
    }
    const group = groupFailures(db, 'fac_1')[0]!;
    const events = new EventBus();
    const first = await createProposal(db, events, group, { dataDir, actorUserId: 'usr_1' });
    const firstPr = db
      .select()
      .from(pullRequests)
      .where(eq(pullRequests.id, first.pullRequestId!))
      .get()!;
    git(repoPath, ['checkout', firstPr.branch]);
    expect(git(repoPath, ['rev-parse', '--abbrev-ref', 'HEAD']).trim()).toBe(firstPr.branch);

    db.delete(pullRequests).where(eq(pullRequests.id, firstPr.id)).run();
    db.delete(workItems).where(eq(workItems.id, firstPr.workItemId)).run();
    db.delete(selfImprovementProposals).where(eq(selfImprovementProposals.id, first.id)).run();

    const second = await createProposal(db, events, group, { dataDir, actorUserId: 'usr_1' });
    expect(second.uid).not.toBe(first.uid);
    expect(git(repoPath, ['rev-parse', '--abbrev-ref', 'HEAD']).trim()).toBe('main');
  });

  it('prunes a stale worktree registration whose directory disappeared', async () => {
    const { db, dataDir, repoPath, addRun, addResult } = fixture();
    const scorer = makeScorer(db, { name: 'Prune stale' });
    for (const id of ['run_1', 'run_2', 'run_3']) {
      addResult({ scorerId: scorer.id, runId: addRun({ id }), reasoning: FAILING });
    }
    const group = groupFailures(db, 'fac_1')[0]!;
    const events = new EventBus();
    const first = await createProposal(db, events, group, { dataDir, actorUserId: 'usr_1' });
    const firstPr = db
      .select()
      .from(pullRequests)
      .where(eq(pullRequests.id, first.pullRequestId!))
      .get()!;
    const staleWorkspace = proposalWorkspacePathFor(dataDir, firstPr.branch);
    createWorktree(repoPath, staleWorkspace, firstPr.branch, 'main');
    rmSync(staleWorkspace, { recursive: true, force: true });
    expect(git(repoPath, ['worktree', 'list', '--porcelain'])).toContain(staleWorkspace);

    db.delete(pullRequests).where(eq(pullRequests.id, firstPr.id)).run();
    db.delete(workItems).where(eq(workItems.id, firstPr.workItemId)).run();
    db.delete(selfImprovementProposals).where(eq(selfImprovementProposals.id, first.id)).run();

    const second = await createProposal(db, events, group, { dataDir, actorUserId: 'usr_1' });
    expect(second.uid).not.toBe(first.uid);
    expect(db.select().from(selfImprovementProposals).all()).toHaveLength(1);
  });

  it('replaces an unregistered leftover workspace directory', async () => {
    const { db, dataDir, addRun, addResult } = fixture();
    const scorer = makeScorer(db, { name: 'Leftover dir' });
    for (const id of ['run_1', 'run_2', 'run_3']) {
      addResult({ scorerId: scorer.id, runId: addRun({ id }), reasoning: FAILING });
    }
    const group = groupFailures(db, 'fac_1')[0]!;
    const events = new EventBus();
    const first = await createProposal(db, events, group, { dataDir, actorUserId: 'usr_1' });
    const firstPr = db
      .select()
      .from(pullRequests)
      .where(eq(pullRequests.id, first.pullRequestId!))
      .get()!;
    const staleWorkspace = proposalWorkspacePathFor(dataDir, firstPr.branch);
    mkdirSync(staleWorkspace, { recursive: true });
    writeFileSync(join(staleWorkspace, 'leftover.txt'), 'crashed before worktree add');

    db.delete(pullRequests).where(eq(pullRequests.id, firstPr.id)).run();
    db.delete(workItems).where(eq(workItems.id, firstPr.workItemId)).run();
    db.delete(selfImprovementProposals).where(eq(selfImprovementProposals.id, first.id)).run();

    const second = await createProposal(db, events, group, { dataDir, actorUserId: 'usr_1' });
    expect(second.uid).not.toBe(first.uid);
    expect(db.select().from(selfImprovementProposals).all()).toHaveLength(1);
  });

  it('lets a closed proposal stop blocking its failure group', async () => {
    const { db, dataDir, addRun, addResult } = fixture();
    const scorer = makeScorer(db, { name: 'Closed no block' });
    for (const id of ['run_1', 'run_2', 'run_3']) {
      addResult({ scorerId: scorer.id, runId: addRun({ id }), reasoning: FAILING });
    }
    const group = groupFailures(db, 'fac_1')[0]!;
    const events = new EventBus();
    const first = await createProposal(db, events, group, { dataDir, actorUserId: 'usr_1' });
    updatePrStatus(db, events, first.pullRequestId!, 'CLOSED', 'usr_1');
    expect(
      db.select().from(selfImprovementProposals).where(eq(selfImprovementProposals.id, first.id)).get()
        ?.status,
    ).toBe('CLOSED');
    expect(groupFailures(db, 'fac_1')).toHaveLength(0);

    const later = new Date(Date.now() + 60_000).toISOString();
    for (const id of ['run_4', 'run_5', 'run_6']) {
      addResult({
        scorerId: scorer.id,
        runId: addRun({ id }),
        reasoning: FAILING,
        createdAt: later,
      });
    }
    const reopened = groupFailures(db, 'fac_1')[0]!;
    expect(reopened.count).toBe(3);
    expect(reopened.proposedUid).toBeNull();
    expect(reopened.eligible).toBe(true);

    const second = await createProposal(db, events, reopened, { dataDir, actorUserId: 'usr_1' });
    expect(second.uid).not.toBe(first.uid);
    expect(db.select().from(selfImprovementProposals).all()).toHaveLength(2);
    expect(
      db.select().from(selfImprovementProposals).where(eq(selfImprovementProposals.id, first.id)).get()
        ?.status,
    ).toBe('CLOSED');
  });

  it('logs and skips a conflicting group without aborting the others', async () => {
    const { db, sqlite, dataDir, addRun, addResult } = fixture();
    const firstScorer = makeScorer(db, { name: 'Conflict A' });
    const secondScorer = makeScorer(db, { name: 'Conflict B' });
    for (const id of ['run_1', 'run_2', 'run_3']) {
      addResult({ scorerId: firstScorer.id, runId: addRun({ id }), reasoning: FAILING });
    }
    for (const id of ['run_4', 'run_5', 'run_6']) {
      addResult({ scorerId: secondScorer.id, runId: addRun({ id }), reasoning: FAILING });
    }
    const conflicting = groupFailures(db, 'fac_1')[0]!;
    sqlite.exec(`
      create trigger duplicate_logged_proposal before insert on self_improvement_proposals
      when NEW.group_key = '${conflicting.groupKey.replace(/'/g, "''")}'
      begin
        insert into self_improvement_proposals
          (id, uid, factory_id, status, summary, analysis_model, run_id, pull_request_id, created_at, group_key)
        values
          ('sip_logged', 'logged-uid', NEW.factory_id, NEW.status, NEW.summary,
           NEW.analysis_model, NEW.run_id, NEW.pull_request_id, NEW.created_at, NEW.group_key);
      end;
    `);
    const warnings: Array<{ obj: unknown; msg: string }> = [];
    const result = await generateProposals(db, new EventBus(), 'fac_1', {
      dataDir,
      logger: { warn: (obj, msg) => warnings.push({ obj, msg }) },
    });
    expect(result.created).toHaveLength(1);
    expect(result.skipped).toContain(conflicting.groupKey);
    expect(warnings).toHaveLength(1);
    expect((warnings[0]?.obj as { code?: string }).code).toBe('conflict');
  });

  it('rolls back the work item and PR when the proposal insert conflicts', async () => {
    const { db, sqlite, dataDir, addRun, addResult } = fixture();
    const scorer = makeScorer(db);
    for (const id of ['run_1', 'run_2', 'run_3']) {
      addResult({ scorerId: scorer.id, runId: addRun({ id }), reasoning: FAILING });
    }
    const group = groupFailures(db, 'fac_1')[0]!;
    const events = new EventBus();

    // The trigger inserts the same (factory_id, group_key) first, so the real
    // proposal insert hits the unique index and the whole transaction rolls back.
    sqlite.exec(`
      create trigger duplicate_proposal before insert on self_improvement_proposals
      begin
        insert into self_improvement_proposals
          (id, uid, factory_id, status, summary, analysis_model, run_id, pull_request_id, created_at, group_key)
        values
          ('sip_trigger', 'trigger-uid', NEW.factory_id, NEW.status, NEW.summary,
           NEW.analysis_model, NEW.run_id, NEW.pull_request_id, NEW.created_at, NEW.group_key);
      end;
    `);

    let error: unknown;
    try {
      await createProposal(db, events, group, { dataDir, actorUserId: 'usr_1' });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe('conflict');
    expect(db.select().from(selfImprovementProposals).all()).toHaveLength(0);
    expect(db.select().from(workItems).all()).toHaveLength(1);
    expect(db.select().from(pullRequests).all()).toHaveLength(0);
  });

  it('rejects relative and application-checkout repository paths', async () => {
    const { db, dataDir, addRun, addResult } = fixture();
    const scorer = makeScorer(db);
    for (const id of ['run_1', 'run_2', 'run_3']) {
      addResult({ scorerId: scorer.id, runId: addRun({ id }), reasoning: FAILING });
    }
    const group = groupFailures(db, 'fac_1')[0]!;
    const events = new EventBus();

    for (const localPath of ['', '.', process.cwd()]) {
      db.update(repositories).set({ localPath }).where(eq(repositories.id, 'repo_1')).run();
      let error: unknown;
      try {
        await createProposal(db, events, group, { dataDir, actorUserId: 'usr_1' });
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).code).toBe('resource_unavailable');
      expect((error as AppError).details).toMatchObject({ reason: 'repository_unavailable' });
    }
    expect(db.select().from(selfImprovementProposals).all()).toHaveLength(0);
    expect(db.select().from(pullRequests).all()).toHaveLength(0);
  });

  it('refuses a group below the threshold and records nothing', async () => {
    const { db, dataDir, addRun, addResult } = fixture();
    const scorer = makeScorer(db);
    addResult({ scorerId: scorer.id, runId: addRun({ id: 'run_1' }), reasoning: FAILING });
    const group = groupFailures(db, 'fac_1')[0]!;
    const events = new EventBus();
    await expect(
      createProposal(db, events, group, { dataDir, actorUserId: 'usr_1' }),
    ).rejects.toThrow(/threshold/);
    expect(db.select().from(selfImprovementProposals).all()).toHaveLength(0);
    expect(db.select().from(workItems).all()).toHaveLength(1);
    expect(db.select().from(pullRequests).all()).toHaveLength(0);
  });

  it('refuses a second proposal for the same group with a conflict', async () => {
    const { db, dataDir, addRun, addResult } = fixture();
    const scorer = makeScorer(db);
    for (const id of ['run_1', 'run_2', 'run_3']) {
      addResult({ scorerId: scorer.id, runId: addRun({ id }), reasoning: FAILING });
    }
    const group = groupFailures(db, 'fac_1')[0]!;
    const events = new EventBus();
    await createProposal(db, events, group, { dataDir, actorUserId: 'usr_1' });
    let error: unknown;
    try {
      await createProposal(db, events, group, { dataDir, actorUserId: 'usr_1' });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe('conflict');
    expect(db.select().from(selfImprovementProposals).all()).toHaveLength(1);
  });

  it('reports repository_unavailable instead of claiming a PR when the repo is missing', async () => {
    const missing = join(mkdtempSync(join(tmpdir(), 'wf-missing-')), 'gone');
    const { db, dataDir, repoPath, addRun, addResult } = fixture({ repoPath: missing });
    rmSync(repoPath, { recursive: true, force: true });
    const scorer = makeScorer(db);
    for (const id of ['run_1', 'run_2', 'run_3']) {
      addResult({ scorerId: scorer.id, runId: addRun({ id }), reasoning: FAILING });
    }
    const group = groupFailures(db, 'fac_1')[0]!;
    const events = new EventBus();
    let error: unknown;
    try {
      await createProposal(db, events, group, { dataDir, actorUserId: 'usr_1' });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe('resource_unavailable');
    expect((error as AppError).details).toMatchObject({ reason: 'repository_unavailable' });
    expect(db.select().from(selfImprovementProposals).all()).toHaveLength(0);
    expect(db.select().from(pullRequests).all()).toHaveLength(0);
  });

  it('targets the primary repository when a factory has more than one', async () => {
    const { db, dataDir, addRun, addResult } = fixture();
    const secondaryPath = join(dataDir, 'repos', 'primary-api');
    materializeRepo({
      templateDir: join(dataDir, 'missing-template'),
      repoPath: secondaryPath,
      defaultBranch: 'main',
    });
    db.update(repositories).set({ isPrimary: false }).where(eq(repositories.id, 'repo_1')).run();
    db.insert(repositories)
      .values({
        id: 'repo_9',
        factoryId: 'fac_1',
        owner: 'acme',
        name: 'primary-api',
        codeForge: 'GITHUB',
        defaultBranch: 'main',
        localPath: secondaryPath,
        cloneUrl: null,
        isPrimary: true,
        createdAt: START,
      })
      .run();
    const scorer = makeScorer(db);
    for (const id of ['run_1', 'run_2', 'run_3']) {
      addResult({ scorerId: scorer.id, runId: addRun({ id }), reasoning: FAILING });
    }
    const group = groupFailures(db, 'fac_1')[0]!;
    const events = new EventBus();
    const proposal = await createProposal(db, events, group, { dataDir, actorUserId: 'usr_1' });
    const pr = db
      .select()
      .from(pullRequests)
      .where(eq(pullRequests.id, proposal.pullRequestId!))
      .get()!;
    expect(pr.repositoryId).toBe('repo_9');
    expect(
      git(secondaryPath, ['rev-parse', '--verify', `refs/heads/${pr.branch}`]).trim(),
    ).toHaveLength(40);
  });

  it('reports repository_required when the factory has no repository', async () => {
    const { db, dataDir, addRun, addResult } = fixture();
    db.delete(repositories).where(eq(repositories.id, 'repo_1')).run();
    const scorer = makeScorer(db);
    for (const id of ['run_1', 'run_2', 'run_3']) {
      addResult({ scorerId: scorer.id, runId: addRun({ id }), reasoning: FAILING });
    }
    const group = groupFailures(db, 'fac_1')[0]!;
    const events = new EventBus();
    let error: unknown;
    try {
      await createProposal(db, events, group, { dataDir, actorUserId: 'usr_1' });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe('invalid_request');
    expect((error as AppError).details).toMatchObject({ reason: 'repository_required' });
    expect(db.select().from(selfImprovementProposals).all()).toHaveLength(0);
  });
});
