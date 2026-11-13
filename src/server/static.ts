import fastifyStatic from '@fastify/static';
import type { FastifyInstance } from 'fastify';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { setNotFoundFallback } from './plugins/errors';

/**
 * Serves the built SPA from `root`.
 *
 * The API and the app shell share one origin in production, so unknown page
 * routes have to return the app shell: a deep link such as
 * `/factories/demo-payments` is resolved by the client-side router, not by the
 * server. API routes keep the JSON error envelope.
 *
 * Returns false when there is no build to serve, which leaves the API alone.
 */
export async function registerStatic(app: FastifyInstance, root: string): Promise<boolean> {
  if (!existsSync(join(root, 'index.html'))) return false;

  await app.register(fastifyStatic, { root, wildcard: false });

  setNotFoundFallback(app, (request, reply) => {
    const isPage =
      request.method === 'GET' &&
      !request.url.startsWith('/api') &&
      !request.url.startsWith('/webhooks') &&
      !request.url.startsWith('/mcp');
    if (!isPage) return false;
    reply.sendFile('index.html');
    return true;
  });

  return true;
}
