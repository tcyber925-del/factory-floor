import { eq } from 'drizzle-orm';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId, uuid } from '../../src/core/ids';
import { createQuestion, createSpecReview } from '../../src/core/orchestrator/gates';
import { openLocalPr, updatePrStatus } from '../../src/core/pull-requests';
import { enqueueRun, finishRun } from '../../src/core/runs';
import { createWorkItem, transitionWorkItem } from '../../src/core/work-items';
import {
  benchmarkRuns,
  benchmarks,
  pullRequests,
  questions,
  repositories,
  specReviews,
  workItems,
} from '../../src/db/schema';
import { closeApp, loginAs, loginAsRealHuman, makeApp, type TestContext } from './helpers';

/**
 * PR-04 route enumeration: every route that calls a human-gate guard must
 * reject an agent key and a live-mode synthetic identity with the same
 * `not_authorized` answer, and must not mutate the row it guards.
 *
 * `GATES` is the exercised list. The inventory test scans `src` for guard
 * calls and asserts that the table's call-site set equals the scan, so
 * deleting a row or adding a call site fails the test. The scan is anchored
 * to this file and strips comments before counting.
 *
 * The benchmark route's real path includes `/factories/:uid`; the MCP tool
 * `complete_task` is not a REST route but is the same guard over the
 * JSON-RPC transport, so it is covered here too.
 */

const PAYMENTS = 'fac_demo_payments';
const FACTORY_UID = 'demo-payments';
const MCP_URL = '/api/v1/mcp/factory';

type Guard = 'assertCanApproveSpec' | 'assertCanMerge' | 'assertHumanActor';
type Transport = 'rest' | 'mcp';

interface InjectionResponse {
  statusCode: number;
  json: () => unknown;
}

interface PreparedGate {
  url: string;
  payload?: Record<string, unknown> | string;
  snapshot: () => unknown;
  /** Result once a real human at the minimum role is past the guard. */
  human: {
    status: number;
    code: string | null;
    message?: RegExp;
    /** Asserts the rows the route wrote, or kept unchanged, after the call. */
    effect?: () => void;
  };
}

interface GateCase {
  name: string;
  /** Source file that calls the guard; the inventory test compares this set. */
  source: string;
  guard: Guard;
  transport: Transport;
  prepare: (ctx: TestContext) => PreparedGate;
}

function makeItem(ctx: TestContext, title: string) {
  return createWorkItem(ctx.db, {
    factoryId: PAYMENTS,
    requesterUserId: 'usr_sam',
    title,
    prompt: 'Exercise the human-authority matrix without changing behavior.',
  });
}

function agentId(ctx: TestContext, agentType: string): string {
  const row = ctx.sqlite
    .prepare('select id from agents where factory_id=? and agent_type=? limit 1')
    .get(PAYMENTS, agentType) as { id: string } | undefined;
  if (!row) throw new Error(`no ${agentType} agent seeded`);
  return row.id;
}

function repoId(ctx: TestContext): string {
  const row = ctx.db
    .select()
    .from(repositories)
    .all()
    .find((repository) => repository.factoryId === PAYMENTS);
  if (!row) throw new Error('no repository seeded');
  return row.id;
}

/**
 * Every row a human gate can write: the work item, its spec reviews, its
 * questions, and its pull requests. Rejection tests compare the whole snapshot,
 * so a guard that runs after one of those writes is caught.
 */
function gateRowSnapshot(ctx: TestContext, workItemId: string) {
  return () => {
    const item = ctx.db.select().from(workItems).where(eq(workItems.id, workItemId)).get();
    return {
      workItem: item ? { stage: item.stage, status: item.status, checkpoint: item.checkpoint } : null,
      reviews: ctx.db
        .select()
        .from(specReviews)
        .where(eq(specReviews.workItemId, workItemId))
        .all()
        .map((review) => ({ id: review.id, status: review.status, comment: review.comment })),
      questions: ctx.db
        .select()
        .from(questions)
        .where(eq(questions.workItemId, workItemId))
        .all()
        .map((question) => ({ id: question.id, status: question.status, answer: question.answer })),
      pullRequests: ctx.db
        .select()
        .from(pullRequests)
        .where(eq(pullRequests.workItemId, workItemId))
        .all()
        .map((pr) => ({ id: pr.id, status: pr.status })),
    };
  };
}

/** Puts a work item at SPEC/WAITING_ON_HUMAN/SPEC_APPROVAL with a pending review. */
function itemAwaitingSpecApproval(ctx: TestContext, title: string) {
  const item = makeItem(ctx, title);
  transitionWorkItem(ctx.db, ctx.events, {
    workItemId: item.id,
    actorUserId: null,
    toStage: 'SPEC',
    reason: 'triage done',
  });
  const run = enqueueRun(ctx.db, ctx.events, {
    factoryId: PAYMENTS,
    workItemId: item.id,
    agentId: agentId(ctx, 'SPEC'),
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
  finishRun(ctx.db, ctx.events, run.id, {
    status: 'SUCCEEDED',
    advanceTo: 'SPEC',
    advanceToCheckpoint: 'SPEC_APPROVAL',
  });
  return item;
}

/** Puts a work item at SPEC/WAITING_ON_HUMAN/QUESTION with a pending question. */
function itemAwaitingAnswer(ctx: TestContext, title: string) {
  const item = makeItem(ctx, title);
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
  return item;
}

/**
 * Gives a work item a pull request, optionally after moving it on and
 * optionally merged. A merged PR lets the MCP human case prove the row exists
 * by completing the task instead of hitting the "no merged PR" conflict.
 */
function itemWithPullRequest(
  ctx: TestContext,
  title: string,
  options: { stage?: 'IMPLEMENT'; merged?: boolean } = {},
) {
  const item = makeItem(ctx, title);
  if (options.stage === 'IMPLEMENT') {
    for (const toStage of ['SPEC', 'IMPLEMENT'] as const) {
      transitionWorkItem(ctx.db, ctx.events, {
        workItemId: item.id,
        actorUserId: null,
        toStage,
        reason: toStage,
      });
    }
  }
  const pr = openLocalPr(ctx.db, ctx.events, {
    factoryId: PAYMENTS,
    workItemId: item.id,
    runId: null,
    repositoryId: repoId(ctx),
    title,
    branch: `factory/matrix-${item.uid}`,
    baseBranch: 'main',
  });
  if (options.merged) updatePrStatus(ctx.db, ctx.events, pr.id, 'MERGED');
  return item;
}

function mcpCompleteTask(itemUid: string): string {
  return JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'complete_task', arguments: { task_uid: itemUid } },
  });
}

const GATES: GateCase[] = [
  {
    name: 'POST /api/app/work-items/:uid/approve-spec',
    source: 'src/server/routes/work-items.ts',
    guard: 'assertCanApproveSpec',
    transport: 'rest',
    prepare: (ctx) => {
      const item = itemAwaitingSpecApproval(ctx, 'Matrix approve spec');
      return {
        url: `/api/app/work-items/${item.uid}/approve-spec`,
        snapshot: gateRowSnapshot(ctx, item.id),
        human: {
          status: 200,
          code: null,
          effect: () => {
            const review = ctx.db
              .select()
              .from(specReviews)
              .where(eq(specReviews.workItemId, item.id))
              .get();
            expect(review?.status).toBe('APPROVED');
            expect(
              ctx.db.select().from(workItems).where(eq(workItems.id, item.id)).get()?.stage,
            ).toBe('IMPLEMENT');
          },
        },
      };
    },
  },
  {
    name: 'POST /api/app/work-items/:uid/request-spec-changes',
    source: 'src/server/routes/work-items.ts',
    guard: 'assertCanApproveSpec',
    transport: 'rest',
    prepare: (ctx) => {
      const item = itemAwaitingSpecApproval(ctx, 'Matrix request changes');
      return {
        url: `/api/app/work-items/${item.uid}/request-spec-changes`,
        payload: { comment: 'Tighten the scope' },
        snapshot: gateRowSnapshot(ctx, item.id),
        human: {
          status: 200,
          code: null,
          effect: () => {
            const review = ctx.db
              .select()
              .from(specReviews)
              .where(eq(specReviews.workItemId, item.id))
              .get();
            expect(review?.status).toBe('CHANGES_REQUESTED');
            expect(
              ctx.db.select().from(workItems).where(eq(workItems.id, item.id)).get()?.stage,
            ).toBe('SPEC');
          },
        },
      };
    },
  },
  {
    name: 'POST /api/app/work-items/:uid/answer',
    source: 'src/server/routes/work-items.ts',
    guard: 'assertHumanActor',
    transport: 'rest',
    prepare: (ctx) => {
      const item = itemAwaitingAnswer(ctx, 'Matrix answer');
      return {
        url: `/api/app/work-items/${item.uid}/answer`,
        payload: { answer: 'eu-west-1' },
        snapshot: gateRowSnapshot(ctx, item.id),
        human: {
          status: 200,
          code: null,
          effect: () => {
            const question = ctx.db
              .select()
              .from(questions)
              .where(eq(questions.workItemId, item.id))
              .get();
            expect(question?.status).toBe('ANSWERED');
            expect(question?.answer).toBe('eu-west-1');
            expect(
              ctx.db.select().from(workItems).where(eq(workItems.id, item.id)).get()?.checkpoint,
            ).toBe('NONE');
          },
        },
      };
    },
  },
  {
    name: 'POST /api/app/work-items/:uid/cancel',
    source: 'src/server/routes/work-items.ts',
    guard: 'assertHumanActor',
    transport: 'rest',
    prepare: (ctx) => {
      const item = makeItem(ctx, 'Matrix cancel');
      return {
        url: `/api/app/work-items/${item.uid}/cancel`,
        snapshot: gateRowSnapshot(ctx, item.id),
        human: {
          status: 200,
          code: null,
          effect: () => {
            const row = ctx.db.select().from(workItems).where(eq(workItems.id, item.id)).get();
            expect(row?.stage).toBe('CANCELLED');
            expect(row?.status).toBe('CANCELLED');
          },
        },
      };
    },
  },
  {
    name: 'POST /api/app/work-items/:uid/merge',
    source: 'src/server/routes/work-items.ts',
    guard: 'assertCanMerge',
    transport: 'rest',
    prepare: (ctx) => {
      const item = itemWithPullRequest(ctx, 'Matrix merge', { stage: 'IMPLEMENT' });
      return {
        url: `/api/app/work-items/${item.uid}/merge`,
        snapshot: gateRowSnapshot(ctx, item.id),
        human: {
          status: 409,
          code: 'conflict',
          message: /Illegal stage transition/,
          effect: () => {
            const pr = ctx.db
              .select()
              .from(pullRequests)
              .where(eq(pullRequests.workItemId, item.id))
              .get();
            expect(pr?.status).toBe('DRAFT');
            expect(
              ctx.db.select().from(workItems).where(eq(workItems.id, item.id)).get()?.stage,
            ).toBe('IMPLEMENT');
          },
        },
      };
    },
  },
  {
    name: 'POST /api/v1/factory/:uid/tasks/:taskUid/cancel',
    source: 'src/server/routes/v1/tasks.ts',
    guard: 'assertHumanActor',
    transport: 'rest',
    prepare: (ctx) => {
      const item = makeItem(ctx, 'Matrix v1 cancel');
      return {
        url: `/api/v1/factory/${FACTORY_UID}/tasks/${item.uid}/cancel`,
        snapshot: gateRowSnapshot(ctx, item.id),
        human: {
          status: 200,
          code: null,
          effect: () => {
            const row = ctx.db.select().from(workItems).where(eq(workItems.id, item.id)).get();
            expect(row?.stage).toBe('CANCELLED');
            expect(row?.status).toBe('CANCELLED');
          },
        },
      };
    },
  },
  {
    name: 'POST /api/app/factories/:uid/benchmarks/:suiteUid/runs/:runUid/cancel',
    source: 'src/server/routes/benchmarks.ts',
    guard: 'assertHumanActor',
    transport: 'rest',
    prepare: (ctx) => {
      const benchmarkId = newId.benchmark();
      const benchmarkUid = uuid();
      ctx.db
        .insert(benchmarks)
        .values({
          id: benchmarkId,
          uid: benchmarkUid,
          factoryId: PAYMENTS,
          name: `Matrix benchmark ${benchmarkUid}`,
        })
        .run();
      const runId = newId.benchmarkRun();
      const runUid = uuid();
      ctx.db
        .insert(benchmarkRuns)
        .values({
          id: runId,
          uid: runUid,
          benchmarkId,
          status: 'RUNNING',
          startedAt: new Date().toISOString(),
        })
        .run();
      return {
        url: `/api/app/factories/${FACTORY_UID}/benchmarks/${benchmarkUid}/runs/${runUid}/cancel`,
        snapshot: () =>
          ctx.db.select().from(benchmarkRuns).where(eq(benchmarkRuns.id, runId)).get()?.status ??
          null,
        human: {
          status: 200,
          code: null,
          effect: () => {
            expect(
              ctx.db.select().from(benchmarkRuns).where(eq(benchmarkRuns.id, runId)).get()?.status,
            ).toBe('CANCELLED');
          },
        },
      };
    },
  },
  {
    name: 'MCP complete_task over POST /api/v1/mcp/factory',
    source: 'src/mcp/tools/tasks.ts',
    guard: 'assertHumanActor',
    transport: 'mcp',
    prepare: (ctx) => {
      const item = itemWithPullRequest(ctx, 'Matrix MCP complete', { merged: true });
      return {
        url: MCP_URL,
        payload: mcpCompleteTask(item.uid),
        snapshot: gateRowSnapshot(ctx, item.id),
        human: {
          status: 200,
          code: null,
          effect: () => {
            const row = ctx.db.select().from(workItems).where(eq(workItems.id, item.id)).get();
            expect(row?.stage).toBe('COMPLETE');
            expect(row?.status).toBe('COMPLETE');
          },
        },
      };
    },
  },
];

function restError(response: InjectionResponse): { code: string | null; message: string | null } {
  const body = response.json() as { error?: { code?: string; message?: string } };
  return { code: body.error?.code ?? null, message: body.error?.message ?? null };
}

interface McpBody {
  result?: {
    isError?: boolean;
    structuredContent?: { error?: { code?: string; message?: string } };
  };
}

function mcpResult(response: InjectionResponse): McpBody['result'] {
  return (response.json() as McpBody).result;
}

function mcpError(response: InjectionResponse): { code: string | null; message: string | null } {
  const error = mcpResult(response)?.structuredContent?.error;
  return { code: error?.code ?? null, message: error?.message ?? null };
}

function errorOf(
  gate: GateCase,
  response: InjectionResponse,
): { code: string | null; message: string | null } {
  return gate.transport === 'mcp' ? mcpError(response) : restError(response);
}

function injectGate(
  ctx: TestContext,
  gate: GateCase,
  prepared: PreparedGate,
  auth: { cookie?: string; bearer?: string } = {},
) {
  const headers: Record<string, string> = {};
  if (auth.cookie) headers.cookie = auth.cookie;
  if (auth.bearer) headers.authorization = `Bearer ${auth.bearer}`;
  if (gate.transport === 'mcp') {
    headers.accept = 'application/json, text/event-stream';
    headers['content-type'] = 'application/json';
  }
  return ctx.app.inject({
    method: 'POST',
    url: prepared.url,
    headers,
    payload: prepared.payload,
  });
}

async function agentKey(ctx: TestContext): Promise<string> {
  const cookie = await loginAs(ctx.app, 'ada@acme.dev');
  const response = await ctx.app.inject({
    method: 'POST',
    url: '/api/app/api-keys',
    headers: { cookie },
    payload: { name: 'human-authority-matrix', actorType: 'AGENT' },
  });
  expect(response.statusCode).toBe(201);
  return (response.json() as { key: string }).key;
}

function guardMessage(gate: GateCase, identity: 'agent' | 'synthetic'): RegExp {
  if (gate.guard === 'assertCanMerge') return /cannot merge pull requests/;
  if (gate.guard === 'assertCanApproveSpec') return /cannot approve specs/;
  return identity === 'agent' ? /An agent identity cannot/ : /A synthetic identity cannot/;
}

function expectRejected(
  gate: GateCase,
  response: InjectionResponse,
  identity: 'agent' | 'synthetic',
): void {
  if (gate.transport === 'mcp') {
    expect(response.statusCode).toBe(200);
    expect(mcpResult(response)?.isError).toBe(true);
  } else {
    expect(response.statusCode).toBe(403);
  }
  const error = errorOf(gate, response);
  expect(error.code).toBe('not_authorized');
  // The guard's own message proves the rejection came from the human gate and
  // not from the factory-role check that runs before it.
  expect(error.message).toMatch(guardMessage(gate, identity));
}

function expectHumanPastGuard(
  gate: GateCase,
  prepared: PreparedGate,
  response: InjectionResponse,
): void {
  expect(response.statusCode).toBe(prepared.human.status);
  if (prepared.human.code === null) {
    if (gate.transport === 'mcp') expect(mcpResult(response)?.isError).toBeFalsy();
    prepared.human.effect?.();
    return;
  }
  const error = errorOf(gate, response);
  expect(error.code).toBe(prepared.human.code);
  expect(error.code).not.toBe('not_authorized');
  if (prepared.human.message) expect(error.message).toMatch(prepared.human.message);
  prepared.human.effect?.();
}

let demo: TestContext;
let live: TestContext;

beforeAll(async () => {
  demo = await makeApp();
  live = await makeApp({ demoMode: false, liveMode: true });
});

afterAll(async () => {
  await closeApp(demo);
  await closeApp(live);
});

for (const [mode, ctx] of [
  ['demo', () => demo],
  ['live', () => live],
] as const) {
  describe(`human-authority matrix: agent API keys (${mode} mode)`, () => {
    for (const gate of GATES) {
      it(`${gate.name} rejects an agent key and mutates nothing`, async () => {
        const prepared = gate.prepare(ctx());
        const before = prepared.snapshot();
        const response = await injectGate(ctx(), gate, prepared, {
          bearer: await agentKey(ctx()),
        });
        expectRejected(gate, response, 'agent');
        expect(prepared.snapshot()).toEqual(before);
      });
    }
  });
}

describe('human-authority matrix: live-mode synthetic identities', () => {
  for (const gate of GATES) {
    it(`${gate.name} rejects a synthetic identity and mutates nothing`, async () => {
      const prepared = gate.prepare(live);
      const before = prepared.snapshot();
      const response = await injectGate(live, gate, prepared, {
        cookie: await loginAs(live.app, 'sam@acme.dev'),
      });
      expectRejected(gate, response, 'synthetic');
      expect(prepared.snapshot()).toEqual(before);
    });
  }
});

describe('human-authority matrix: unauthenticated requests', () => {
  for (const gate of GATES) {
    it(`${gate.name} requires authentication`, async () => {
      const prepared = gate.prepare(demo);
      const before = prepared.snapshot();
      const response = await injectGate(demo, gate, prepared);
      expect(response.statusCode).toBe(401);
      expect(restError(response).code).toBe('authentication_required');
      expect(prepared.snapshot()).toEqual(before);
    });
  }
});

describe('human-authority matrix: a real human at the minimum role', () => {
  for (const gate of GATES) {
    it(`${gate.name} passes the guard and runs the route`, async () => {
      const prepared = gate.prepare(live);
      const response = await injectGate(live, gate, prepared, {
        cookie: await loginAsRealHuman(live, { role: 'FACTORY_USER' }),
      });
      expectHumanPastGuard(gate, prepared, response);
    });
  }
});

describe('human-authority matrix: a real human below the minimum role', () => {
  for (const gate of GATES) {
    it(`${gate.name} rejects a VIEWER at the factory-role check`, async () => {
      const prepared = gate.prepare(live);
      const before = prepared.snapshot();
      const response = await injectGate(live, gate, prepared, {
        cookie: await loginAsRealHuman(live, { role: 'VIEWER' }),
      });
      if (gate.transport === 'mcp') {
        expect(response.statusCode).toBe(200);
        expect(mcpResult(response)?.isError).toBe(true);
      } else {
        expect(response.statusCode).toBe(403);
      }
      const error = errorOf(gate, response);
      expect(error.code).toBe('not_authorized');
      expect(error.message).toMatch(/You do not have access to this factory/);
      expect(prepared.snapshot()).toEqual(before);
    });
  }
});

const GUARDS: Guard[] = ['assertCanApproveSpec', 'assertCanMerge', 'assertHumanActor'];
const SRC_DIR = fileURLToPath(new URL('../../src', import.meta.url));

/**
 * A lexical approximation: removes block and line comments so a commented-out
 * guard call cannot inflate the count. It does not parse strings, which is
 * acceptable because no string in `src` contains a guard call.
 */
function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function guardCallSites(): Record<string, Partial<Record<Guard, number>>> {
  const found: Record<string, Partial<Record<Guard, number>>> = {};
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(path);
        continue;
      }
      const rel = `src/${relative(SRC_DIR, path).split(sep).join('/')}`;
      if (!entry.name.endsWith('.ts') || rel.endsWith('core/rbac.ts')) continue;
      const source = stripComments(readFileSync(path, 'utf8'));
      for (const guard of GUARDS) {
        const count = source.match(new RegExp(`\\b${guard}\\(`, 'g'))?.length ?? 0;
        if (count > 0) found[rel] = { ...found[rel], [guard]: count };
      }
    }
  };
  walk(SRC_DIR);
  return found;
}

function exercisedGateCallSites(): Record<string, Partial<Record<Guard, number>>> {
  const found: Record<string, Partial<Record<Guard, number>>> = {};
  for (const gate of GATES) {
    const current = found[gate.source] ?? {};
    found[gate.source] = { ...current, [gate.guard]: (current[gate.guard] ?? 0) + 1 };
  }
  return found;
}

describe('human-authority matrix: the exercised gate table', () => {
  it('matches the guard call sites in src', () => {
    expect(exercisedGateCallSites()).toEqual(guardCallSites());
  });
});
