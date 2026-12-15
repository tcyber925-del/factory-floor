import type { FastifyInstance } from 'fastify';
import { AppError } from '../../shared/errors';

export function registerSecurity(
  app: FastifyInstance,
  appUrl: string,
  trustedOrigins: string[] = [],
): void {
  const allowed = new Set(
    [originOf(appUrl), ...trustedOrigins.map(originOf)].filter((origin) => origin !== ''),
  );
  app.addHook('onRequest', async (request) => {
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method)) return;
    if (!request.cookies?.wf_session) return;
    const origin = request.headers.origin;
    if (origin && !allowed.has(originOf(origin))) {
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

function originOf(value: string): string {
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    return url.origin;
  } catch {
    return '';
  }
}
