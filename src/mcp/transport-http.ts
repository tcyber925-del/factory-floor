import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { FastifyInstance } from 'fastify';
import { buildWorkerDeps } from '../core/orchestrator/worker';
import type { Db } from '../db/client';
import type { RuntimeConfig } from '../shared/config';
import { AppError } from '../shared/errors';
import type { EventBus } from '../server/events';
import { createFactoryMcpServer } from './server';

/**
 * Mounts the stateless Streamable HTTP endpoint at `/api/v1/mcp/factory`.
 *
 * One server and transport are built per request: a shared server would carry
 * the first caller's `auth` into every later request.
 */
export function createV1McpRoutes(deps: {
  db: Db;
  events: EventBus;
  config: RuntimeConfig;
}) {
  const workerDeps = buildWorkerDeps({
    db: deps.db,
    events: deps.events,
    config: deps.config,
  });

  return async function v1McpRoutes(app: FastifyInstance): Promise<void> {
    app.post('/api/v1/mcp/factory', { preHandler: app.authenticate }, async (request, reply) => {
      const auth = request.auth;
      if (!auth) throw new AppError('authentication_required', 'Authentication required', 401);

      const server = createFactoryMcpServer({
        db: deps.db,
        auth,
        baseUrl: deps.config.appUrl,
        workerDeps,
        demoMode: deps.config.demoMode,
        liveMode: deps.config.liveMode,
      });
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });

      // The MCP transport writes the HTTP response itself, so Fastify must not
      // also try to send one.
      reply.hijack();

      // The transport requires both media types in `Accept` and a JSON
      // content type. Default them for simple JSON-RPC clients instead of
      // answering 406/415 before the request reaches a tool.
      const headers = request.raw.headers;
      if (!headers.accept?.includes('application/json') || !headers.accept.includes('text/event-stream')) {
        headers.accept = 'application/json, text/event-stream';
      }
      if (!headers['content-type']) headers['content-type'] = 'application/json';

      try {
        await server.connect(transport);
        await transport.handleRequest(request.raw, reply.raw, request.body);
      } catch (error) {
        if (!reply.raw.headersSent) {
          reply.raw.statusCode = 500;
          reply.raw.setHeader('content-type', 'application/json; charset=utf-8');
          reply.raw.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: null,
              error: { code: -32603, message: (error as Error).message },
            }),
          );
        }
      } finally {
        await server.close();
      }

      return reply;
    });
  };
}
