import type { FastifyInstance } from 'fastify';
import { AppError } from '../../shared/errors';

export function registerSecurity(app: FastifyInstance, appUrl: string): void {
  app.addHook('onRequest', async (request) => {
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method)) return;
    if (!request.cookies?.wf_session) return;
    const origin = request.headers.origin;
    if (origin && origin !== appUrl) {
      throw new AppError('not_authorized', 'Cross-origin request rejected', 403);
    }
  });

  app.addHook('onSend', async (request, reply) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('x-frame-options', 'DENY');
    reply.header('referrer-policy', 'same-origin');
    reply.header('x-request-id', request.id);
  });
}
