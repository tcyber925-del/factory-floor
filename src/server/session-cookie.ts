import type { FastifyRequest } from 'fastify';
import type { RuntimeConfig } from '../shared/config';
import { normalizeHostOrigin, normalizeOrigin } from '../shared/origin';

/**
 * `Secure` follows the request protocol or an HTTPS origin the request proves
 * it is on: the browser's `Origin` header first, then a normalized `Host`.
 * A proxy that rewrites `Host` still works because browsers send `Origin`.
 */
export function secureSessionCookie(
  config: Pick<RuntimeConfig, 'appUrl' | 'trustedOrigins'>,
  request: Pick<FastifyRequest, 'protocol' | 'headers'>,
): boolean {
  if (request.protocol === 'https') return true;
  const allowed = new Set(
    [config.appUrl, ...config.trustedOrigins]
      .map(normalizeOrigin)
      .filter((origin): origin is string => origin !== null),
  );
  const origin = request.headers.origin;
  if (typeof origin === 'string') {
    const normalized = normalizeOrigin(origin);
    return normalized?.startsWith('https://') === true && allowed.has(normalized);
  }
  if (normalizeOrigin(config.appUrl)?.startsWith('https://')) return true;
  const host = request.headers.host;
  if (typeof host !== 'string') return false;
  const normalizedHost = normalizeHostOrigin(host);
  return normalizedHost !== null && allowed.has(normalizedHost);
}
