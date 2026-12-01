import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { registerConnectionTools } from './tools/connections';
import { registerFactoryTools } from './tools/factories';
import { registerForemanTools } from './tools/foreman';
import { registerTaskTools } from './tools/tasks';
import { registerTeamTools } from './tools/teams';
import type { McpServerDeps, ToolDeps } from './tools/shared';

export type { McpServerDeps, ToolDeps };

/**
 * Builds one stateless MCP server for a single authenticated request. Tool
 * registration is cheap; sharing a server between callers would share their
 * `auth` and leak one caller's factories to another.
 */
export function createFactoryMcpServer(deps: McpServerDeps): McpServer {
  const server = new McpServer(
    { name: 'factory-floor', version: '0.1.0' },
    { capabilities: { tools: {} } },
  );
  registerFactoryTools(server, deps);
  registerTeamTools(server, deps);
  registerConnectionTools(server, deps);
  registerTaskTools(server, deps);
  registerForemanTools(server, deps);
  return server;
}
