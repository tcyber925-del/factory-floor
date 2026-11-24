import { and, eq } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import type { Db } from '../db/client';
import {
  agents,
  artifacts,
  attentionItems,
  conversations,
  pullRequests,
  questions,
  repositories,
  runEvents,
  runs,
  specReviews,
  workItems,
} from '../db/schema';
import type { ArtifactKind, RunSource } from '../shared/types';
import { writeAudit } from './audit';
import { newId, uuid } from './ids';
import { isSeededRunRow } from './runs';

type SeedTx = Parameters<Parameters<Db['transaction']>[0]>[0];

const MINUTE_MS = 60 * 1000;

interface SeededRun {
  stage: 'TRIAGE' | 'SPEC' | 'IMPLEMENT' | 'REVIEW' | 'VERIFY';
  status: 'SUCCEEDED' | 'FAILED' | 'INPROGRESS';
  source?: RunSource;
  agent: string;
  branch?: string | null;
  baseBranch?: string | null;
  error?: string | null;
}

interface SeededArtifact {
  kind: ArtifactKind;
  name: string;
  content: string;
}

interface SeededWorkItemBacking {
  workItemId: string;
  runs: SeededRun[];
  artifacts?: SeededArtifact[];
  pr?: { title: string; branch: string; status: 'OPEN' | 'MERGED'; repository: string };
  specReview?: boolean;
  question?: string;
  attention?: 'FAILED' | 'BLOCKED' | 'SPEC_REVIEW' | 'PR_REVIEW' | 'QUESTION';
}

/**
 * The runs, artifacts, pull requests, and gate rows behind the demo work items.
 * Each entry mirrors the checkpoint the item already sits at, so the seed adds
 * history without moving the demo off its Phase 2 state. Rows are written
 * directly rather than through the worker: seeding must not execute harnesses,
 * touch Git, or race the run caps.
 */
const demoBacking: SeededWorkItemBacking[] = [
  {
    workItemId: 'wi_demo_1',
    runs: [
      { stage: 'REVIEW', status: 'SUCCEEDED', agent: 'reviewer', branch: 'factory/refund-idempotency' },
    ],
    artifacts: [
      {
        kind: 'DIFF',
        name: 'refund-idempotency.diff',
        content: [
          'diff --git a/src/refunds.ts b/src/refunds.ts',
          '--- a/src/refunds.ts',
          '+++ b/src/refunds.ts',
          '@@ -18,6 +18,12 @@ export function refund(orderId: string, amount: number) {',
          '+  const key = idempotencyKey(orderId, amount);',
          '+  const seen = findRefundByKey(key);',
          '+  if (seen) return seen;',
          '   return createRefund(orderId, amount);',
          ' }',
        ].join('\n'),
      },
      {
        kind: 'TEST_OUTPUT',
        name: 'review-tests.txt',
        content: 'PASS tests/refunds.test.ts\n  refunds are replay safe (12 ms)\nTests: 1 passed, 1 total',
      },
      {
        kind: 'REVIEW',
        name: 'review-report.md',
        content:
          '## Review\n\nNo blocking findings.\n\n- advisory: the idempotency replay window is undocumented.',
      },
    ],
    pr: {
      title: 'Add idempotency keys to refunds',
      branch: 'factory/refund-idempotency',
      status: 'OPEN',
      repository: 'payments-api',
    },
    attention: 'PR_REVIEW',
  },
  {
    workItemId: 'wi_demo_2',
    runs: [
      { stage: 'TRIAGE', status: 'SUCCEEDED', agent: 'triage' },
      { stage: 'SPEC', status: 'SUCCEEDED', agent: 'spec', branch: 'factory/invoice-timezone' },
    ],
    artifacts: [
      {
        kind: 'SPEC',
        name: 'spec.md',
        content: [
          '## Spec',
          '',
          '- Render invoice dates from the tenant timezone, not the server clock.',
          '- Add a test for a UTC+13 tenant crossing midnight.',
        ].join('\n'),
      },
    ],
    specReview: true,
    attention: 'SPEC_REVIEW',
  },
  {
    workItemId: 'wi_demo_3',
    runs: [
      { stage: 'IMPLEMENT', status: 'SUCCEEDED', agent: 'implementer', branch: 'factory/readme-local-dev' },
      { stage: 'REVIEW', status: 'SUCCEEDED', agent: 'reviewer', branch: 'factory/readme-local-dev' },
    ],
    artifacts: [
      {
        kind: 'DIFF',
        name: 'readme-local-dev.diff',
        content: [
          'diff --git a/README.md b/README.md',
          '--- a/README.md',
          '+++ b/README.md',
          '@@ -1,3 +1,9 @@',
          ' # Payments API',
          '+',
          '+## Local development',
          '+',
          '+Run `npm run dev` to start the API and the web app together.',
        ].join('\n'),
      },
    ],
    pr: {
      title: 'Add a Local development section to README',
      branch: 'factory/readme-local-dev',
      status: 'MERGED',
      repository: 'payments-api',
    },
  },
  {
    workItemId: 'wi_demo_4',
    runs: [{ stage: 'TRIAGE', status: 'INPROGRESS', agent: 'triage' }],
    question: 'Please share a failing request ID so I can identify the tenant.',
    attention: 'QUESTION',
  },
  {
    workItemId: 'wi_demo_5',
    runs: [
      {
        stage: 'IMPLEMENT',
        status: 'FAILED',
        agent: 'implementer',
        branch: 'factory/api-rate-limit',
        error: 'npm ci exited with code 1',
      },
    ],
    attention: 'FAILED',
  },
  {
    workItemId: 'wi_demo_6',
    runs: [
      { stage: 'IMPLEMENT', status: 'INPROGRESS', agent: 'implementer', branch: 'factory/web-dark-mode' },
    ],
  },
  {
    workItemId: 'wi_demo_7',
    runs: [{ stage: 'REVIEW', status: 'SUCCEEDED', agent: 'reviewer' }],
  },
  {
    workItemId: 'wi_demo_8',
    runs: [
      { stage: 'TRIAGE', status: 'SUCCEEDED', source: 'MANUAL', agent: 'triage' },
    ],
    artifacts: [
      {
        kind: 'FINDINGS',
        name: 'dependency-audit.md',
        content: 'Two low-severity advisories and one patch update were found.',
      },
    ],
  },
];

function agentIdFor(tx: SeedTx, factoryId: string, name: string): string | null {
  return (
    tx
      .select()
      .from(agents)
      .where(and(eq(agents.factoryId, factoryId), eq(agents.name, name)))
      .get()?.id ?? null
  );
}

function insertRun(
  tx: SeedTx,
  input: {
    workItem: typeof workItems.$inferSelect;
    spec: SeededRun;
    now: Date;
    requesterUserId: string | null;
    index: number;
  },
): string {
  const { workItem, spec, now, requesterUserId, index } = input;
  const agentId = agentIdFor(tx, workItem.factoryId, spec.agent);
  if (!agentId) throw new Error(`seed: no agent named ${spec.agent} in ${workItem.factoryId}`);

  const id = newId.run();
  // A seeded run that is still INPROGRESS must look recently started: startup
  // recovery fails every INPROGRESS run past the timeout, which would turn the
  // demo's in-flight runs — and their work items — FAILED on every boot.
  const inFlight = spec.status === 'INPROGRESS';
  // Runs of one item must be distinguishable by time: `listRunsForWorkItem`
  // sorts newest-first and the UI labels the first row "Latest run", so runs
  // sharing a timestamp would show the oldest stage as the newest. Each
  // successive run in the history starts 15 minutes later.
  const offset = index * 15;
  const queuedAt = new Date(now.getTime() - (inFlight ? 4 : 90 - offset) * MINUTE_MS).toISOString();
  const startedAt = new Date(now.getTime() - (inFlight ? 3 : 85 - offset) * MINUTE_MS).toISOString();
  const finishedAt = inFlight
    ? null
    : new Date(now.getTime() - (60 - offset) * MINUTE_MS).toISOString();

  tx.insert(runs)
    .values({
      id,
      uid: uuid(),
      factoryId: workItem.factoryId,
      workItemId: workItem.id,
      parentRunId: null,
      agentId,
      title: workItem.title,
      prompt: workItem.prompt,
      stage: spec.stage,
      status: spec.status,
      source: spec.source ?? 'MANUAL',
      createdByUserId: requesterUserId,
      harness: 'demo',
      model: 'auto',
      workerHost: null,
      branch: spec.branch ?? null,
      baseBranch: spec.baseBranch ?? (spec.branch ? 'main' : null),
      commitSha: spec.status === 'SUCCEEDED' && spec.branch ? '0'.repeat(40) : null,
      pullRequestId: null,
      inputTokens: spec.status === 'SUCCEEDED' ? 1200 : null,
      outputTokens: spec.status === 'SUCCEEDED' ? 480 : null,
      costCents: spec.status === 'SUCCEEDED' ? 3 : null,
      error: spec.error ?? null,
      queuedAt,
      cancelRequested: false,
      timeoutAt: null,
      startedAt,
      finishedAt,
      // Marks a display-only demo row: see `isSeededRunRow` in runs.ts. An
      // in-flight seeded run must not hold an execution slot, block a gate, or
      // be failed by startup recovery.
      metadata: JSON.stringify({ seeded: true }),
      createdAt: queuedAt,
      updatedAt: finishedAt ?? startedAt,
    })
    .run();

  writeAudit(tx, {
    actorUserId: requesterUserId,
    action: 'run.created',
    subjectType: 'run',
    subjectId: id,
    detail: { stage: spec.stage, status: spec.status, workItemId: workItem.id },
  });

  insertRunEvents(tx, {
    runId: id,
    spec,
    queuedAt,
    startedAt,
    finishedAt,
    now,
  });
  return id;
}

/**
 * The run page renders a timeline, so a seeded run without events shows an
 * empty panel beside a real diff. Events are derived from the run's status so
 * the timeline matches what the status implies.
 */
function insertRunEvents(
  tx: SeedTx,
  input: {
    runId: string;
    spec: SeededRun;
    queuedAt: string;
    startedAt: string;
    finishedAt: string | null;
    now: Date;
  },
): void {
  const { runId, spec, queuedAt, startedAt, finishedAt, now: seededAt } = input;
  const at = (offsetMinutes: number): string =>
    new Date(new Date(startedAt).getTime() + offsetMinutes * MINUTE_MS).toISOString();
  // An in-flight run has only been going ~3 minutes, so a fixed offset past
  // that would stamp its events in the future. Clamp to the seed's own `now`,
  // not the wall clock, so the seeded timeline is deterministic.
  const ceiling = seededAt.toISOString();
  const atMostNow = (offsetMinutes: number): string => {
    const stamp = at(offsetMinutes);
    return stamp > ceiling ? ceiling : stamp;
  };

  // Types match the real producers (`run.started`/`run.finished`/`artifact`) so
  // the timeline renders the same icons and tones for seeded and live runs.
  const rows: { type: string; title: string; detail?: string; at: string }[] = [
    { type: 'created', title: `Run queued for ${spec.stage}`, at: queuedAt },
    { type: 'run.started', title: `Agent picked up the run`, at: startedAt },
  ];

  if (spec.status === 'SUCCEEDED') {
    rows.push(
      { type: 'message', title: `Read the work item and repository context`, at: at(2) },
      { type: 'message', title: `Produced the ${spec.stage.toLowerCase()} output`, at: at(8) },
      {
        type: 'run.finished',
        title: `Run finished`,
        detail: 'Status: SUCCEEDED',
        at: finishedAt ?? at(10),
      },
    );
  } else if (spec.status === 'FAILED') {
    rows.push(
      { type: 'message', title: `Produced the ${spec.stage.toLowerCase()} output`, at: at(6) },
      {
        type: 'error',
        title: `Run failed`,
        detail: spec.error ?? 'The harness reported an error.',
        at: finishedAt ?? at(10),
      },
    );
  } else {
    rows.push({
      type: 'message',
      title: `Working on the ${spec.stage.toLowerCase()} output`,
      at: atMostNow(4),
    });
  }

  rows.forEach((row, index) => {
    tx.insert(runEvents)
      .values({
        id: newId.runEvent(),
        runId,
        seq: index + 1,
        type: row.type,
        title: row.title,
        detail: row.detail ?? '',
        payload: '{}',
        createdAt: row.at,
      })
      .run();
  });
}

function insertArtifact(
  tx: SeedTx,
  input: {
    runId: string | null;
    workItemId: string;
    spec: SeededArtifact;
    timestamp: string;
  },
): string {
  const id = newId.artifact();
  tx.insert(artifacts)
    .values({
      id,
      uid: uuid(),
      runId: input.runId,
      workItemId: input.workItemId,
      kind: input.spec.kind,
      name: input.spec.name,
      path: null,
      content: input.spec.content,
      mime: input.spec.kind === 'DIFF' ? 'text/x-diff' : 'text/plain',
      sha256: createHash('sha256').update(input.spec.content).digest('hex'),
      createdAt: input.timestamp,
    })
    .run();
  writeAudit(tx, {
    actorUserId: null,
    action: 'artifact.created',
    subjectType: 'artifact',
    subjectId: id,
    detail: { kind: input.spec.kind, name: input.spec.name, runId: input.runId },
  });
  return id;
}

/**
 * Re-anchors an existing seeded in-flight run to `now`. Only seeded rows are
 * touched: a real run the worker is executing must keep its own timestamps.
 */
function refreshInFlightSeededRuns(
  tx: SeedTx,
  backing: SeededWorkItemBacking,
  existing: (typeof runs.$inferSelect)[],
  now: Date,
): void {
  const inFlightSpecs = backing.runs.filter((spec) => spec.status === 'INPROGRESS');
  if (inFlightSpecs.length === 0) return;
  const seeded = existing.filter((row) => row.status === 'INPROGRESS' && isSeededRunRow(row));
  for (const [index, row] of seeded.entries()) {
    const spec = inFlightSpecs[index];
    if (!spec) continue;
    const queuedAt = new Date(now.getTime() - 4 * MINUTE_MS).toISOString();
    const startedAt = new Date(now.getTime() - 3 * MINUTE_MS).toISOString();
    tx.update(runs)
      .set({ queuedAt, startedAt, createdAt: queuedAt, updatedAt: startedAt })
      .where(eq(runs.id, row.id))
      .run();
    tx.delete(runEvents).where(eq(runEvents.runId, row.id)).run();
    insertRunEvents(tx, { runId: row.id, spec, queuedAt, startedAt, finishedAt: null, now });
  }
}

/**
 * Backs the demo work items with the runs, artifacts, pull requests, and gate
 * rows their checkpoints imply. Idempotent: an item that already has a run is
 * skipped, so re-seeding leaves every count identical. The one exception is a
 * seeded in-flight run, whose timestamps are re-anchored to `now` so a restart
 * days later does not show a run "in progress" since last week.
 */
export function seedRuns(
  tx: SeedTx,
  now: Date,
  requesterByWorkItem: Map<string, string | null>,
): void {
  for (const backing of demoBacking) {
    const workItem = tx.select().from(workItems).where(eq(workItems.id, backing.workItemId)).get();
    if (!workItem) continue;
    const existing = tx.select().from(runs).where(eq(runs.workItemId, workItem.id)).all();
    if (existing.length > 0) {
      refreshInFlightSeededRuns(tx, backing, existing, now);
      continue;
    }

    const requesterUserId = requesterByWorkItem.get(workItem.id) ?? null;
    const runIds = backing.runs.map((spec, index) =>
      insertRun(tx, { workItem, spec, now, requesterUserId, index }),
    );
    const lastRunId = runIds.at(-1) ?? null;

    const artifactsByRun = new Map<string, SeededArtifact[]>();
    if (backing.artifacts?.length) {
      // Attach each artifact to the run that produced it: the first artifact of
      // a kind lands on the first run of the matching stage, the rest follow.
      const stageRuns = backing.runs.map((spec, index) => ({ spec, id: runIds[index]! }));
      for (const artifact of backing.artifacts) {
        const owner =
          stageRuns.find((entry) => artifactKindMatchesStage(artifact.kind, entry.spec.stage)) ??
          stageRuns.at(-1);
        if (!owner) continue;
        artifactsByRun.set(owner.id, [...(artifactsByRun.get(owner.id) ?? []), artifact]);
      }
    }

    const artifactIds: string[] = [];
    for (const [runId, specs] of artifactsByRun) {
      for (const spec of specs) {
        artifactIds.push(
          insertArtifact(tx, {
            runId,
            workItemId: workItem.id,
            spec,
            timestamp: new Date(now.getTime() - 60 * MINUTE_MS).toISOString(),
          }),
        );
      }
    }

    // Point the seeded messages that reference a run at the run that explains them.
    if (lastRunId) {
      const linked = tx
        .select()
        .from(conversations)
        .where(and(eq(conversations.workItemId, workItem.id), eq(conversations.role, 'AGENT')))
        .all();
      tx.update(conversations)
        .set({ runId: lastRunId })
        .where(and(eq(conversations.workItemId, workItem.id), eq(conversations.role, 'AGENT')))
        .run();
      for (const conversation of linked) {
        writeAudit(tx, {
          actorUserId: null,
          action: 'conversation.run_linked',
          subjectType: 'conversation',
          subjectId: conversation.id,
          detail: { workItemId: conversation.workItemId, runId: lastRunId },
        });
      }
    }

    if (backing.pr) {
      const repo = tx
        .select()
        .from(repositories)
        .where(and(eq(repositories.factoryId, workItem.factoryId), eq(repositories.name, backing.pr.repository)))
        .get();
      if (repo) {
        const prId = newId.pullRequest();
        const createdAt = new Date(now.getTime() - 70 * MINUTE_MS).toISOString();
        const mergedAt =
          backing.pr.status === 'MERGED' ? new Date(now.getTime() - 30 * MINUTE_MS).toISOString() : null;
        tx.insert(pullRequests)
          .values({
            id: prId,
            uid: uuid(),
            factoryId: workItem.factoryId,
            workItemId: workItem.id,
            runId: lastRunId,
            repositoryId: repo.id,
            number: 140 + demoBacking.indexOf(backing),
            title: backing.pr.title,
            body: '',
            branch: backing.pr.branch,
            baseBranch: 'main',
            status: backing.pr.status,
            authorType: 'AGENT',
            url: null,
            diff: '',
            additions: 0,
            deletions: 0,
            filesChanged: 0,
            checks: '[]',
            humanPushCount: 0,
            createdAt,
            firstReviewAt: null,
            mergedAt,
            closedAt: null,
          })
          .run();
        // A seeded PR is created at the status the demo advertises, so record
        // the transition that produced it: `opened` alone would leave a MERGED
        // PR with no row explaining the merge.
        writeAudit(tx, {
          actorUserId: null,
          action: 'pull_request.opened',
          subjectType: 'pull_request',
          subjectId: prId,
          detail: { workItemId: workItem.id },
        });
        if (backing.pr.status !== 'OPEN') {
          writeAudit(tx, {
            actorUserId: null,
            action: 'pull_request.status_changed',
            subjectType: 'pull_request',
            subjectId: prId,
            detail: { from: 'OPEN', to: backing.pr.status, seeded: true },
          });
        }
        tx.update(runs)
          .set({ pullRequestId: prId })
          .where(eq(runs.id, lastRunId!))
          .run();
        writeAudit(tx, {
          actorUserId: null,
          action: 'run.pull_request_linked',
          subjectType: 'run',
          subjectId: lastRunId!,
          detail: { pullRequestId: prId },
        });
      }
    }

    if (backing.specReview) {
      const reviewId = newId.specReview();
      tx.insert(specReviews)
        .values({
          id: reviewId,
          workItemId: workItem.id,
          runId: lastRunId,
          artifactId: artifactIds[0] ?? null,
          status: 'PENDING',
          requestedBy: requesterUserId,
          resolvedBy: null,
          comment: null,
          createdAt: new Date(now.getTime() - 55 * MINUTE_MS).toISOString(),
          resolvedAt: null,
        })
        .run();
      writeAudit(tx, {
        actorUserId: null,
        action: 'spec_review.created',
        subjectType: 'spec_review',
        subjectId: reviewId,
        detail: { status: 'PENDING', workItemId: workItem.id },
      });
    }

    if (backing.question) {
      const questionId = newId.question();
      tx.insert(questions)
        .values({
          id: questionId,
          workItemId: workItem.id,
          runId: lastRunId,
          agentId: agentIdFor(tx, workItem.factoryId, 'triage'),
          question: backing.question,
          status: 'PENDING',
          answer: null,
          answeredBy: null,
          createdAt: new Date(now.getTime() - 50 * MINUTE_MS).toISOString(),
          answeredAt: null,
        })
        .run();
      writeAudit(tx, {
        actorUserId: null,
        action: 'question.created',
        subjectType: 'question',
        subjectId: questionId,
        detail: { status: 'PENDING', workItemId: workItem.id },
      });
    }

    if (backing.attention && requesterUserId) {
      const attentionId = newId.attention();
      tx.insert(attentionItems)
        .values({
          id: attentionId,
          userId: requesterUserId,
          workItemId: workItem.id,
          runId: lastRunId,
          kind: backing.attention,
          status: 'OPEN',
          metadata: '{}',
          createdAt: new Date(now.getTime() - 45 * MINUTE_MS).toISOString(),
          resolvedAt: null,
        })
        .run();
      writeAudit(tx, {
        actorUserId: null,
        action: 'attention.created',
        subjectType: 'attention',
        subjectId: attentionId,
        detail: { kind: backing.attention, workItemId: workItem.id },
      });
    }
  }
}

function artifactKindMatchesStage(kind: ArtifactKind, stage: SeededRun['stage']): boolean {
  switch (kind) {
    case 'SPEC':
      return stage === 'SPEC';
    case 'FINDINGS':
      return stage === 'TRIAGE';
    case 'DIFF':
    case 'TEST_OUTPUT':
      return stage === 'IMPLEMENT';
    case 'REVIEW':
      return stage === 'REVIEW';
    default:
      return false;
  }
}
