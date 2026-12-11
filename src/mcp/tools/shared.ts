import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { requireFactoryAccess, listFactoryAccess, resolveFactoryAccess, type FactoryAccess } from '../../core/access';
import { writeAudit } from '../../core/audit';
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
  /**
   * The runtime's `demoMode`. Tools that mirror a demo-only HTTP route read it
   * here so their answer cannot disagree with the route's.
   */
  demoMode: boolean;
  /** Live execution is on; synthetic identities may never satisfy a gate. */
  liveMode: boolean;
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

/**
 * The factories a tool may read, authorized before any tool row is touched.
 * Without `factoryUid` every candidate is passed through `authorizeFactory`
 * first, so a tool never fetches a row and only then discovers it may not.
 */
export function authorizedFactories(
  deps: ToolDeps,
  factoryUid: string | undefined,
  minimum: Role = 'VIEWER',
): FactoryAccess[] {
  if (factoryUid) return [authorizeFactory(deps, factoryUid, minimum)];
  return listFactoryAccess(deps.db, deps.auth.id).map((entry) =>
    authorizeFactory(deps, entry.factory.uid, minimum),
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
    // `toolError` reduces a non-AppError to a generic message; without this the
    // original would be dropped and an unexpected bug would leave no trace.
    if (!(error instanceof AppError)) {
      console.error('MCP tool failed', error);
    }
    return toolError(error);
  }
}

/**
 * Audit row naming the MCP tool that triggered a mutation whose core primitive
 * already wrote its own `audit_log` row. The core row stays canonical; this one
 * makes the request's `source` attributable, as `create_factory` does inline.
 */
export function auditMcpTool(
  db: Pick<Db, 'insert'>,
  auth: AuthUser,
  input: {
    tool: string;
    subjectType: string;
    subjectId: string;
    detail?: Record<string, unknown>;
  },
): void {
  writeAudit(db, {
    actorUserId: auth.id,
    action: 'mcp.tool.called',
    subjectType: input.subjectType,
    subjectId: input.subjectId,
    detail: { tool: input.tool, source: 'mcp', ...input.detail },
  });
}
