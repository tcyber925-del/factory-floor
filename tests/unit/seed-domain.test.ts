import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createDb } from '../../src/db/client';
import { migrate } from '../../src/db/migrate';
import { seed } from '../../src/core/seed';
import {
  GLOBAL_RUN_CAP,
  activeRunsForWorkItem,
  claimNextRun,
  hasActiveStageAdvancingRun,
  listRunsForWorkItem,
  recoverStaleRuns,
} from '../../src/core/runs';
import { revealSecret } from '../../src/core/secrets';
import {
  agents, artifacts, attentionItems, auditLog, configChecks, conversations, environments,
  factoryFiles, integrations, mcpServers, pullRequests, questions, repositories,
  routers, runners, runEvents, runs, secrets, skills, specReviews, workItems,
} from '../../src/db/schema';

const dir = mkdtempSync(join(tmpdir(), 'wf-seed-domain-'));
const options = { secretKey: Buffer.alloc(32, 7), dataDir: dir, now: new Date('2026-11-10T12:00:00.000Z') };

function counts(db: ReturnType<typeof createDb>['db']) {
  return {
    repositories: db.select().from(repositories).all().length,
    agents: db.select().from(agents).all().length,
    routers: db.select().from(routers).all().length,
    runners: db.select().from(runners).all().length,
    skills: db.select().from(skills).all().length,
    environments: db.select().from(environments).all().length,
    mcpServers: db.select().from(mcpServers).all().length,
    secrets: db.select().from(secrets).all().length,
    integrations: db.select().from(integrations).all().length,
    workItems: db.select().from(workItems).all().length,
    conversations: db.select().from(conversations).all().length,
    factoryFiles: db.select().from(factoryFiles).all().length,
    configChecks: db.select().from(configChecks).all().length,
    runs: db.select().from(runs).all().length,
    artifacts: db.select().from(artifacts).all().length,
    pullRequests: db.select().from(pullRequests).all().length,
    specReviews: db.select().from(specReviews).all().length,
    questions: db.select().from(questions).all().length,
    attentionItems: db.select().from(attentionItems).all().length,
  };
}

function runsFor(db: ReturnType<typeof createDb>['db'], workItemId: string) {
  return db.select().from(runs).all().filter((row) => row.workItemId === workItemId);
}

describe('domain seed', () => {
  it('seeds the factory configuration and demo work items', () => {
    const { sqlite, db } = createDb(':memory:');
    migrate(sqlite);
    seed(db, options);
    const snapshot = counts(db);
    expect(snapshot.repositories).toBe(5);
    expect(snapshot.agents).toBe(12);
    expect(snapshot.routers).toBe(2);
    expect(snapshot.runners).toBe(4);
    expect(snapshot.skills).toBe(5);
    expect(snapshot.environments).toBe(3);
    expect(snapshot.mcpServers).toBe(3);
    expect(snapshot.secrets).toBe(4);
    expect(snapshot.integrations).toBe(6);
    expect(snapshot.workItems).toBe(8);
    expect(snapshot.conversations).toBeGreaterThanOrEqual(24);
    expect(snapshot.factoryFiles).toBeGreaterThanOrEqual(25);
    expect(snapshot.configChecks).toBe(3);

    const stages = db.select().from(workItems).all().map((row) => `${row.stage}/${row.status}/${row.checkpoint}`);
    expect(stages).toEqual(expect.arrayContaining([
      'REVIEW/WAITING_ON_HUMAN/PR_REVIEW',
      'SPEC/WAITING_ON_HUMAN/SPEC_APPROVAL',
      'COMPLETE/COMPLETE/NONE',
      'TRIAGE/BLOCKED/QUESTION',
      'IMPLEMENT/FAILED/NONE',
      'IMPLEMENT/ACTIVE/NONE',
    ]));
    sqlite.close();
  });

  it('backs each demo work item with the runs its checkpoint implies', () => {
    const { sqlite, db } = createDb(':memory:');
    migrate(sqlite);
    seed(db, options);

    // wi_demo_1 sits at PR_REVIEW, so a REVIEW run finished and a PR is open.
    const reviewRuns = runsFor(db, 'wi_demo_1');
    expect(reviewRuns.some((run) => run.stage === 'REVIEW' && run.status === 'SUCCEEDED')).toBe(true);
    const prs = db.select().from(pullRequests).all().filter((pr) => pr.workItemId === 'wi_demo_1');
    expect(prs.some((pr) => pr.status === 'OPEN')).toBe(true);

    // wi_demo_2 waits at SPEC_APPROVAL: a SPEC run produced the spec artifact.
    expect(runsFor(db, 'wi_demo_2').some((run) => run.stage === 'SPEC')).toBe(true);
    expect(
      db.select().from(specReviews).all().some((row) => row.workItemId === 'wi_demo_2' && row.status === 'PENDING'),
    ).toBe(true);

    // wi_demo_4 is blocked on a question.
    expect(
      db.select().from(questions).all().some((row) => row.workItemId === 'wi_demo_4' && row.status === 'PENDING'),
    ).toBe(true);

    // wi_demo_5 failed, which is what raises the attention item.
    expect(runsFor(db, 'wi_demo_5').some((run) => run.status === 'FAILED')).toBe(true);
    expect(
      db.select().from(attentionItems).all().some((row) => row.workItemId === 'wi_demo_5' && row.kind === 'FAILED'),
    ).toBe(true);

    // The UI renders artifacts, so the seed must attach at least one.
    expect(db.select().from(artifacts).all().length).toBeGreaterThan(0);

    // The run page renders a timeline, so every seeded run needs events. A run
    // with none shows "No events recorded yet" next to a real diff.
    const allRuns = db.select().from(runs).all();
    const allEvents = db.select().from(runEvents).all();
    expect(allEvents.length).toBeGreaterThan(0);
    const runsWithEvents = new Set(allEvents.map((row) => row.runId));
    const runsMissingEvents = allRuns.filter((row) => !runsWithEvents.has(row.id));
    expect(runsMissingEvents.map((row) => row.uid)).toEqual([]);
    sqlite.close();
  });

  it('keeps every demo work item on its Phase 2 checkpoint', () => {
    const { sqlite, db } = createDb(':memory:');
    migrate(sqlite);
    seed(db, options);
    const byId = new Map(
      db.select().from(workItems).all().map((row) => [row.id, `${row.stage}/${row.status}/${row.checkpoint}`]),
    );
    expect(byId.get('wi_demo_1')).toBe('REVIEW/WAITING_ON_HUMAN/PR_REVIEW');
    expect(byId.get('wi_demo_2')).toBe('SPEC/WAITING_ON_HUMAN/SPEC_APPROVAL');
    expect(byId.get('wi_demo_3')).toBe('COMPLETE/COMPLETE/NONE');
    expect(byId.get('wi_demo_4')).toBe('TRIAGE/BLOCKED/QUESTION');
    expect(byId.get('wi_demo_5')).toBe('IMPLEMENT/FAILED/NONE');
    expect(byId.get('wi_demo_6')).toBe('IMPLEMENT/ACTIVE/NONE');
    sqlite.close();
  });

  it('survives startup recovery of stale runs', () => {
    // Recovery runs at every boot and fails INPROGRESS runs older than the
    // timeout. Seeded demo runs are never executed, so recovery must skip them
    // even long after they were written — otherwise a database restarted a day
    // later fails the demo's in-flight items and wipes their checkpoints.
    const { sqlite, db } = createDb(':memory:');
    migrate(sqlite);
    seed(db, options);
    const events = { publish: () => undefined } as unknown as Parameters<typeof recoverStaleRuns>[1];
    const recovered = recoverStaleRuns(db, events, {
      timeoutMs: 15 * 60_000,
      now: new Date('2026-11-14T12:00:00.000Z'),
    });
    expect(recovered).toEqual([]);
    const byId = new Map(
      db.select().from(workItems).all().map((row) => [row.id, `${row.stage}/${row.status}/${row.checkpoint}`]),
    );
    expect(byId.get('wi_demo_4')).toBe('TRIAGE/BLOCKED/QUESTION');
    expect(byId.get('wi_demo_6')).toBe('IMPLEMENT/ACTIVE/NONE');
    sqlite.close();
  });

  it('keeps seeded in-flight runs out of the execution slots and gates', () => {
    // A seeded INPROGRESS run has no worker to finish it. Counting it as active
    // would leak a slot forever and make the demo's only question unanswerable,
    // because /answer refuses a work item with an active stage-advancing run.
    const { sqlite, db } = createDb(':memory:');
    migrate(sqlite);
    seed(db, options);

    expect(activeRunsForWorkItem(db, 'wi_demo_4')).toEqual([]);
    expect(activeRunsForWorkItem(db, 'wi_demo_6')).toEqual([]);
    expect(hasActiveStageAdvancingRun(db, 'wi_demo_4')).toBe(false);
    // Every global slot is free: insert GLOBAL_RUN_CAP queued runs directly and
    // claim them all. Counting the two seeded rows would leave one unclaimable.
    // Rows go in directly to bypass enqueue's per-item stage-advancing guard.
    const implement = db
      .select()
      .from(agents)
      .all()
      .find((row) => row.factoryId === 'fac_demo_payments' && row.name === 'implementer')!;
    const queuedAt = new Date(options.now.getTime() + 60_000).toISOString();
    const targets = [
      { factoryId: 'fac_demo_payments', workItemId: 'wi_demo_5' },
      { factoryId: 'fac_demo_payments', workItemId: 'wi_demo_4' },
      { factoryId: 'fac_demo_web', workItemId: 'wi_demo_6' },
    ];
    for (const [index, target] of targets.entries()) {
      db.insert(runs)
        .values({
          id: `run_probe_${index}`,
          uid: `00000000-0000-4000-8000-00000000000${index}`,
          factoryId: target.factoryId,
          workItemId: target.workItemId,
          parentRunId: null,
          agentId: implement.id,
          title: `Probe ${index}`,
          prompt: 'Probe',
          stage: 'IMPLEMENT',
          status: 'QUEUED',
          source: 'MANUAL',
          harness: 'demo',
          queuedAt,
          createdAt: queuedAt,
          updatedAt: queuedAt,
        })
        .run();
    }
    const claimed = new Set<string>();
    for (let index = 0; index < GLOBAL_RUN_CAP; index += 1) {
      const next = claimNextRun(db);
      if (next) claimed.add(next.id);
    }
    expect(claimed.size).toBe(GLOBAL_RUN_CAP);
    sqlite.close();
  });

  it('re-anchors a seeded in-flight run when re-seeded later', () => {
    // The demo shows "started 3 minutes ago". Re-seeding a database days later
    // must not leave that run stamped in the past.
    const { sqlite, db } = createDb(':memory:');
    migrate(sqlite);
    seed(db, options);
    const later = new Date('2026-11-14T09:30:00.000Z');
    seed(db, { ...options, now: later });

    const inFlight = db
      .select()
      .from(runs)
      .all()
      .filter((row) => row.status === 'INPROGRESS');
    expect(inFlight.length).toBe(2);
    for (const row of inFlight) {
      expect(row.startedAt).toBe(new Date(later.getTime() - 3 * 60_000).toISOString());
      const events = db.select().from(runEvents).all().filter((event) => event.runId === row.id);
      expect(events.length).toBeGreaterThan(0);
      for (const event of events) expect(event.createdAt <= later.toISOString()).toBe(true);
    }
    sqlite.close();
  });

  it('orders a multi-run item so the newest run is the current stage', () => {
    // The UI labels the first row of `listRunsForWorkItem` "Latest run", which
    // sorts by `createdAt` descending. Runs sharing a timestamp fall back to
    // insertion order, so the oldest stage would be presented as the newest.
    const { sqlite, db } = createDb(':memory:');
    migrate(sqlite);
    seed(db, options);
    for (const [workItemId, stage] of [
      ['wi_demo_2', 'SPEC'],
      ['wi_demo_3', 'REVIEW'],
    ] as const) {
      const newest = listRunsForWorkItem(db, workItemId)[0];
      expect(newest?.stage).toBe(stage);
    }
    sqlite.close();
  });

  it('gives every open seeded pull request a real branch to merge', () => {
    // The merge route runs `git merge` against the PR's branch. A seeded PR
    // with no ref behind it is offered in the UI but fails with a 500 the
    // moment a human clicks merge, so the seed must create the branch.
    const { sqlite, db } = createDb(':memory:');
    migrate(sqlite);
    seed(db, options);
    const open = db.select().from(pullRequests).all().filter((row) => row.status === 'OPEN');
    expect(open.length).toBeGreaterThan(0);
    for (const pr of open) {
      const repo = db.select().from(repositories).all().find((row) => row.id === pr.repositoryId)!;
      const git = (...args: string[]) => execFileSync('git', args, { cwd: repo.localPath! });
      expect(() => git('rev-parse', '--verify', pr.branch)).not.toThrow();
      expect(() => git('rev-parse', '--verify', pr.baseBranch)).not.toThrow();
    }
    sqlite.close();
  });

  it('audits the transition that gave a seeded pull request its status', () => {
    // A seeded MERGED PR with only an `opened` row leaves the audit trail unable
    // to explain the merge, so the seed records the status change too.
    const { sqlite, db } = createDb(':memory:');
    migrate(sqlite);
    seed(db, options);
    const merged = db.select().from(pullRequests).all().filter((row) => row.status !== 'OPEN');
    expect(merged.length).toBeGreaterThan(0);
    const actions = db.select().from(auditLog).all().map((row) => row.action);
    expect(actions).toContain('pull_request.opened');
    expect(actions).toContain('pull_request.status_changed');
    for (const pr of merged) {
      const rows = db.select().from(auditLog).all().filter((row) => row.subjectId === pr.id);
      expect(rows.map((row) => row.action).sort()).toEqual([
        'pull_request.opened',
        'pull_request.status_changed',
      ]);
    }
    sqlite.close();
  });

  it('is idempotent and keeps encrypted secret values stable', () => {
    const { sqlite, db } = createDb(':memory:');
    migrate(sqlite);
    seed(db, options);
    const first = counts(db);
    const secret = db.select().from(secrets).all()[0]!;
    const value = revealSecret(db, secret.id, options.secretKey, null);

    seed(db, options);
    expect(counts(db)).toEqual(first);
    expect(revealSecret(db, secret.id, options.secretKey, null)).toBe(value);
    sqlite.close();
  });

  it('materialises every seeded repository as a real Git repo with code and tests', () => {
    // Spec §10.4: "Seed repositories are real Git repos with code and tests."
    // Runs create a worktree from these repos, so a row pointing at a missing
    // path fails every SPEC/IMPLEMENT/REVIEW run with `git ENOENT`.
    const { sqlite, db } = createDb(':memory:');
    migrate(sqlite);
    seed(db, options);

    const repos = db.select().from(repositories).all();
    expect(repos.length).toBeGreaterThan(0);
    for (const repo of repos) {
      const path = repo.localPath!;
      expect(existsSync(join(path, '.git')), `${repo.name} has no .git`).toBe(true);
      const branch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: path, encoding: 'utf8' }).trim();
      expect(branch.length).toBeGreaterThan(0);
      const log = execFileSync('git', ['log', '--oneline'], { cwd: path, encoding: 'utf8' }).trim();
      expect(log.length).toBeGreaterThan(0);
      // `factory.config.json` carries the test/lint/build commands the harness runs.
      expect(existsSync(join(path, 'factory.config.json'))).toBe(true);
    }
    sqlite.close();
  });

  it('writes the definition mirror and preserves unsupported documents', () => {
    const { sqlite, db } = createDb(':memory:');
    migrate(sqlite);
    seed(db, options);
    const payments = db.select().from(factoryFiles).all().filter((file) => file.factoryId === 'fac_demo_payments');
    expect(payments.some((file) => file.path.startsWith('automations/'))).toBe(true);
    expect(payments.some((file) => file.path === 'routers/by-task.yaml')).toBe(true);
    sqlite.close();
    rmSync(dir, { recursive: true, force: true });
  });
});
