import { eq } from 'drizzle-orm';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { computeMetrics, computeMetricsSeries } from '../../src/core/metrics';
import { seed } from '../../src/core/seed';
import { createDb } from '../../src/db/client';
import { migrate } from '../../src/db/migrate';
import {
  artifacts,
  auditLog,
  automations,
  benchmarkRuns,
  benchmarkTasks,
  benchmarkTrials,
  benchmarks,
  factories,
  factoryMembers,
  pullRequests,
  routers,
  runs,
  scorerResults,
  scorers,
  selfImprovementProposals,
  teamMemberships,
  teams,
  users,
  webhookDeliveries,
  webhookEndpoints,
} from '../../src/db/schema';

const dir = mkdtempSync(join(tmpdir(), 'wf-seed-'));
const options = { secretKey: Buffer.alloc(32, 7), dataDir: dir };
const historyNow = new Date('2026-11-29T12:00:00.000Z');
const historyOptions = { ...options, now: historyNow };

const DAY_MS = 24 * 60 * 60 * 1000;

function utcDate(offsetDays: number): string {
  return new Date(
    Date.UTC(historyNow.getUTCFullYear(), historyNow.getUTCMonth(), historyNow.getUTCDate() - offsetDays),
  )
    .toISOString()
    .slice(0, 10);
}

function parsedMetadata(value: string): Record<string, unknown> {
  return JSON.parse(value) as Record<string, unknown>;
}

function seededDb() {
  const { sqlite, db } = createDb(':memory:');
  migrate(sqlite);
  seed(db, historyOptions);
  return { sqlite, db };
}

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('seed', () => {
  it('is idempotent and creates the demo team, users, factories, and memberships', () => {
    const { sqlite, db } = createDb(':memory:');
    migrate(sqlite);
    seed(db, options);
    seed(db, options);

    expect(db.select().from(users).all()).toHaveLength(4);
    expect(db.select().from(factories).all()).toHaveLength(3);
    expect(db.select().from(teamMemberships).all()).toHaveLength(4);
    expect(db.select().from(factoryMembers).all()).toHaveLength(12);
    expect(db.select().from(users).where(eq(users.email, 'ada@acme.dev')).get()?.name).toBe(
      'Ada Lovelace',
    );
    // Demo users are fixtures, not people: the human-only gates must refuse them.
    expect(db.select().from(users).all().every((user) => user.isSynthetic)).toBe(true);
    expect(
      db.select().from(factories).where(eq(factories.uid, 'demo-payments')).get()?.name,
    ).toBe('Payments');
    sqlite.close();
  });

  it('seeds automations and a delivery history with mixed outcomes, once', () => {
    const { sqlite, db } = createDb(':memory:');
    migrate(sqlite);
    seed(db, options);
    seed(db, options);

    const seededAutomations = db.select().from(automations).all();
    expect(seededAutomations.length).toBeGreaterThan(0);
    // Definitions own the provider set; the seed must not invent extra ones.
    expect(new Set(seededAutomations.map((row) => row.provider))).toEqual(
      new Set(['github', 'webhook']),
    );

    const endpoints = db.select().from(webhookEndpoints).all();
    expect(endpoints.length).toBeGreaterThan(0);

    const deliveries = db.select().from(webhookDeliveries).all();
    expect(deliveries.length).toBeGreaterThan(0);
    const outcomes = new Set(deliveries.map((row) => row.outcome));
    expect(outcomes.has('ACCEPTED')).toBe(true);
    // A rejected delivery is the interesting case: it must be recorded, and
    // only an accepted one may keep its payload.
    expect([...outcomes].some((outcome) => outcome !== 'ACCEPTED')).toBe(true);
    for (const delivery of deliveries) {
      if (delivery.outcome === 'ACCEPTED') expect(delivery.payload).not.toBeNull();
      else expect(delivery.payload).toBeNull();
    }

    sqlite.close();
  });

  it('writes one audit row per seeded row and does not re-audit on a second run', () => {
    const { sqlite, db } = createDb(':memory:');
    migrate(sqlite);

    seed(db, options);
    const afterFirst = db.select().from(auditLog).all();
    // 1 team + 4 users + 4 team memberships + 3 factories + 12 factory memberships,
    // plus the definition, secret, environment, integration, and work-item audits.
    expect(afterFirst.length).toBeGreaterThanOrEqual(24);
    expect(afterFirst.map((row) => row.action)).toEqual(
      expect.arrayContaining([
        'seed.team.created',
        'seed.user.created',
        'seed.team_membership.created',
        'seed.factory.created',
        'seed.factory_member.created',
      ]),
    );
    expect(
      afterFirst.every((row) => row.actorUserId === null || typeof row.actorUserId === 'string'),
    ).toBe(true);
    expect(afterFirst.every((row) => row.createdAt.match(/^\d{4}-\d{2}-\d{2}T/))).toBe(true);

    seed(db, options);
    expect(db.select().from(auditLog).all()).toHaveLength(afterFirst.length);
    sqlite.close();
  });

  it('gives every seeded user the same role on the team and on every factory', () => {
    const { sqlite, db } = createDb(':memory:');
    migrate(sqlite);
    seed(db, options);

    const memberships = db.select().from(teamMemberships).all();
    expect(memberships.map((row) => row.role).sort()).toEqual([
      'ADMIN',
      'EDITOR',
      'FACTORY_USER',
      'VIEWER',
    ]);

    const members = db.select().from(factoryMembers).all();
    expect(members).toHaveLength(12);
    for (const member of members) {
      const teamRole = memberships.find((row) => row.userId === member.userId)?.role;
      expect(member.role).toBe(teamRole);
    }
    sqlite.close();
  });

  it('reuses rows that already exist instead of duplicating or crashing', () => {
    const { sqlite, db } = createDb(':memory:');
    migrate(sqlite);

    // A team and a user that pre-date the seed, under different ids.
    db.insert(teams)
      .values({ id: 'team_existing', name: 'Acme', slug: 'acme', createdAt: '2026-01-01T00:00:00.000Z' })
      .run();
    db.insert(users)
      .values({
        id: 'usr_existing',
        name: 'Ada Lovelace',
        email: 'ada@acme.dev',
        passwordHash: 'existing-hash',
        avatarColor: '#000000',
        isAgent: false,
        createdAt: '2026-01-01T00:00:00.000Z',
      })
      .run();

    seed(db, options);
    seed(db, options);

    expect(db.select().from(teams).all()).toHaveLength(1);
    expect(db.select().from(users).all()).toHaveLength(4);
    expect(db.select().from(factories).all()).toHaveLength(3);
    expect(db.select().from(teamMemberships).all()).toHaveLength(4);
    expect(db.select().from(factoryMembers).all()).toHaveLength(12);

    // The pre-existing user row is kept, not overwritten, but the seed owns
    // this fixture and records its provenance.
    const ada = db.select().from(users).where(eq(users.email, 'ada@acme.dev')).get();
    expect(ada?.id).toBe('usr_existing');
    expect(ada?.passwordHash).toBe('existing-hash');
    expect(ada?.isSynthetic).toBe(true);
    expect(
      db
        .select()
        .from(auditLog)
        .where(eq(auditLog.action, 'seed.user.marked_synthetic'))
        .all(),
    ).toHaveLength(1);

    // Memberships point at the rows that actually exist.
    const teamId = db.select().from(teams).all()[0]?.id;
    const factoryIds = db.select().from(factories).all().map((row) => row.id);
    expect(db.select().from(teamMemberships).all().every((row) => row.teamId === teamId)).toBe(
      true,
    );
    expect(db.select().from(factoryMembers).all().every((row) => factoryIds.includes(row.factoryId))).toBe(
      true,
    );
    sqlite.close();
  });

  it('seeds ninety days of runs with mixed statuses and one run per day in the last thirty', () => {
    const { sqlite, db } = seededDb();
    const allRuns = db.select().from(runs).all();

    const historyRuns = allRuns.filter((row) => parsedMetadata(row.metadata).history === true);
    expect(historyRuns.length).toBeGreaterThanOrEqual(90);
    expect([...new Set(allRuns.map((row) => row.status))]).toEqual(
      expect.arrayContaining(['SUCCEEDED', 'FAILED']),
    );

    const timestamps = allRuns.map((row) => new Date(row.queuedAt).getTime());
    const spanDays = (Math.max(...timestamps) - Math.min(...timestamps)) / DAY_MS;
    expect(spanDays).toBeGreaterThanOrEqual(89);

    const runDates = new Set(allRuns.map((row) => row.queuedAt.slice(0, 10)));
    for (let offset = 0; offset < 30; offset += 1) {
      expect(runDates.has(utcDate(offset)), `no run on ${utcDate(offset)}`).toBe(true);
    }
    sqlite.close();
  });

  it('gives every demo factory a series inside the default thirty-day window', () => {
    const { sqlite, db } = seededDb();
    // The dashboard passes no range, so the metrics route covers the trailing
    // thirty days: `utcDate(29)` through `utcDate(0)`.
    const days = Array.from({ length: 30 }, (_, offset) => utcDate(29 - offset));
    const factoryIds = ['fac_demo_payments', 'fac_demo_docs', 'fac_demo_web'];

    const coverage = factoryIds.map((factoryId) => {
      const perDay = computeMetricsSeries(db, factoryId, days).map((day) => day.totalRuns);
      return {
        factoryId,
        total: perDay.reduce((sum, value) => sum + value, 0),
        activeDays: perDay.filter((value) => value > 0).length,
      };
    });

    for (const { factoryId, total, activeDays } of coverage) {
      // One bar on one day is the defect this test exists to catch.
      expect(activeDays, `${factoryId} has runs on too few days`).toBeGreaterThanOrEqual(5);
      expect(total, `${factoryId} has no runs in the window`).toBeGreaterThan(0);
    }

    const totals = coverage.map((entry) => entry.total);
    expect(Math.max(...totals) / Math.min(...totals)).toBeLessThan(10);
    sqlite.close();
  });

  it('seeds PRs with autonomous, human-pushed, and every size band', () => {
    const { sqlite, db } = seededDb();
    const prs = db.select().from(pullRequests).all();

    expect(prs.some((row) => row.humanPushCount === 0 && row.authorType === 'AGENT')).toBe(true);
    expect(prs.some((row) => row.humanPushCount > 0 && row.authorType === 'HUMAN')).toBe(true);

    const bands = [
      { name: 'S', files: (n: number) => n > 0 && n <= 3, lines: (n: number) => n > 0 && n <= 50 },
      { name: 'M', files: (n: number) => n >= 4 && n <= 10, lines: (n: number) => n > 50 && n <= 200 },
      { name: 'L', files: (n: number) => n >= 11 && n <= 20, lines: (n: number) => n > 200 && n <= 600 },
      { name: 'XL', files: (n: number) => n > 20, lines: (n: number) => n > 600 },
    ];
    for (const band of bands) {
      expect(
        prs.some(
          (row) =>
            band.files(row.filesChanged) && band.lines(row.additions + row.deletions),
        ),
        `no ${band.name} PR`,
      ).toBe(true);
    }

    const merged = prs.filter((row) => row.status === 'MERGED');
    expect(merged.length).toBeGreaterThan(0);
    const withReview = merged.filter((row) => row.firstReviewAt !== null);
    expect(withReview.length / merged.length).toBeGreaterThan(0.5);
    sqlite.close();
  });

  it('scores about twenty runs with non-empty reasoning', () => {
    const { sqlite, db } = seededDb();
    const results = db.select().from(scorerResults).all();
    expect(db.select().from(scorers).all().length).toBeGreaterThanOrEqual(2);

    const scoredRuns = new Set(results.map((row) => row.runId));
    expect(scoredRuns.size).toBeGreaterThanOrEqual(18);
    expect(scoredRuns.size).toBeLessThanOrEqual(22);
    for (const result of results) {
      expect(result.reasoning.trim().length).toBeGreaterThan(0);
    }

    const nonBenchmarkScored = [...scoredRuns].some((runId) => {
      const row = db.select().from(runs).where(eq(runs.id, runId)).get();
      return row ? parsedMetadata(row.metadata).benchmarkRunId === undefined : false;
    });
    expect(nonBenchmarkScored).toBe(true);
    sqlite.close();
  });

  it('seeds one benchmark suite with two completed runs and three configurations', () => {
    const { sqlite, db } = seededDb();
    const suites = db.select().from(benchmarks).all();
    expect(suites).toHaveLength(1);
    expect(db.select().from(benchmarkTasks).all()).toHaveLength(2);

    const benchmarkRunsRows = db.select().from(benchmarkRuns).all();
    expect(benchmarkRunsRows).toHaveLength(2);
    for (const row of benchmarkRunsRows) {
      expect(row.status).toBe('SUCCEEDED');
      expect(JSON.parse(row.configurations)).toHaveLength(3);
    }

    const trials = db.select().from(benchmarkTrials).all();
    expect(trials).toHaveLength(12);
    for (const trial of trials) {
      expect(trial.runId).not.toBeNull();
      expect(trial.status).toBe('SUCCEEDED');
      const run = db.select().from(runs).where(eq(runs.id, trial.runId!)).get();
      expect(run).toBeDefined();
      expect(parsedMetadata(run!.metadata).benchmarkRunId).toBe(trial.benchmarkRunId);
    }

    // Seeded trials are data, not queued work: nothing is waiting for a worker.
    expect(db.select().from(runs).all().filter((row) => row.status === 'QUEUED')).toHaveLength(0);
    sqlite.close();
  });

  it('seeds an open proposal, a by-task router, and a verification run with screenshots', () => {
    const { sqlite, db } = seededDb();

    const proposals = db.select().from(selfImprovementProposals).all();
    expect(proposals).toHaveLength(1);
    const proposal = proposals[0]!;
    expect(proposal.status).toBe('OPEN');
    expect(proposal.pullRequestId).not.toBeNull();
    expect(proposal.summary).toMatch(/file-and-line|reviewer/i);
    const proposalPr = db
      .select()
      .from(pullRequests)
      .where(eq(pullRequests.id, proposal.pullRequestId!))
      .get();
    expect(proposalPr?.status).toBe('OPEN');

    const byTask = db.select().from(routers).all().find((row) => row.name === 'by-task');
    expect(byTask?.type).toBe('COMPLEXITY');
    expect(JSON.parse(byTask!.routing)).toMatchObject({
      easy: expect.any(String),
      medium: expect.any(String),
      hard: expect.any(String),
    });

    const verifyRunIds = new Set(
      db
        .select()
        .from(runs)
        .all()
        .filter((row) => row.stage === 'VERIFY' && row.source === 'VERIFY')
        .map((row) => row.id),
    );
    expect(verifyRunIds.size).toBeGreaterThan(0);
    const screenshots = db
      .select()
      .from(artifacts)
      .all()
      .filter((row) => row.kind === 'SCREENSHOT' && row.runId !== null);
    expect(screenshots.length).toBeGreaterThan(0);

    const evidencePr = db
      .select()
      .from(pullRequests)
      .all()
      .find(
        (pr) =>
          pr.runId !== null &&
          verifyRunIds.has(pr.runId) &&
          screenshots.some((artifact) => artifact.runId === pr.runId),
      );
    expect(evidencePr).toBeDefined();
    const evidence = screenshots.find((artifact) => artifact.runId === evidencePr!.runId);
    expect(evidence?.workItemId).toBe(evidencePr!.workItemId);
    sqlite.close();
  });

  it('keeps measurement history idempotent and the dashboard internally consistent', () => {
    const { sqlite, db } = createDb(':memory:');
    migrate(sqlite);
    seed(db, historyOptions);

    const snapshot = () => ({
      runs: db.select().from(runs).all().length,
      pullRequests: db.select().from(pullRequests).all().length,
      artifacts: db.select().from(artifacts).all().length,
      scorerResults: db.select().from(scorerResults).all().length,
      scorers: db.select().from(scorers).all().length,
      benchmarks: db.select().from(benchmarks).all().length,
      benchmarkRuns: db.select().from(benchmarkRuns).all().length,
      benchmarkTrials: db.select().from(benchmarkTrials).all().length,
      proposals: db.select().from(selfImprovementProposals).all().length,
      auditLog: db.select().from(auditLog).all().length,
    });
    const before = snapshot();
    seed(db, historyOptions);
    expect(snapshot()).toEqual(before);

    const metrics = computeMetrics(db, {
      factoryId: 'fac_demo_payments',
      from: utcDate(90),
      to: utcDate(0),
    });
    expect(metrics.totalRuns).toBeGreaterThan(0);
    expect(metrics.prsOpened).toBeGreaterThan(0);
    expect(metrics.prsMerged).toBeGreaterThan(0);
    expect(metrics.autonomy.merged).toBeGreaterThan(0);
    expect(metrics.autonomy.ratio).not.toBeNull();
    expect(metrics.autonomy.ratio!).toBeGreaterThanOrEqual(0);
    expect(metrics.autonomy.ratio!).toBeLessThanOrEqual(1);
    expect(metrics.cycleTime.kickoffToMerge).not.toBeNull();
    expect(metrics.costPerPr).not.toBeNull();
    expect(metrics.mostExpensivePrs.length).toBeGreaterThan(0);
    expect(metrics.scorerCards.length).toBeGreaterThan(0);
    sqlite.close();
  });
});
