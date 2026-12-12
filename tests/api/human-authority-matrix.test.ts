import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId, uuid } from '../../src/core/ids';
import { createWorkItem } from '../../src/core/work-items';
import { benchmarkRuns, benchmarks, workItems } from '../../src/db/schema';
import { closeApp, loginAs, loginAsRealHuman, makeApp, type TestContext } from './helpers';

/**
 * PR-04 route enumeration: every route that calls a human-gate guard must
 * reject an agent key and a live-mode synthetic identity with the same
 * `not_authorized` answer, and must not mutate the row it guards.
 *
 * The route list is derived from the source, not from a hand-written list:
 *
 *   grep -rn "assertCanApproveSpec\|assertCanMerge\|assertHumanActor" src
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
  human: { status: number; code: string | null };
}

interface GateCase {
  name: string;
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

function workItemSnapshot(ctx: TestContext, id: string) {
  return () => {
    const row = ctx.db.select().from(workItems).where(eq(workItems.id, id)).get();
    return row ? { stage: row.stage, status: row.status, checkpoint: row.checkpoint } : null;
  };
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
    guard: 'assertCanApproveSpec',
    transport: 'rest',
    prepare: (ctx) => {
      const item = makeItem(ctx, 'Matrix approve spec');
      return {
        url: `/api/app/work-items/${item.uid}/approve-spec`,
        snapshot: workItemSnapshot(ctx, item.id),
        human: { status: 409, code: 'conflict' },
      };
    },
  },
  {
    name: 'POST /api/app/work-items/:uid/request-spec-changes',
    guard: 'assertCanApproveSpec',
    transport: 'rest',
    prepare: (ctx) => {
      const item = makeItem(ctx, 'Matrix request changes');
      return {
        url: `/api/app/work-items/${item.uid}/request-spec-changes`,
        payload: { comment: 'Tighten the scope' },
        snapshot: workItemSnapshot(ctx, item.id),
        human: { status: 409, code: 'conflict' },
      };
    },
  },
  {
    name: 'POST /api/app/work-items/:uid/answer',
    guard: 'assertHumanActor',
    transport: 'rest',
    prepare: (ctx) => {
      const item = makeItem(ctx, 'Matrix answer');
      return {
        url: `/api/app/work-items/${item.uid}/answer`,
        payload: { answer: 'eu-west-1' },
        snapshot: workItemSnapshot(ctx, item.id),
        human: { status: 409, code: 'conflict' },
      };
    },
  },
  {
    name: 'POST /api/app/work-items/:uid/cancel',
    guard: 'assertHumanActor',
    transport: 'rest',
    prepare: (ctx) => {
      const item = makeItem(ctx, 'Matrix cancel');
      return {
        url: `/api/app/work-items/${item.uid}/cancel`,
        snapshot: workItemSnapshot(ctx, item.id),
        human: { status: 200, code: null },
      };
    },
  },
  {
    name: 'POST /api/app/work-items/:uid/merge',
    guard: 'assertCanMerge',
    transport: 'rest',
    prepare: (ctx) => {
      const item = makeItem(ctx, 'Matrix merge');
      return {
        url: `/api/app/work-items/${item.uid}/merge`,
        snapshot: workItemSnapshot(ctx, item.id),
        human: { status: 409, code: 'conflict' },
      };
    },
  },
  {
    name: 'POST /api/v1/factory/:uid/tasks/:taskUid/cancel',
    guard: 'assertHumanActor',
    transport: 'rest',
    prepare: (ctx) => {
      const item = makeItem(ctx, 'Matrix v1 cancel');
      return {
        url: `/api/v1/factory/${FACTORY_UID}/tasks/${item.uid}/cancel`,
        snapshot: workItemSnapshot(ctx, item.id),
        human: { status: 200, code: null },
      };
    },
  },
  {
    name: 'POST /api/app/factories/:uid/benchmarks/:suiteUid/runs/:runUid/cancel',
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
        human: { status: 200, code: null },
      };
    },
  },
  {
    name: 'MCP complete_task over POST /api/v1/mcp/factory',
    guard: 'assertHumanActor',
    transport: 'mcp',
    prepare: (ctx) => {
      const item = makeItem(ctx, 'Matrix MCP complete');
      return {
        url: MCP_URL,
        payload: mcpCompleteTask(item.uid),
        snapshot: workItemSnapshot(ctx, item.id),
        human: { status: 200, code: 'conflict' },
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
  const error = errorOf(gate, response);
  expect(error.code).toBe(prepared.human.code);
  expect(error.code).not.toBe('not_authorized');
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

describe('human-authority matrix: agent API keys', () => {
  for (const gate of GATES) {
    it(`${gate.name} rejects an agent key and mutates nothing`, async () => {
      const prepared = gate.prepare(demo);
      const before = prepared.snapshot();
      const response = await injectGate(demo, gate, prepared, {
        bearer: await agentKey(demo),
      });
      expectRejected(gate, response, 'agent');
      expect(prepared.snapshot()).toEqual(before);
    });
  }
});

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
      const response = await injectGate(demo, gate, prepared);
      expect(response.statusCode).toBe(401);
      expect(restError(response).code).toBe('authentication_required');
    });
  }
});

describe('human-authority matrix: a real human at the minimum role', () => {
  for (const gate of GATES) {
    it(`${gate.name} passes the guard to the route's own validation`, async () => {
      const prepared = gate.prepare(live);
      const response = await injectGate(live, gate, prepared, {
        cookie: await loginAsRealHuman(live, { role: 'FACTORY_USER' }),
      });
      expectHumanPastGuard(gate, prepared, response);
    });
  }
});
