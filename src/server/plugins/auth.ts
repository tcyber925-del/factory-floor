import type { FastifyInstance, FastifyRequest } from 'fastify';
// Type-only import: pulls in @fastify/cookie's `fastify` module augmentation so
// `request.cookies` and `request.unsignCookie` are typed on FastifyRequest.
import type {} from '@fastify/cookie';
import type { Db } from '../../db/client';
import { resolveFactoryAccess, type FactoryRow } from '../../core/access';
import { validateApiKey, validateSession } from '../../core/auth';
import { atLeast } from '../../core/rbac';
import { AppError } from '../../shared/errors';
import type { AuthUser, FactorySummary, Role } from '../../shared/types';

declare module 'fastify' {
  interface FastifyRequest {
    auth: AuthUser | null;
  }
  interface FastifyInstance {
    authenticate: (request: FastifyRequest) => Promise<void>;
    authorizeFactory: (
      request: FastifyRequest,
      factoryUid: string,
      minimum?: Role,
    ) => Promise<{ factory: FactorySummary; role: Role }>;
  }
}

/**
 * Projects a factory row onto the fields that may leave the API.
 *
 * The stored row also holds the credential strategy, the definition source,
 * the analysis model, the settings, and the timestamps. None of them belong to
 * the public factory summary, so they are dropped here instead of being spread
 * into a response.
 */
export function toFactorySummary(factory: FactorySummary): FactorySummary {
  return {
    id: factory.id,
    uid: factory.uid,
    teamId: factory.teamId,
    name: factory.name,
    alias: factory.alias,
    description: factory.description,
    avatar: factory.avatar,
    definitionMode: factory.definitionMode,
  };
}

export function toFactoryDetail(factory: FactoryRow) {
  return {
    ...toFactorySummary(factory),
    definitionRepo: factory.definitionRepo,
    definitionBranch: factory.definitionBranch,
    definitionPath: factory.definitionPath,
    credentialStrategy: factory.credentialStrategy,
    analysisModel: factory.analysisModel,
    settings: JSON.parse(factory.settings) as Record<string, unknown>,
    createdAt: factory.createdAt,
    updatedAt: factory.updatedAt,
  };
}

export function getSessionToken(request: FastifyRequest): string | null {
  const raw = request.cookies?.wf_session;
  if (!raw) return null;
  // @fastify/cookie only decorates `unsignCookie` when a secret is configured.
  // Without it there is no signature to check, so treat the request as anonymous
  // rather than throwing a TypeError and turning the failure into a 500.
  if (typeof request.unsignCookie !== 'function') return null;
  const unsigned = request.unsignCookie(raw);
  return unsigned.valid ? unsigned.value : null;
}

export function registerAuth(app: FastifyInstance, db: Db): void {
  app.decorateRequest('auth', null);

  app.decorate('authenticate', async (request: FastifyRequest) => {
    const header = request.headers.authorization;
    if (header?.startsWith('Bearer ')) {
      const key = header.slice('Bearer '.length).trim();
      const user = validateApiKey(db, key);
      if (!user) throw new AppError('authentication_required', 'Invalid API key', 401);
      request.auth = user;
      return;
    }

    const token = getSessionToken(request);
    if (!token) throw new AppError('authentication_required', 'Authentication required', 401);
    const user = validateSession(db, token);
    if (!user) throw new AppError('authentication_required', 'Session expired or invalid', 401);
    request.auth = user;
  });

  app.decorate(
    'authorizeFactory',
    async (request: FastifyRequest, factoryUid: string, minimum: Role = 'VIEWER') => {
      const auth = request.auth;
      if (!auth) throw new AppError('authentication_required', 'Authentication required', 401);

      const access = resolveFactoryAccess(db, auth.id, factoryUid);
      if (!access) throw new AppError('resource_not_found', 'Factory not found', 404);

      if (!atLeast(access.role, minimum)) {
        throw new AppError('not_authorized', 'You do not have access to this factory', 403);
      }
      // The summary is built here so the declared type matches what callers
      // receive: the full row never leaves this function.
      return { factory: toFactorySummary(access.factory), role: access.role };
    },
  );
}
