import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { requireFactoryAccess, resolveFactoryAccess, type FactoryAccess } from '../../core/access';
import type { WorkerDeps } from '../../core/orchestrator/worker';
import type { Db } from '../../db/client';
import { AppError } from '../../shared/errors';
import type { AuthUser, Role } from '../../shared/types';

/**
 * Everything a tool needs. `workerDeps` is built once at bootstrap so a later
 * tool can start a run without reconstructing it from `{ db, auth, baseUrl }`.
 */
export interface ToolDeps {
  db: Db;
  auth: AuthUser;
  baseUrl: string;
  workerDeps: WorkerDeps;
}

export type McpServerDeps = ToolDeps;

export function uiLink(baseUrl: string, path: string): string {
  const root = baseUrl.replace(/\/+$/, '');
  return `${root}${path.startsWith('/') ? path : `/${path}`}`;
}

/**
 * The MCP mirror of `app.authorizeFactory`. It delegates the 404/403 mapping to
 * the shared `requireFactoryAccess` so a tool cannot drift from the HTTP route.
 */
export function authorizeFactory(
  deps: ToolDeps,
  factoryUid: string,
  minimum: Role = 'VIEWER',
): FactoryAccess {
  return requireFactoryAccess(
    resolveFactoryAccess(deps.db, deps.auth.id, factoryUid),
    minimum,
  );
}

export function toolResult(payload: Record<string, unknown>): CallToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload) }],
    structuredContent: payload,
  };
}

export function toolError(error: unknown): CallToolResult {
  const failure =
    error instanceof AppError ? error : new AppError('internal_error', 'Internal error', 500);
  const body = {
    error: {
      code: failure.code,
      message: failure.message,
      details: failure.details,
    },
  };
  return {
    isError: true,
    content: [{ type: 'text', text: JSON.stringify(body) }],
    structuredContent: body,
  };
}

export async function runTool(
  handler: () => Promise<Record<string, unknown>> | Record<string, unknown>,
): Promise<CallToolResult> {
  try {
    return toolResult(await handler());
  } catch (error) {
    return toolError(error);
  }
}
