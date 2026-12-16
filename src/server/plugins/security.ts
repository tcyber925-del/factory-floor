import type { FastifyInstance, FastifyRequest } from 'fastify';
import { loopbackAppUrlError, type Config } from '../../shared/config';
import { AppError } from '../../shared/errors';

export type SecurityConfig = Pick<
  Config,
  'appUrl' | 'trustedOrigins' | 'trustProxy' | 'isProduction'
>;

const DEFAULT_PORTS: Record<string, string> = { http: '80', https: '443' };

export function registerSecurity(app: FastifyInstance, config: SecurityConfig): void {
  const allowed = new Set(
    [originOf(config.appUrl), ...config.trustedOrigins.map(originOf)].filter(
      (origin) => origin !== '',
    ),
  );
  // A production deployment that kept the loopback default cannot pass the
  // origin check from a browser, so a rejected mutation reports the
  // misconfiguration instead of a bare 403.
  const misconfiguration = loopbackAppUrlError(config);

  app.addHook('onRequest', async (request) => {
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method)) return;
    if (!request.cookies?.wf_session) return;
    const origin = request.headers.origin;
    if (!origin) return;
    const normalized = originOf(origin);
    if (normalized !== '' && isAllowed(normalized, allowed, config.trustProxy, request)) return;
    if (misconfiguration) {
      throw new AppError(
        'internal_error',
        `${misconfiguration} The browser sent Origin ${origin}.`,
        500,
        { appUrl: config.appUrl, origin },
      );
    }
    throw new AppError('not_authorized', 'Cross-origin request rejected', 403);
  });

  app.addHook('onSend', async (request, reply) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('x-frame-options', 'DENY');
    reply.header('referrer-policy', 'same-origin');
    reply.header('x-request-id', request.id);
  });
}

function isAllowed(
  origin: string,
  allowed: Set<string>,
  trustProxy: boolean,
  request: Pick<FastifyRequest, 'headers'>,
): boolean {
  if (allowed.has(origin)) return true;
  return trustProxy && forwardedOrigin(request.headers) === origin;
}

/**
 * The public origin a reverse proxy reports. Only read when `TRUST_PROXY` is on:
 * the headers are client-supplied otherwise, so honouring them would let any
 * caller name its own origin.
 */
function forwardedOrigin(headers: FastifyRequest['headers']): string | null {
  const proto = firstHeader(headers['x-forwarded-proto']).toLowerCase();
  const host = firstHeader(headers['x-forwarded-host']);
  if ((proto !== 'http' && proto !== 'https') || host === '' || /[\s/@\\]/.test(host)) {
    return null;
  }
  const port = firstHeader(headers['x-forwarded-port']);
  const authority =
    port !== '' && port !== DEFAULT_PORTS[proto] && !hostHasPort(host) ? `${host}:${port}` : host;
  const origin = originOf(`${proto}://${authority}`);
  return origin === '' ? null : origin;
}

/** Proxies append, so the first entry is the client-facing value. */
function firstHeader(value: string | string[] | undefined): string {
  const raw = Array.isArray(value) ? value[0] : value;
  return (raw ?? '').split(',')[0]?.trim() ?? '';
}

function hostHasPort(host: string): boolean {
  return host.startsWith('[') ? /^\[[^\]]+\]:\d+$/.test(host) : /:\d+$/.test(host);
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
