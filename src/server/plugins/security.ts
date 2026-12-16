import type { FastifyInstance, FastifyRequest } from 'fastify';
import { loopbackAppUrlError, type Config } from '../../shared/config';
import { AppError } from '../../shared/errors';

export type SecurityConfig = Pick<
  Config,
  'appUrl' | 'trustedOrigins' | 'trustProxy' | 'isProduction'
>;

const DEFAULT_PORTS: Record<string, string> = { http: '80', https: '443' };
const HOSTNAME = /^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?(?::\d{1,5})?$/;
const IPV6_HOST = /^\[[0-9A-Fa-f:.]+\](?::\d{1,5})?$/;
const PORT = /^\d{1,5}$/;

export function registerSecurity(app: FastifyInstance, config: SecurityConfig): void {
  const allowed = new Set(
    [originOf(config.appUrl), ...config.trustedOrigins.map(originOf)].filter(
      (origin) => origin !== '',
    ),
  );
  // A production deployment that kept the loopback default cannot pass the
  // origin check from a browser, so a rejected mutation reports the
  // misconfiguration instead of a bare 403.
  const misconfigured = loopbackAppUrlError(config) !== null;

  app.addHook('onRequest', async (request) => {
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method)) return;
    if (!request.cookies?.wf_session) return;
    const origin = request.headers.origin;
    if (!origin) return;
    const normalized = originOf(origin);
    if (normalized !== '' && isAllowed(normalized, allowed, config.trustProxy, request)) return;
    if (misconfigured) {
      if (normalized === '') {
        throw new AppError(
          'internal_error',
          'APP_URL is loopback in a production deployment and the request carried an invalid Origin header, so no origin can match. Set APP_URL to the public origin.',
          500,
          { appUrl: config.appUrl },
        );
      }
      throw new AppError(
        'internal_error',
        `APP_URL is loopback in a production deployment, so a browser origin other than ${originOf(config.appUrl)} is rejected. Set APP_URL to the public origin or add the browser origin to TRUSTED_ORIGINS. Received ${normalized}.`,
        500,
        { appUrl: config.appUrl, origin: normalized },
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
 * caller name its own origin. A proxy that overwrites these headers sends one
 * value, so a list means the value crossed an untrusted hop and is refused.
 */
function forwardedOrigin(headers: FastifyRequest['headers']): string | null {
  const rawProto = singleHeader(headers['x-forwarded-proto']);
  const host = singleHeader(headers['x-forwarded-host']);
  const port = singleHeader(headers['x-forwarded-port']);
  if (rawProto === null || host === null || port === null) return null;
  const proto = rawProto?.toLowerCase();
  if ((proto !== 'http' && proto !== 'https') || host === undefined) return null;
  if (!HOSTNAME.test(host) && !IPV6_HOST.test(host)) return null;
  if (port !== undefined && (!PORT.test(port) || Number(port) < 1 || Number(port) > 65535)) {
    return null;
  }
  const authority =
    port !== undefined && port !== DEFAULT_PORTS[proto] && !hostHasPort(host)
      ? `${host}:${port}`
      : host;
  const origin = originOf(`${proto}://${authority}`);
  return origin === '' ? null : origin;
}

/**
 * `undefined` when the header is absent, `null` when it carries more than one
 * value: the two cases mean different things to the caller.
 */
function singleHeader(value: string | string[] | undefined): string | null | undefined {
  const raw = Array.isArray(value) ? value.join(',') : value;
  if (raw === undefined) return undefined;
  const parts = raw
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part !== '');
  return parts.length === 1 ? parts[0] : null;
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
