import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ZodError } from 'zod';
import { AppError, errorResponse } from '../../shared/errors';

/**
 * Handles a request that matched no route. It returns true when it produced a
 * response, which lets an alternative responder (the SPA fallback) take over
 * the not-found handler without replacing it.
 */
export type NotFoundFallback = (request: FastifyRequest, reply: FastifyReply) => boolean;

const fallbacks = new WeakMap<FastifyInstance, NotFoundFallback>();

/**
 * Installs the fallback used by the not-found handler of `app`. Fastify allows
 * one not-found handler per scope, so the fallback is consulted by the handler
 * that `registerErrorHandling` installs.
 */
export function setNotFoundFallback(app: FastifyInstance, fallback: NotFoundFallback): void {
  fallbacks.set(app, fallback);
}

export function registerErrorHandling(app: FastifyInstance): void {
  app.setNotFoundHandler((request, reply) => {
    const fallback = fallbacks.get(app);
    if (fallback?.(request, reply)) return;
    reply.status(404).send(errorResponse(new AppError('resource_not_found', 'Route not found', 404)));
  });

  app.setErrorHandler<FastifyError>((error, request, reply) => {
    if (error instanceof ZodError) {
      reply
        .status(400)
        .send(errorResponse(new AppError('invalid_request', 'Invalid request', 400, error.flatten())));
      return;
    }
    if (error instanceof AppError) {
      reply.status(error.statusCode).send(errorResponse(error));
      return;
    }
    // Fastify rejects malformed payloads (unparsable JSON, an empty body, a
    // body it refuses to parse) before the route handler runs. Those are client
    // errors: they keep their own status code but are reported with the same
    // error envelope instead of being reported as a server failure.
    if (typeof error.statusCode === 'number' && error.statusCode >= 400 && error.statusCode < 500) {
      reply
        .status(error.statusCode)
        .send(errorResponse(new AppError('invalid_request', error.message, error.statusCode)));
      return;
    }
    request.log.error({ err: error }, 'unhandled error');
    reply.status(500).send(errorResponse(new AppError('internal_error', 'Internal server error', 500)));
  });
}
