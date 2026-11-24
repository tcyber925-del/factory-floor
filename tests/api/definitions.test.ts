// tests/api/definitions.test.ts
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import {
  agentMcpServers, agents, configChecks, factoryFiles, mcpServers, routers, runs,
} from '../../src/db/schema';
import { closeApp, loginAs, makeApp } from './helpers';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const files = (overrides: Record<string, string> = {}) => {
  const tree: Record<string, string> = {
    'factory.yaml': `schemaVersion: v1alpha1
name: payments
description: Payments factory
alias: payments
credentialStrategy: EXECUTOR
repositories:
  - owner: acme
    name: payments-api
agentDefaults:
  model: auto
`,
    'agents/foreman/agent.md': `---
description: Coordinates work.
agentType: FOREMAN
model: auto
---
# Foreman

Coordinate the work.
`,
    'agents/implementer/agent.md': `---
description: Implements work.
agentType: IMPLEMENT
model: auto
runner: linux-standard
---
# Implement

Make the change.
`,
    'runners/linux-standard.yaml': `description: Linux runner
setupCommands:
  - npm ci
instanceShape:
  vcpus: 4
  memoryGb: 8
platform:
  os: linux
  arch: x86_64
  linux:
    dockerImage: ubuntu:24.04
`,
    'routers/by-task.yaml': `type: complexity
default: gpt-5
routing:
  easy: gpt-5-mini
  medium: gpt-5
  hard: claude-4.5-sonnet
`,
    'skills/conventions/SKILL.md': `---
name: conventions
description: Shared conventions.
---
# Conventions

Keep changes small.
`,
    'automations/labeled-issue/automation.md': `---
triggers:
  - provider: github
    event: issue_labeled
---
Handle the issue.
`,
  };
  return Object.entries({ ...tree, ...overrides }).map(([path, content]) => ({ path, content }));
};

describe('definition endpoints', () => {
  it('serves the schema catalog and documents', async () => {
    const ctx = await makeApp();
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');

    const catalog = await ctx.app.inject({ method: 'GET', url: '/api/v1/factory-files/schemas', headers: { cookie } });
    expect(catalog.statusCode).toBe(200);
    expect(catalog.json().versions[0].version).toBe('v1alpha1');
    expect(catalog.json().versions[0].documents).toContain('factory.schema.json');

    const document = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/factory-files/schemas/v1alpha1/factory.schema.json',
      headers: { cookie },
    });
    expect(document.statusCode).toBe(200);
    expect(document.json().$id).toBe('factory.schema.json');

    const missing = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/factory-files/schemas/v1alpha1/nope.schema.json',
      headers: { cookie },
    });
    expect(missing.statusCode).toBe(404);
    await closeApp(ctx);
  });

  it('validates a tree without applying it', async () => {
    const ctx = await makeApp();
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/factories/demo-payments/definition/validate',
      headers: { cookie },
      payload: { files: files() },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().valid).toBe(true);
    expect(response.json().resources.agents).toBe(2);
    await closeApp(ctx);
  });

  it('rejects an invalid tree atomically and records a failed check', async () => {
    const ctx = await makeApp();
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');
    const before = ctx.db.select().from(agents).all().length;

    const response = await ctx.app.inject({
      method: 'PUT',
      url: '/api/app/factories/demo-payments/definition',
      headers: { cookie },
      payload: {
        files: files({
          'agents/implementer/agent.md': `---\ndescription: Bad\nagentType: IMPLEMENT\nmodel: auto\nharness:\n  type: oz\n---\n\nBad\n`,
        }),
      },
    });
    expect(response.statusCode).toBe(422);
    expect(response.json().error.code).toBe('invalid_request');
    expect(response.json().error.details.issues[0].path).toMatch(/agent\.md/);
    expect(ctx.db.select().from(agents).all()).toHaveLength(before);

    const failed = ctx.db.select().from(configChecks).where(eq(configChecks.status, 'FAILED')).get();
    expect(failed).toBeTruthy();
    await closeApp(ctx);
  });

  it('applies a valid tree, writes files, and preserves later-phase documents', async () => {
    const ctx = await makeApp();
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');
    const response = await ctx.app.inject({
      method: 'PUT',
      url: '/api/app/factories/demo-payments/definition',
      headers: { cookie },
      payload: { files: files() },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().applied).toBe(true);
    // The demo seed populates every factory, so scope the counts to the factory
    // under test rather than the whole database.
    expect(
      ctx.db
        .select()
        .from(agents)
        .where(eq(agents.factoryId, 'fac_demo_payments'))
        .all()
        .filter((row) => row.enabled),
    ).toHaveLength(2);
    expect(
      ctx.db.select().from(routers).where(eq(routers.factoryId, 'fac_demo_payments')).all(),
    ).toHaveLength(1);

    const stored = ctx.db.select().from(factoryFiles).all().map((row) => row.path);
    expect(stored).toContain('agents/foreman/agent.md');
    expect(stored).toContain('automations/labeled-issue/automation.md');

    const exported = await ctx.app.inject({
      method: 'GET',
      url: '/api/app/factories/demo-payments/definition/export',
      headers: { cookie },
    });
    expect(exported.statusCode).toBe(200);
    const paths = exported.json().files.map((file: { path: string }) => file.path);
    expect(paths).toContain('automations/labeled-issue/automation.md');
    expect(exported.json().files.find((file: { path: string }) => file.path === 'factory.yaml').content)
      .toContain('name: payments');
    await closeApp(ctx);
  });

  it('writes the disk mirror when a definitions directory is configured', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wf-definitions-'));
    dirs.push(dir);
    const ctx = await makeApp({ definitionsDir: dir });
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');
    const response = await ctx.app.inject({
      method: 'PUT',
      url: '/api/app/factories/demo-payments/definition',
      headers: { cookie },
      payload: { files: files() },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().mirror).toBe('written');
    await closeApp(ctx);
  });

  it('requires Editor for applying and allows Viewer to read', async () => {
    const ctx = await makeApp();
    const viewer = await loginAs(ctx.app, 'vic@acme.dev');
    const factoryUser = await loginAs(ctx.app, 'sam@acme.dev');

    const read = await ctx.app.inject({
      method: 'GET',
      url: '/api/app/factories/demo-payments/definition',
      headers: { cookie: viewer },
    });
    expect(read.statusCode).toBe(200);

    const denied = await ctx.app.inject({
      method: 'PUT',
      url: '/api/app/factories/demo-payments/definition',
      headers: { cookie: factoryUser },
      payload: { files: files() },
    });
    expect(denied.statusCode).toBe(403);
    await closeApp(ctx);
  });

  it('removes agent MCP attachments when the server leaves the definition tree', async () => {
    const ctx = await makeApp();
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');

    const withServer = files({
      'factory.yaml': `schemaVersion: v1alpha1
name: payments
description: Payments factory
alias: payments
credentialStrategy: EXECUTOR
repositories:
  - owner: acme
    name: payments-api
agentDefaults:
  model: auto
mcpServers:
  linear:
    warpId: linear
`,
    });

    const applied = await ctx.app.inject({
      method: 'PUT',
      url: '/api/app/factories/demo-payments/definition',
      headers: { cookie },
      payload: { files: withServer },
    });
    expect(applied.statusCode).toBe(200);
    expect(applied.json().applied).toBe(true);

    // Scope to the factory under test: the demo seed also gives other factories
    // MCP servers.
    const servers = ctx.db
      .select()
      .from(mcpServers)
      .where(eq(mcpServers.factoryId, 'fac_demo_payments'))
      .all();
    expect(servers).toHaveLength(1);
    const serverId = servers[0]!.id;

    const agentIds = ctx.db
      .select()
      .from(agents)
      .where(eq(agents.factoryId, 'fac_demo_payments'))
      .all()
      .map((row) => row.id);
    const attachments = ctx.db
      .select()
      .from(agentMcpServers)
      .all()
      .filter((row) => agentIds.includes(row.agentId));
    expect(attachments.length).toBeGreaterThan(0);
    expect(attachments.every((row) => row.mcpServerId === serverId)).toBe(true);

    // Re-apply with the factory-level MCP server removed. `upsertDefinitionMcp`
    // deletes the mcp_servers row but skips the explicit agent_mcp_servers
    // delete when the tree declares no servers; cleanup must come from the
    // agent_mcp_servers.mcp_server_id ON DELETE CASCADE.
    const withoutServer = files();
    const reapplied = await ctx.app.inject({
      method: 'PUT',
      url: '/api/app/factories/demo-payments/definition',
      headers: { cookie },
      payload: { files: withoutServer },
    });
    expect(reapplied.statusCode).toBe(200);
    expect(reapplied.json().applied).toBe(true);

    expect(ctx.db.select().from(mcpServers).where(eq(mcpServers.id, serverId)).all()).toHaveLength(0);
    expect(ctx.db.select().from(agentMcpServers).where(eq(agentMcpServers.mcpServerId, serverId)).all()).toHaveLength(0);
    await closeApp(ctx);
  });

  it('retires an agent that has run history instead of deleting it', async () => {
    // `runs.agent_id` is NOT NULL with ON DELETE RESTRICT: hard-deleting an
    // agent that owns runs fails the FK. Applying a tree that omits such an
    // agent must retire it and keep the run readable.
    const ctx = await makeApp();
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');
    const reviewer = ctx.db
      .select()
      .from(agents)
      .where(eq(agents.factoryId, 'fac_demo_payments'))
      .all()
      .find((row) => row.name === 'reviewer');
    expect(reviewer).toBeTruthy();
    const ownedRuns = ctx.db.select().from(runs).where(eq(runs.agentId, reviewer!.id)).all();
    expect(ownedRuns.length, 'the demo seed backs wi_demo_1 with a reviewer run').toBeGreaterThan(0);

    const response = await ctx.app.inject({
      method: 'PUT',
      url: '/api/app/factories/demo-payments/definition',
      headers: { cookie },
      payload: { files: files() },
    });
    expect(response.statusCode).toBe(200);

    const retired = ctx.db.select().from(agents).where(eq(agents.id, reviewer!.id)).get();
    expect(retired, 'the agent row survives so its runs stay readable').toBeTruthy();
    expect(retired!.enabled).toBe(false);
    expect(ctx.db.select().from(runs).where(eq(runs.agentId, reviewer!.id)).all()).toHaveLength(ownedRuns.length);
    await closeApp(ctx);
  });
});
