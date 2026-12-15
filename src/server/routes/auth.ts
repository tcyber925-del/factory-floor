import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from '../../db/client';
import { deleteSession, login, validateSession } from '../../core/auth';
import { writeAudit } from '../../core/audit';
import { createRateLimiter } from '../../core/rate-limit';
import type { RuntimeConfig } from '../../shared/config';
import { AppError } from '../../shared/errors';
import { getSessionToken } from '../plugins/auth';
import { secureSessionCookie } from '../session-cookie';

const LoginBody = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

export function createAuthRoutes(deps: { db: Db; config: RuntimeConfig }) {
  const limiter = createRateLimiter({ limit: 5, windowMs: 60_000 });

  return async function authRoutes(app: FastifyInstance): Promise<void> {
    // Public by design: the login page needs the mode before a session exists.
    // The response is intentionally limited to the non-secret demo flag.
    app.get('/api/app/config', async () => ({ demoMode: deps.config.demoMode }));

    app.post('/api/app/login', async (request, reply) => {
      const body = LoginBody.parse(request.body);
      const key = `${request.ip}:${body.email.toLowerCase()}`;
      const gate = limiter.check(key);
      if (!gate.allowed) {
        reply.header('retry-after', String(gate.retryAfterSeconds));
        throw new AppError('invalid_request', 'Too many login attempts', 429);
      }

      const result = deps.db.transaction((tx) => {
        const loggedIn = login(tx, body.email, body.password);
        if (!loggedIn) return null;
        writeAudit(tx, {
          actorUserId: loggedIn.user.id,
          action: 'auth.login',
          subjectType: 'user',
          subjectId: loggedIn.user.id,
        });
        return loggedIn;
      });
      if (!result) {
        limiter.fail(key);
        throw new AppError('authentication_required', 'Invalid email or password', 401);
      }

      limiter.reset(key);
      reply.setCookie('wf_session', result.token, {
        signed: true,
        httpOnly: true,
        sameSite: 'lax',
        secure: secureSessionCookie(deps.config, request),
        path: '/',
        maxAge: 7 * 24 * 60 * 60,
      });
      return { user: result.user };
    });

    app.post('/api/app/logout', async (request, reply) => {
      const token = getSessionToken(request);
      if (token) {
        deps.db.transaction((tx) => {
          const user = validateSession(tx, token);
          deleteSession(tx, token);
          if (user) {
            writeAudit(tx, {
              actorUserId: user.id,
              action: 'auth.logout',
              subjectType: 'user',
              subjectId: user.id,
            });
          }
        });
      }
      reply.clearCookie('wf_session', { path: '/' });
      return { ok: true };
    });

    app.get('/api/app/me', { preHandler: app.authenticate }, async (request) => ({
      user: request.auth,
    }));
  };
}
