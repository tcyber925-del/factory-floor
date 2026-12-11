import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { and, eq } from 'drizzle-orm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { finishRun } from '../../src/core/runs';
import { createScorer } from '../../src/core/scorers';
import {
  agents,
  auditLog,
  factories,
  pullRequests,
  repositories,
  selfImprovementProposals,
  users,
  workItems,
} from '../../src/db/schema';
import { closeApp, loginAs, loginAsRealHuman, makeApp, type TestContext } from './helpers';

const FACTORY_UID = 'demo-payments';
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const apps: TestContext[] = [];

afterEach(async () => {
  vi.unstubAllGlobals();
  while (apps.length) {
    const ctx = apps.pop();
    if (ctx) await closeApp(ctx);
  }
});

const LABELS = [
  { value: 'poor', description: '', score: 0 },
  { value: 'good', description: '', score: 1 },
];

function factoryFor(ctx: TestContext) {
  const factory = ctx.db.select().from(factories).where(eq(factories.uid, FACTORY_UID)).get();
  if (!factory) throw new Error('seed is missing the demo factory');
  return factory;
}

function seedFailures(
  ctx: TestContext,
  count: number,
  metadata = '{}',
  options: { scorer?: ReturnType<typeof createScorer>; at?: string } = {},
) {
  const factory = factoryFor(ctx);
  const agent = ctx.db
    .select()
    .from(agents)
    .where(and(eq(agents.factoryId, factory.id), eq(agents.name, 'implementer')))
    .get();
  const item = ctx.db.select().from(workItems).where(eq(workItems.factoryId, factory.id)).get();
  if (!agent || !item) throw new Error('seed is missing an implementer or work item');
  const scorer =
    options.scorer ??
    createScorer(ctx.db, {
      factoryId: factory.id,
      name: `Quality ${randomUUID().slice(0, 8)}`,
      labels: LABELS,
      passingScore: 0.5,
      samplingRate: 100,
      agentNames: ['implementer'],
      selfImprovement: true,
    });
  const now = options.at ?? new Date().toISOString();
  for (let index = 0; index < count; index += 1) {
    const runId = `run_${randomUUID()}`;
    ctx.sqlite
      .prepare(
        `insert into runs (id,uid,factory_id,work_item_id,agent_id,title,prompt,stage,status,
           source,harness,model,cost_cents,queued_at,finished_at,created_at,updated_at,metadata)
         values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        runId,
        randomUUID(),
        factory.id,
        item.id,
        agent.id,
        'Failing run',
        'no-op',
        'IMPLEMENT',
        'SUCCEEDED',
        'MANUAL',
        'demo',
        'gpt-5',
        0,
        now,
        now,
        now,
        now,
        metadata,
      );
    ctx.sqlite
      .prepare(
        `insert into scorer_results (id,scorer_id,run_id,classification,score,passing,reasoning,created_at)
         values (?,?,?,?,?,?,?,?)`,
      )
      .run(
        `scr_${randomUUID()}`,
        scorer.id,
        runId,
        'poor',
        0,
        0,
        'Completed run: no test output; no diff artifact.',
        now,
      );
  }
  return scorer;
}

function url(suffix = ''): string {
  return `/api/app/factories/${FACTORY_UID}/self-improvement${suffix}`;
}

async function getGroups(ctx: TestContext, cookie: string) {
  const response = await ctx.app.inject({ method: 'GET', url: url(), headers: { cookie } });
  expect(response.statusCode).toBe(200);
  return response.json() as {
    threshold: number;
    proposals: unknown[];
    groups: Array<{
      groupKey: string;
      scorerUid: string;
      count: number;
      eligible: boolean;
      proposedUid: string | null;
    }>;
  };
}

/**
 * The seed ships failing scorer results of its own, so every assertion has to
 * name the group this test created rather than assume the factory is empty.
 */
type GroupsResponse = Awaited<ReturnType<typeof getGroups>>;

function groupFor(groups: GroupsResponse, scorerUid: string) {
  const group = groups.groups.find((row) => row.scorerUid === scorerUid);
  if (!group) throw new Error(`no group for scorer ${scorerUid}`);
  return group;
}

function proposalCount(ctx: TestContext, groupKey?: string): number {
  const rows =
    groupKey === undefined
      ? ctx.db.select().from(selfImprovementProposals).all()
      : ctx.db
          .select()
          .from(selfImprovementProposals)
          .where(eq(selfImprovementProposals.groupKey, groupKey))
          .all();
  return rows.length;
}

function finishTriggerRun(ctx: TestContext): string {
  const factory = factoryFor(ctx);
  const agent = ctx.db
    .select()
    .from(agents)
    .where(and(eq(agents.factoryId, factory.id), eq(agents.name, 'implementer')))
    .get()!;
  const item = ctx.db.select().from(workItems).where(eq(workItems.factoryId, factory.id)).get()!;
  const runId = `run_${randomUUID()}`;
  const now = new Date().toISOString();
  ctx.sqlite
    .prepare(
      `insert into runs (id,uid,factory_id,work_item_id,agent_id,title,prompt,stage,status,
         source,harness,model,cost_cents,queued_at,finished_at,created_at,updated_at,metadata)
       values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      runId,
      randomUUID(),
      factory.id,
      item.id,
      agent.id,
      'Trigger',
      'no-op',
      'IMPLEMENT',
      'INPROGRESS',
      'MANUAL',
      'demo',
      'gpt-5',
      0,
      now,
      null,
      now,
      now,
      '{}',
    );
  finishRun(ctx.db, ctx.events, runId, { status: 'SUCCEEDED' });
  return runId;
}

describe('self-improvement API', () => {
  it('requires authentication', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const response = await ctx.app.inject({ method: 'GET', url: url() });
    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe('authentication_required');
  });

  it('returns 404 for an unknown factory', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');
    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/app/factories/nope/self-improvement',
      headers: { cookie },
    });
    expect(response.statusCode).toBe(404);
    expect(response.json().error.code).toBe('resource_not_found');
  });

  it('lets a viewer list but not create a proposal', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const scorer = seedFailures(ctx, 3);
    const cookie = await loginAs(ctx.app, 'vic@acme.dev');
    const groups = await getGroups(ctx, cookie);
    expect(groups.threshold).toBe(3);
    const group = groupFor(groups, scorer.uid);
    expect(group.count).toBe(3);
    expect(group.eligible).toBe(true);

    const response = await ctx.app.inject({
      method: 'POST',
      url: url('/proposals'),
      headers: { cookie },
      payload: { groupKey: group.groupKey },
    });
    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe('not_authorized');
  });

  it('creates one proposal for an eligible group and audits the user', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const scorer = seedFailures(ctx, 3);
    const cookie = await loginAs(ctx.app, 'sam@acme.dev');
    const groups = await getGroups(ctx, cookie);
    const group = groupFor(groups, scorer.uid);

    const response = await ctx.app.inject({
      method: 'POST',
      url: url('/proposals'),
      headers: { cookie },
      payload: { groupKey: group.groupKey },
    });
    expect(response.statusCode).toBe(201);
    const proposal = response.json().proposal as {
      id: string;
      uid: string;
      status: string;
      summary: string;
      groupKey: string;
      pullRequestId: string | null;
      pullRequest: { status: string; branch: string; baseBranch: string } | null;
    };
    expect(proposal.status).toBe('OPEN');
    expect(proposal.uid).toMatch(UUID_V4);
    expect(proposal.summary).toContain('Suggestion for human review (not applied)');
    expect(proposal.groupKey).toBe(group.groupKey);
    expect(proposal.pullRequestId).not.toBeNull();
    expect(proposal.pullRequest?.status).toBe('DRAFT');
    expect(proposal.pullRequest?.baseBranch).toBe('main');
    expect(proposal.pullRequest?.branch).toMatch(/^self-improvement\//);

    const sam = ctx.db.select().from(users).where(eq(users.email, 'sam@acme.dev')).get()!;
    const audit = ctx.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'self_improvement.proposal_created'))
      .all();
    expect(audit).toHaveLength(1);
    expect(audit[0]?.actorUserId).toBe(sam.id);
    expect(audit[0]?.subjectId).toBe(proposal.id);

    const again = await ctx.app.inject({
      method: 'POST',
      url: url('/proposals'),
      headers: { cookie },
      payload: { groupKey: group.groupKey },
    });
    expect(again.statusCode).toBe(409);
    expect(again.json().error.code).toBe('conflict');
  });

  it('creates a proposal when a terminal run finishes and a group is eligible', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const scorer = seedFailures(ctx, 3);
    const cookie = await loginAs(ctx.app, 'sam@acme.dev');
    const group = groupFor(await getGroups(ctx, cookie), scorer.uid);
    const before = proposalCount(ctx);
    finishTriggerRun(ctx);

    // Proposal generation is async now (it may await a live forge), so the
    // listener returns before the row lands.
    await vi.waitFor(() => {
      const proposals = ctx.db
        .select()
        .from(selfImprovementProposals)
        .where(eq(selfImprovementProposals.groupKey, group.groupKey))
        .all();
      expect(proposals).toHaveLength(1);
    });
    const proposals = ctx.db
      .select()
      .from(selfImprovementProposals)
      .where(eq(selfImprovementProposals.groupKey, group.groupKey))
      .all();
    expect(proposals[0]?.status).toBe('OPEN');
    expect(proposalCount(ctx)).toBeGreaterThan(before);
  });

  it('waits for live sampling before it proposes', async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        await gate;
        return new Response(
          JSON.stringify({
            choices: [
              {
                  message: {
                    // Same pattern as the seeded failures, so the live verdict
                    // lands in the same group and tips it over the threshold.
                    content: JSON.stringify({
                      classification: 'poor',
                      reasoning: 'Completed run: no test output; no diff artifact.',
                    }),
                  },
                },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }),
    );
    const ctx = await makeApp({ liveMode: true, env: { OPENAI_API_KEY: 'sk-test' } });
    apps.push(ctx);
    const factory = factoryFor(ctx);
    const scorer = seedFailures(ctx, 2, '{}', {
      scorer: createScorer(ctx.db, {
        factoryId: factory.id,
        name: `Quality ${randomUUID().slice(0, 8)}`,
        labels: LABELS,
        passingScore: 0.5,
        samplingRate: 100,
        agentNames: ['implementer'],
        selfImprovement: true,
        model: 'judge-model',
        instructions: 'Grade strictly against the labels.',
      }),
    });
    const cookie = await loginAs(ctx.app, 'sam@acme.dev');
    const group = groupFor(await getGroups(ctx, cookie), scorer.uid);
    const before = proposalCount(ctx, group.groupKey);

    finishTriggerRun(ctx);
    // The provider has not answered, so the third failing result does not exist
    // yet. Proposing now would miss it — the ordering this test pins down.
    expect(proposalCount(ctx, group.groupKey)).toBe(before);

    release?.();
    await vi.waitFor(() => expect(proposalCount(ctx, group.groupKey)).toBe(before + 1));
  });

  it('marks the proposal MERGED when its pull request is merged', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const scorer = seedFailures(ctx, 3, '{}', {
      at: new Date(Date.now() - 60_000).toISOString(),
    });
    const cookie = await loginAsRealHuman(ctx);
    const groups = await getGroups(ctx, cookie);
    const group = groupFor(groups, scorer.uid);
    const created = await ctx.app.inject({
      method: 'POST',
      url: url('/proposals'),
      headers: { cookie },
      payload: { groupKey: group.groupKey },
    });
    expect(created.statusCode).toBe(201);
    const proposal = created.json().proposal as {
      id: string;
      pullRequestId: string | null;
      pullRequest: { branch: string } | null;
    };
    expect(proposal.pullRequestId).not.toBeNull();
    const pr = ctx.db
      .select()
      .from(pullRequests)
      .where(eq(pullRequests.id, proposal.pullRequestId!))
      .get()!;
    const item = ctx.db.select().from(workItems).where(eq(workItems.id, pr.workItemId)).get()!;

    const merge = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/work-items/${item.uid}/merge`,
      headers: { cookie },
    });
    expect(merge.statusCode).toBe(200);

    const merged = ctx.db
      .select()
      .from(selfImprovementProposals)
      .where(eq(selfImprovementProposals.id, proposal.id))
      .get()!;
    expect(merged.status).toBe('MERGED');

    const listed = await ctx.app.inject({
      method: 'GET',
      url: url('?status=MERGED'),
      headers: { cookie },
    });
    expect(listed.statusCode).toBe(200);
    const ids = (listed.json().proposals as Array<{ id: string }>).map((row) => row.id);
    expect(ids).toContain(proposal.id);

    const afterMerge = await getGroups(ctx, cookie);
    expect(afterMerge.groups.find((row) => row.scorerUid === scorer.uid)).toBeUndefined();

    const afterMergeCount = proposalCount(ctx, group.groupKey);
    finishTriggerRun(ctx);
    expect(proposalCount(ctx, group.groupKey)).toBe(afterMergeCount);

    seedFailures(ctx, 3, '{}', {
      scorer,
      at: new Date(Date.now() + 60_000).toISOString(),
    });
    const afterNewFailures = await getGroups(ctx, cookie);
    const reopened = groupFor(afterNewFailures, scorer.uid);
    expect(reopened.count).toBe(3);
    expect(reopened.proposedUid).toBeNull();
    const again = await ctx.app.inject({
      method: 'POST',
      url: url('/proposals'),
      headers: { cookie },
      payload: { groupKey: reopened.groupKey },
    });
    expect(again.statusCode).toBe(201);
    const next = again.json().proposal as {
      id: string;
      pullRequest: { branch: string } | null;
    };
    expect(next.id).not.toBe(proposal.id);
    expect(next.pullRequest?.branch).not.toBe(proposal.pullRequest?.branch);
  });

  it('rejects a group below the threshold', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const scorer = seedFailures(ctx, 2);
    const cookie = await loginAs(ctx.app, 'sam@acme.dev');
    const groups = await getGroups(ctx, cookie);
    const group = groupFor(groups, scorer.uid);
    expect(group.eligible).toBe(false);

    const before = proposalCount(ctx);
    const response = await ctx.app.inject({
      method: 'POST',
      url: url('/proposals'),
      headers: { cookie },
      payload: { groupKey: group.groupKey },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('invalid_request');
    expect(proposalCount(ctx)).toBe(before);
  });

  it('lists proposals by status and validates the status filter', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const factory = factoryFor(ctx);
    const now = new Date().toISOString();
    for (const [index, status] of ['OPEN', 'MERGED', 'CLOSED'].entries()) {
      ctx.db
        .insert(selfImprovementProposals)
        .values({
          id: `sip_test_${index}`,
          uid: randomUUID(),
          factoryId: factory.id,
          status,
          summary: `${status} proposal`,
          analysisModel: 'demo-analyzer',
          runId: null,
          pullRequestId: null,
          createdAt: now,
          groupKey: `group_${index}`,
        })
        .run();
    }
    const cookie = await loginAs(ctx.app, 'vic@acme.dev');

    const merged = await ctx.app.inject({
      method: 'GET',
      url: url('?status=MERGED'),
      headers: { cookie },
    });
    expect(merged.statusCode).toBe(200);
    const mergedIds = (merged.json().proposals as Array<{ id: string }>).map((row) => row.id);
    expect(mergedIds.filter((id) => id.startsWith('sip_test_'))).toEqual(['sip_test_1']);

    const all = await ctx.app.inject({ method: 'GET', url: url(), headers: { cookie } });
    const allIds = (all.json().proposals as Array<{ id: string }>).map((row) => row.id);
    expect(allIds.filter((id) => id.startsWith('sip_test_'))).toHaveLength(3);

    const invalid = await ctx.app.inject({
      method: 'GET',
      url: url('?status=NOPE'),
      headers: { cookie },
    });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json().error.code).toBe('invalid_request');
  });

  it('reports an unavailable repository instead of claiming a PR was created', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const scorer = seedFailures(ctx, 3);
    const factory = factoryFor(ctx);
    const repository = ctx.db
      .select()
      .from(repositories)
      .where(and(eq(repositories.factoryId, factory.id), eq(repositories.isPrimary, true)))
      .get();
    if (!repository) throw new Error('seed is missing a primary repository');
    ctx.sqlite
      .prepare('update repositories set local_path=? where id=?')
      .run(join(ctx.dataDir, 'repos', 'missing'), repository.id);

    const cookie = await loginAs(ctx.app, 'sam@acme.dev');
    const groups = await getGroups(ctx, cookie);
    const before = proposalCount(ctx);
    const response = await ctx.app.inject({
      method: 'POST',
      url: url('/proposals'),
      headers: { cookie },
      payload: { groupKey: groupFor(groups, scorer.uid).groupKey },
    });
    expect(response.statusCode).toBe(409);
    expect(response.json().error.code).toBe('resource_unavailable');
    expect(response.json().error.details).toMatchObject({ reason: 'repository_unavailable' });
    expect(proposalCount(ctx)).toBe(before);
  });

  it('returns 404 for a group key that does not exist', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'sam@acme.dev');
    const response = await ctx.app.inject({
      method: 'POST',
      url: url('/proposals'),
      headers: { cookie },
      payload: { groupKey: 'missing-group' },
    });
    expect(response.statusCode).toBe(404);
    expect(response.json().error.code).toBe('resource_not_found');
  });
});
