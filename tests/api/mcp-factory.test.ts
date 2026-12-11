import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createApiKey } from '../../src/core/auth';
import { deriveKey } from '../../src/core/crypto';
import { seed } from '../../src/core/seed';
import { createDb } from '../../src/db/client';
import { migrate } from '../../src/db/migrate';
import { factories, teams, teamMemberships, users } from '../../src/db/schema';
import { closeApp, loginAs, makeApp, testConfig, type TestContext } from './helpers';

const TASK_7_TOOLS = [
  'create_factory',
  'create_team',
  'get_factory_file_schema',
  'get_team_funding_status',
  'join_team',
  'list_factories',
  'list_teams',
  'validate_factory_files',
].sort();

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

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
  const cookie = await loginAs(ctx.app, email);
  const response = await ctx.app.inject({
    method: 'POST',
    url: '/api/app/api-keys',
    headers: { cookie },
    payload: { name: 'mcp-test' },
  });
  expect(response.statusCode).toBe(201);
  return (response.json() as { key: string }).key;
}

async function rpc(
  ctx: TestContext,
  key: string | null,
  body: Record<string, unknown>,
): Promise<{ statusCode: number; body: Record<string, unknown> }> {
  const response = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/mcp/factory',
    headers: {
      ...(key ? { authorization: `Bearer ${key}` } : {}),
      accept: 'application/json, text/event-stream',
      'content-type': 'application/json',
    },
    payload: JSON.stringify(body),
  });
  return { statusCode: response.statusCode, body: response.json() as Record<string, unknown> };
}

function insertSoloFactory(ctx: TestContext): string {
  const now = new Date().toISOString();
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
    .values({ teamId: 'team_solo', userId: 'usr_solo', role: 'VIEWER' })
    .run();
  ctx.db
    .insert(factories)
    .values({
      id: 'fac_solo',
      uid: 'solo-factory',
      teamId: 'team_solo',
      name: 'Solo Factory',
      alias: 'solo',
      createdAt: now,
      updatedAt: now,
    })
    .run();
  return createApiKey(ctx.db, 'usr_solo', 'solo-key').key;
}

describe('MCP factory endpoint', () => {
  it('lists the eight tools this task registers alongside the later tools', async () => {
    const ctx = await setup();
    const key = await mintKey(ctx, 'lin@acme.dev');

    const response = await rpc(ctx, key, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
      params: {},
    });

    expect(response.statusCode).toBe(200);
    const result = response.body.result as { tools: Array<{ name: string }> };
    expect(result.tools.map((tool) => tool.name).sort()).toEqual(
      expect.arrayContaining(TASK_7_TOOLS),
    );
  });

  it('returns structuredContent and matching text for list_factories', async () => {
    const ctx = await setup();
    const key = await mintKey(ctx, 'lin@acme.dev');

    const response = await rpc(ctx, key, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'list_factories', arguments: {} },
    });

    expect(response.statusCode).toBe(200);
    const result = response.body.result as {
      content: Array<{ type: string; text: string }>;
      structuredContent: { factories: unknown[] };
    };
    expect(Array.isArray(result.structuredContent.factories)).toBe(true);
    expect(result.structuredContent.factories.length).toBeGreaterThan(0);
    expect(JSON.parse(result.content[0]!.text)).toEqual(result.structuredContent);
  });

  it('answers 401 authentication_required without an auth header', async () => {
    const ctx = await setup();

    const response = await rpc(ctx, null, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/list',
      params: {},
    });

    expect(response.statusCode).toBe(401);
    expect((response.body.error as { code: string }).code).toBe('authentication_required');
  });

  it('lists exactly the one factory a user can see', async () => {
    const ctx = await setup();
    const key = insertSoloFactory(ctx);

    const response = await rpc(ctx, key, {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'list_factories', arguments: {} },
    });

    expect(response.statusCode).toBe(200);
    const result = response.body.result as {
      structuredContent: { factories: Array<{ uid: string }> };
    };
    expect(result.structuredContent.factories).toHaveLength(1);
    expect(result.structuredContent.factories[0]!.uid).toBe('solo-factory');
  });
});

const spawnAvailable = (() => {
  try {
    const probe = spawn(process.execPath, ['-e', 'process.exit(0)'], { stdio: 'ignore' });
    probe.unref();
    return true;
  } catch {
    return false;
  }
})();

describe('MCP stdio entry', () => {
  it.skipIf(!spawnAvailable)(
    'initializes and lists the same tools over stdio',
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'wf-mcp-stdio-'));
      const dbPath = join(dir, 'factory.db');
      const config = testConfig(dir);
      const { sqlite, db } = createDb(dbPath);
      migrate(sqlite);
      seed(db, { secretKey: deriveKey(config.secretKey), dataDir: dir });
      const key = createApiKey(db, 'usr_lin', 'stdio-key').key;
      sqlite.close();

      const child = spawn(process.execPath, ['--import', 'tsx', 'src/mcp/stdio.ts'], {
        cwd: repoRoot,
        env: {
          ...process.env,
          NODE_ENV: 'test',
          DEMO_MODE: 'true',
          DATABASE_URL: `file:${dbPath}`,
          FACTORY_API_KEY: key,
          FACTORY_BASE_URL: 'http://localhost:5173',
          SESSION_SECRET: config.sessionSecret,
          FACTORY_SECRET_KEY: config.secretKey,
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      let stderr = '';
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk: string) => {
        stderr += chunk;
      });

      const tools = await new Promise<Array<{ name: string }>>((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error(`stdio server timed out. stderr: ${stderr}`));
        }, 20_000);

        let buffer = '';
        child.stdout.setEncoding('utf8');
        child.stdout.on('data', (chunk: string) => {
          buffer += chunk;
          let newline = buffer.indexOf('\n');
          while (newline !== -1) {
            const line = buffer.slice(0, newline).trim();
            buffer = buffer.slice(newline + 1);
            if (line) {
              const message = JSON.parse(line) as {
                id?: number;
                result?: { tools?: Array<{ name: string }> };
              };
              if (message.id === 2 && message.result?.tools) {
                clearTimeout(timer);
                resolve(message.result.tools);
              }
            }
            newline = buffer.indexOf('\n');
          }
        });
        child.on('error', (error) => {
          clearTimeout(timer);
          reject(error);
        });
        child.on('exit', (code) => {
          clearTimeout(timer);
          reject(new Error(`stdio server exited with ${code}. stderr: ${stderr}`));
        });

        child.stdin.write(
          `${JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'initialize',
            params: {
              protocolVersion: '2025-06-18',
              capabilities: {},
              clientInfo: { name: 'vitest', version: '1.0.0' },
            },
          })}\n`,
        );
        child.stdin.write(
          `${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`,
        );
        child.stdin.write(
          `${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })}\n`,
        );
      }).finally(() => {
        child.kill('SIGKILL');
        rmSync(dir, { recursive: true, force: true });
      });

      expect(tools.map((tool) => tool.name).sort()).toEqual(
        expect.arrayContaining(TASK_7_TOOLS),
      );
    },
    30_000,
  );
});
