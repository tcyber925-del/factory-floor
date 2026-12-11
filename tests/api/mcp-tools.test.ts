import { execFileSync } from 'node:child_process';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { createApiKey } from '../../src/core/auth';
import { demoFactoryIds } from '../../src/core/seed';
import { uuid } from '../../src/core/ids';
import {
  auditLog,
  factories,
  integrations,
  pullRequests,
  repositories,
  teams,
  teamMemberships,
  users,
  workItems,
} from '../../src/db/schema';
import { closeApp, loginAs, loginAsRealHuman, makeApp, type TestContext } from './helpers';

const EXPECTED_TOOLS = [
  'complete_task',
  'create_factory',
  'create_team',
  'get_connection_status',
  'get_conversation',
  'get_factory_file_schema',
  'get_task',
  'get_team_funding_status',
  'join_team',
  'list_factories',
  'list_forge_repositories',
  'list_notification_routes',
  'list_tasks',
  'list_teams',
  'list_tracker_scopes',
  'message_foreman',
  'search_task',
  'send_task',
  'start_connection',
  'validate_factory_files',
].sort();

const DEMO_TASK_WITH_OPEN_PR = 'a1b2c3d4-0001-4000-8000-000000000001';
const DEMO_COMPLETE_TASK = 'a1b2c3d4-0003-4000-8000-000000000003';
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const apps: TestContext[] = [];

afterEach(async () => {
  while (apps.length) {
    const ctx = apps.pop();
    if (ctx) await closeApp(ctx);
  }
});

async function setup(): Promise<TestContext> {
  const ctx = await makeApp();
  apps.push(ctx);
  return ctx;
}

async function mintKey(ctx: TestContext, email: string): Promise<string> {
  return mintKeyForCookie(ctx, await loginAs(ctx.app, email));
}

async function mintKeyForRealHuman(ctx: TestContext): Promise<string> {
  return mintKeyForCookie(ctx, await loginAsRealHuman(ctx));
}

async function mintKeyForCookie(ctx: TestContext, cookie: string): Promise<string> {
  const response = await ctx.app.inject({
    method: 'POST',
    url: '/api/app/api-keys',
    headers: { cookie },
    payload: { name: 'mcp-tools-test' },
  });
  expect(response.statusCode).toBe(201);
  return (response.json() as { key: string }).key;
}

interface ToolResult {
  isError?: boolean;
  structuredContent: Record<string, unknown> & {
    error?: { code: string; message: string };
  };
  content: Array<{ type: string; text: string }>;
}

async function callTool(
  ctx: TestContext,
  key: string,
  name: string,
  args: Record<string, unknown> = {},
): Promise<ToolResult> {
  const response = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/mcp/factory',
    headers: {
      authorization: `Bearer ${key}`,
      accept: 'application/json, text/event-stream',
      'content-type': 'application/json',
    },
    payload: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args },
    }),
  });
  expect(response.statusCode).toBe(200);
  const body = response.json() as { result: ToolResult };
  return body.result;
}

function insertSoloFactory(ctx: TestContext): { key: string; taskUid: string; factoryUid: string } {
  const now = new Date().toISOString();
  const factoryUid = uuid();
  const taskUid = uuid();
  ctx.db
    .insert(teams)
    .values({ id: 'team_solo', name: 'Solo Team', slug: 'solo-team', createdAt: now })
    .run();
  ctx.db
    .insert(users)
    .values({
      id: 'usr_solo',
      name: 'Solo User',
      email: 'solo@example.com',
      passwordHash: 'unused',
      avatarColor: '#000000',
      isSynthetic: true,
      createdAt: now,
    })
    .run();
  ctx.db
    .insert(teamMemberships)
    .values({ teamId: 'team_solo', userId: 'usr_solo', role: 'FACTORY_USER' })
    .run();
  ctx.db
    .insert(factories)
    .values({
      id: 'fac_solo',
      uid: factoryUid,
      teamId: 'team_solo',
      name: 'Solo Factory',
      alias: 'solo',
      createdAt: now,
      updatedAt: now,
    })
    .run();
  ctx.db
    .insert(workItems)
    .values({
      id: 'wi_solo',
      uid: taskUid,
      factoryId: 'fac_solo',
      title: 'Solo secret task',
      prompt: 'This task belongs to another tenant.',
      stage: 'TRIAGE',
      status: 'ACTIVE',
      createdAt: now,
      updatedAt: now,
    })
    .run();
  return { key: createApiKey(ctx.db, 'usr_solo', 'solo-key').key, taskUid, factoryUid };
}

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function seededRepo(ctx: TestContext, name: string): string {
  const row = ctx.db
    .select()
    .from(repositories)
    .where(eq(repositories.name, name))
    .all()
    .find((repo) => repo.factoryId === demoFactoryIds.payments);
  if (!row?.localPath) throw new Error(`seeded repository ${name} has no local path`);
  return row.localPath;
}

describe('MCP tool surface', () => {
  it('lists exactly the twenty tools in the spec table', async () => {
    const ctx = await setup();
    const key = await mintKey(ctx, 'lin@acme.dev');

    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mcp/factory',
      headers: {
        authorization: `Bearer ${key}`,
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json',
      },
      payload: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    });

    expect(response.statusCode).toBe(200);
    const result = (response.json() as { result: { tools: Array<{ name: string }> } }).result;
    expect(result.tools.map((tool) => tool.name).sort()).toEqual(EXPECTED_TOOLS);
  });

  it('returns structuredContent that matches the text block', async () => {
    const ctx = await setup();
    const key = await mintKey(ctx, 'lin@acme.dev');

    const result = await callTool(ctx, key, 'list_tasks', { factory_uid: 'demo-payments' });

    expect(result.isError).toBeUndefined();
    expect(JSON.parse(result.content[0]!.text)).toEqual(result.structuredContent);
  });
});

describe('MCP task tools', () => {
  it('hides a task in a factory the caller cannot see', async () => {
    const ctx = await setup();
    const solo = insertSoloFactory(ctx);
    const acmeKey = await mintKey(ctx, 'lin@acme.dev');

    const result = await callTool(ctx, acmeKey, 'get_task', { task_uid: solo.taskUid });

    expect(result.isError).toBe(true);
    expect(result.structuredContent.error?.code).toBe('resource_not_found');

    const inverse = await callTool(ctx, solo.key, 'get_task', { task_uid: DEMO_TASK_WITH_OPEN_PR });
    expect(inverse.isError).toBe(true);
    expect(inverse.structuredContent.error?.code).toBe('resource_not_found');
  });

  it('returns setup commands for start_working without touching the repository', async () => {
    const ctx = await setup();
    const key = await mintKey(ctx, 'lin@acme.dev');
    const repoDir = seededRepo(ctx, 'payments-api');

    const statusBefore = git(repoDir, ['status', '--porcelain']);
    const worktreesBefore = git(repoDir, ['worktree', 'list', '--porcelain']);

    const result = await callTool(ctx, key, 'get_task', {
      task_uid: DEMO_TASK_WITH_OPEN_PR,
      start_working: true,
    });

    expect(result.isError).toBeUndefined();
    const plan = result.structuredContent.start_working as {
      setupCommands: string[];
      suggestedCommands: string[];
      worktree_path: string;
      branch: string;
      runs_nothing: boolean;
    };
    expect(plan.setupCommands).toEqual(['npm ci']);
    expect(plan.suggestedCommands).toHaveLength(2);
    expect(plan.suggestedCommands[0]).toContain('worktree add');
    expect(plan.suggestedCommands[1]).toContain('checkout -b');
    expect(plan.branch).toMatch(/^factory\//);
    expect(plan.runs_nothing).toBe(true);

    expect(git(repoDir, ['status', '--porcelain'])).toBe(statusBefore);
    expect(git(repoDir, ['worktree', 'list', '--porcelain'])).toBe(worktreesBefore);
  });

  it('creates a task through send_task and dispatches it, not enqueueRun', async () => {
    const ctx = await setup();
    const key = await mintKey(ctx, 'lin@acme.dev');

    const result = await callTool(ctx, key, 'send_task', {
      factory_uid: 'demo-payments',
      title: 'Add a health check',
      prompt: 'Expose a health endpoint that reports worker state.',
    });

    expect(result.isError).toBeUndefined();
    const task = result.structuredContent.task as { id: string; uid: string; stage: string };
    expect(task.uid).toMatch(UUID_V4);
    expect(task.stage).toBe('TRIAGE');

    const row = ctx.db.select().from(workItems).where(eq(workItems.uid, task.uid)).get();
    expect(row?.sourceType).toBe('API');

    const audit = ctx.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.subjectId, task.id))
      .all()
      .find((entry) => entry.action === 'mcp.tool.called');
    expect(audit).toBeDefined();
    expect((JSON.parse(audit!.detail) as { source: string }).source).toBe('mcp');
  });

  it('hands work back to an existing task', async () => {
    const ctx = await setup();
    const key = await mintKey(ctx, 'lin@acme.dev');
    const before = (await callTool(ctx, key, 'get_conversation', {
      task_uid: DEMO_TASK_WITH_OPEN_PR,
    })).structuredContent.messages as unknown[];

    const result = await callTool(ctx, key, 'send_task', {
      task_uid: DEMO_TASK_WITH_OPEN_PR,
      message: 'Please add a regression test for the replay window.',
    });

    expect(result.isError).toBeUndefined();
    const message = result.structuredContent.message as { role: string; content: string };
    expect(message.role).toBe('USER');
    expect(message.content).toContain('regression test');

    const after = (await callTool(ctx, key, 'get_conversation', {
      task_uid: DEMO_TASK_WITH_OPEN_PR,
    })).structuredContent.messages as unknown[];
    expect(after).toHaveLength(before.length + 1);
  });

  it('refuses complete_task while the pull request is unmerged', async () => {
    const ctx = await setup();
    const key = await mintKeyForRealHuman(ctx);

    const result = await callTool(ctx, key, 'complete_task', { task_uid: DEMO_TASK_WITH_OPEN_PR });

    expect(result.isError).toBe(true);
    expect(result.structuredContent.error?.code).toBe('conflict');
  });

  it('rejects complete_task from a seeded user when demo and live modes are both on', async () => {
    const ctx = await makeApp({ demoMode: true, liveMode: true });
    apps.push(ctx);
    const key = await mintKey(ctx, 'lin@acme.dev');

    const result = await callTool(ctx, key, 'complete_task', { task_uid: DEMO_COMPLETE_TASK });

    expect(result.isError).toBe(true);
    expect(result.structuredContent.error?.code).toBe('not_authorized');
    expect(result.structuredContent.error?.message).toMatch(/synthetic/i);
  });

  it('completes a task whose pull request is merged', async () => {
    const ctx = await setup();
    const key = await mintKeyForRealHuman(ctx);
    const now = new Date().toISOString();
    const repository = ctx.db
      .select()
      .from(repositories)
      .where(eq(repositories.name, 'payments-api'))
      .all()
      .find((row) => row.factoryId === demoFactoryIds.payments)!;

    ctx.db
      .insert(workItems)
      .values({
        id: 'wi_merged',
        uid: uuid(),
        factoryId: demoFactoryIds.payments,
        title: 'Already merged change',
        prompt: 'Ship the change whose pull request is merged.',
        stage: 'REVIEW',
        status: 'WAITING_ON_HUMAN',
        checkpoint: 'PR_REVIEW',
        createdAt: now,
        updatedAt: now,
      })
      .run();
    const taskUid = ctx.db.select().from(workItems).where(eq(workItems.id, 'wi_merged')).get()!.uid;
    ctx.db
      .insert(pullRequests)
      .values({
        id: 'pr_merged',
        uid: uuid(),
        factoryId: demoFactoryIds.payments,
        workItemId: 'wi_merged',
        repositoryId: repository.id,
        number: 999,
        title: 'Already merged change',
        branch: 'factory/merged-change',
        baseBranch: 'main',
        status: 'MERGED',
        createdAt: now,
        mergedAt: now,
      })
      .run();

    const result = await callTool(ctx, key, 'complete_task', { task_uid: taskUid });

    expect(result.isError).toBeUndefined();
    const task = result.structuredContent.task as { stage: string; status: string };
    expect(task.stage).toBe('COMPLETE');
    expect(task.status).toBe('COMPLETE');

    const audit = ctx.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.subjectId, 'wi_merged'))
      .all()
      .find((entry) => entry.action === 'mcp.tool.called');
    expect(audit).toBeDefined();
    expect((JSON.parse(audit!.detail) as { tool: string; source: string }).tool).toBe('complete_task');
    expect((JSON.parse(audit!.detail) as { source: string }).source).toBe('mcp');

    const repeat = await callTool(ctx, key, 'complete_task', { task_uid: DEMO_COMPLETE_TASK });
    expect(repeat.isError).toBe(true);
    expect(repeat.structuredContent.error?.code).toBe('conflict');
  });

  it('filters list_tasks to one factory and stage', async () => {
    const ctx = await setup();
    const key = await mintKey(ctx, 'lin@acme.dev');

    const result = await callTool(ctx, key, 'list_tasks', {
      factory_uid: 'demo-payments',
      stage: 'REVIEW',
    });

    expect(result.isError).toBeUndefined();
    const tasks = result.structuredContent.tasks as Array<{ factoryUid: string; stage: string }>;
    expect(tasks.length).toBeGreaterThan(0);
    expect(tasks.every((task) => task.factoryUid === 'demo-payments')).toBe(true);
    expect(tasks.every((task) => task.stage === 'REVIEW')).toBe(true);
  });

  it('finds a task by title text', async () => {
    const ctx = await setup();
    const key = await mintKey(ctx, 'lin@acme.dev');

    const result = await callTool(ctx, key, 'search_task', { query: 'README' });

    expect(result.isError).toBeUndefined();
    const results = result.structuredContent.results as Array<{ type: string; title: string }>;
    expect(results.length).toBeGreaterThan(0);
    expect(results.every((entry) => entry.type === 'work_item')).toBe(true);
    expect(results.some((entry) => entry.title.includes('README'))).toBe(true);
  });
});

describe('MCP foreman tools', () => {
  it('appends a foreman message and reads it back in order', async () => {
    const ctx = await setup();
    const key = await mintKey(ctx, 'lin@acme.dev');
    const cookie = await loginAs(ctx.app, 'lin@acme.dev');

    const posted = await callTool(ctx, key, 'message_foreman', {
      task_uid: DEMO_TASK_WITH_OPEN_PR,
      message: 'Please document the replay window before merge.',
    });
    expect(posted.isError).toBeUndefined();
    const message = posted.structuredContent.message as { role: string; content: string };
    expect(message.role).toBe('USER');

    const conversation = await callTool(ctx, key, 'get_conversation', {
      task_uid: DEMO_TASK_WITH_OPEN_PR,
    });
    expect(conversation.isError).toBeUndefined();
    const messages = conversation.structuredContent.messages as Array<{ content: string }>;
    expect(messages.at(-1)?.content).toBe('Please document the replay window before merge.');

    const http = await ctx.app.inject({
      method: 'GET',
      url: `/api/app/work-items/${DEMO_TASK_WITH_OPEN_PR}/messages`,
      headers: { cookie },
    });
    expect(http.statusCode).toBe(200);
    expect(conversation.structuredContent.messages).toEqual(
      (http.json() as { messages: unknown[] }).messages,
    );
  });

  it('lists the demo notification destinations', async () => {
    const ctx = await setup();
    const key = await mintKey(ctx, 'lin@acme.dev');

    const result = await callTool(ctx, key, 'list_notification_routes', {
      factory_uid: 'demo-payments',
    });

    expect(result.isError).toBeUndefined();
    const routes = result.structuredContent.routes as Array<{
      provider: string;
      target: string;
      mode: string;
      factory_uid: string;
    }>;
    const slack = routes.find((route) => route.provider === 'SLACK');
    expect(slack).toBeDefined();
    expect(slack!.target).toBe('#factory-updates');
    expect(slack!.mode).toBe('demo');
    expect(routes.every((route) => route.factory_uid === 'demo-payments')).toBe(true);
  });
});

describe('MCP connection tools', () => {
  it('lists repositories reachable through a connected forge', async () => {
    const ctx = await setup();
    const key = await mintKey(ctx, 'lin@acme.dev');

    const result = await callTool(ctx, key, 'list_forge_repositories', {
      factory_uid: 'demo-payments',
    });

    expect(result.isError).toBeUndefined();
    const repos = result.structuredContent.repositories as Array<{
      name: string;
      codeForge: string;
      factory_uid: string;
    }>;
    expect(repos.some((repo) => repo.name === 'payments-api')).toBe(true);
    expect(repos.every((repo) => repo.codeForge === 'GITHUB')).toBe(true);
    expect(repos.every((repo) => repo.factory_uid === 'demo-payments')).toBe(true);
  });

  it('lists tracker scopes for a connected tracker', async () => {
    const ctx = await setup();
    const key = await mintKey(ctx, 'lin@acme.dev');

    const result = await callTool(ctx, key, 'list_tracker_scopes', {
      factory_uid: 'demo-payments',
    });

    expect(result.isError).toBeUndefined();
    const scopes = result.structuredContent.scopes as Array<{
      provider: string;
      simulated: boolean;
    }>;
    expect(scopes.length).toBeGreaterThan(0);
    expect(scopes.every((scope) => scope.provider === 'LINEAR')).toBe(true);
    expect(scopes[0]!.simulated).toBe(true);
  });

  it('connects a provider in demo mode and writes an MCP audit row', async () => {
    const ctx = await setup();
    const key = await mintKey(ctx, 'lin@acme.dev');

    const result = await callTool(ctx, key, 'start_connection', {
      factory_uid: 'demo-web',
      provider: 'LINEAR',
    });

    expect(result.isError).toBeUndefined();
    const integration = result.structuredContent.integration as { status: string; provider: string };
    expect(integration.provider).toBe('LINEAR');
    expect(integration.status).toBe('SIMULATED');
    const connection = result.structuredContent.connection as {
      mode: string;
      authorization_url: string | null;
    };
    expect(connection.mode).toBe('demo');
    expect(connection.authorization_url).toBeNull();

    const row = ctx.db
      .select()
      .from(integrations)
      .where(eq(integrations.factoryId, demoFactoryIds.web))
      .all()
      .find((entry) => entry.provider === 'LINEAR');
    expect(row?.status).toBe('SIMULATED');

    const audit = ctx.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.subjectId, row!.id))
      .all()
      .find((entry) => entry.action === 'integration.connected');
    expect(audit).toBeDefined();
    expect((JSON.parse(audit!.detail) as { source: string }).source).toBe('mcp');

    const status = await callTool(ctx, key, 'get_connection_status', {
      factory_uid: 'demo-web',
      provider: 'LINEAR',
    });
    const connections = status.structuredContent.connections as Array<{
      provider: string;
      connected: boolean;
    }>;
    expect(connections[0]?.provider).toBe('LINEAR');
    expect(connections[0]?.connected).toBe(true);
  });

  it('refuses to simulate a connection outside demo mode', async () => {
    const ctx = await makeApp({ demoMode: false });
    apps.push(ctx);
    const key = await mintKey(ctx, 'lin@acme.dev');

    const result = await callTool(ctx, key, 'start_connection', {
      factory_uid: 'demo-web',
      provider: 'LINEAR',
    });

    // The HTTP route answers 501 outside demo mode; the tool must not report a
    // live mode while still writing a simulated connection.
    expect(result.isError).toBe(true);
    expect(result.structuredContent.error?.code).toBe('feature_not_available');
    const row = ctx.db
      .select()
      .from(integrations)
      .where(eq(integrations.factoryId, demoFactoryIds.web))
      .all()
      .find((entry) => entry.provider === 'LINEAR');
    expect(row).toBeUndefined();
  });

  it('answers 403 rather than 501 for a caller without EDITOR access', async () => {
    for (const demoMode of [true, false]) {
      const ctx = await makeApp({ demoMode });
      apps.push(ctx);
      // `vic` is a VIEWER of every demo factory, so EDITOR is refused.
      const key = await mintKey(ctx, 'vic@acme.dev');

      const result = await callTool(ctx, key, 'start_connection', {
        factory_uid: 'demo-web',
        provider: 'LINEAR',
      });

      // Authorization runs before the live-mode 501 in both modes; the answer
      // must describe access, not a missing feature.
      expect(result.isError).toBe(true);
      expect(result.structuredContent.error?.code).toBe('not_authorized');
      expect(result.structuredContent.error?.message).not.toMatch(/OAuth/);
    }
  });

  it('reports NOT_CONNECTED for a provider with no integration', async () => {
    const ctx = await setup();
    const key = await mintKey(ctx, 'lin@acme.dev');

    const result = await callTool(ctx, key, 'get_connection_status', {
      factory_uid: 'demo-docs',
      provider: 'TEAMS',
    });

    expect(result.isError).toBeUndefined();
    const connections = result.structuredContent.connections as Array<{
      status: string;
      connected: boolean;
    }>;
    expect(connections[0]?.status).toBe('NOT_CONNECTED');
    expect(connections[0]?.connected).toBe(false);
  });
});
