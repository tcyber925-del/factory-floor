import { describe, expect, it } from 'vitest';
import { closeApp, loginAs, makeApp } from './helpers';

describe('MCP server API', () => {
  it('creates each transport and validates its shape', async () => {
    const ctx = await makeApp();
    const cookie = await loginAs(ctx.app, 'lin@acme.dev');
    const stdio = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/factories/demo-payments/mcp-servers',
      headers: { cookie },
      payload: { name: 'repo-tools-e2e', transport: 'STDIO', command: 'npx', args: ['-y', 'server'], env: { TOKEN: 'x' } },
    });
    expect(stdio.statusCode).toBe(201);

    const http = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/factories/demo-payments/mcp-servers',
      headers: { cookie },
      payload: { name: 'remote-e2e', transport: 'HTTP', url: 'http://localhost:7777/mcp', headers: { authorization: 'Bearer x' } },
    });
    expect(http.statusCode).toBe(201);

    const warp = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/factories/demo-payments/mcp-servers',
      headers: { cookie },
      payload: { name: 'linear-e2e', transport: 'WARP', warpId: 'linear' },
    });
    expect(warp.statusCode).toBe(201);

    const bad = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/factories/demo-payments/mcp-servers',
      headers: { cookie },
      payload: { name: 'bad', transport: 'STDIO', url: 'http://example.com' },
    });
    expect(bad.statusCode).toBe(400);
    await closeApp(ctx);
  });

  it('attaches MCP servers to an agent and replaces the list', async () => {
    const ctx = await makeApp();
    const cookie = await loginAs(ctx.app, 'lin@acme.dev');
    const server = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/factories/demo-payments/mcp-servers',
      headers: { cookie },
      payload: { name: 'repo-tools-e2e', transport: 'STDIO', command: 'npx' },
    });
    const agent = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/factories/demo-payments/agents',
      headers: { cookie },
      payload: { name: 'mcp-agent', agentType: 'CUSTOM', model: 'auto' },
    });
    const attached = await ctx.app.inject({
      method: 'PUT',
      url: `/api/app/factories/demo-payments/agents/${agent.json().agent.id}/mcp-servers`,
      headers: { cookie },
      payload: { mcpServerIds: [server.json().mcpServer.id] },
    });
    expect(attached.statusCode).toBe(200);
    expect(attached.json().mcpServers).toHaveLength(1);

    const cleared = await ctx.app.inject({
      method: 'PUT',
      url: `/api/app/factories/demo-payments/agents/${agent.json().agent.id}/mcp-servers`,
      headers: { cookie },
      payload: { mcpServerIds: [] },
    });
    expect(cleared.json().mcpServers).toHaveLength(0);
    await closeApp(ctx);
  });

  it('keeps MCP configuration read-only for Viewers', async () => {
    const ctx = await makeApp();
    const viewer = await loginAs(ctx.app, 'vic@acme.dev');
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/factories/demo-payments/mcp-servers',
      headers: { cookie: viewer },
      payload: { name: 'x', transport: 'WARP', warpId: 'linear' },
    });
    expect(response.statusCode).toBe(403);
    await closeApp(ctx);
  });
});
