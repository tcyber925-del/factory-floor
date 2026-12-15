import type { FastifyRequest } from 'fastify';
import type { RuntimeConfig } from '../shared/config';

function normalizedOrigin(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.origin;
  } catch {
    return null;
  }
}

function hostOrigin(value: string): string | null {
  try {
    const url = new URL(`https://${value}`);
    const hostname = url.hostname.replace(/\.$/, '');
    return `${url.protocol}//${hostname}${url.port === '' ? '' : `:${url.port}`}`;
  } catch {
    return null;
  }
}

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
  if (normalizedOrigin(config.appUrl)?.startsWith('https://')) return true;
  const allowed = new Set(
    [config.appUrl, ...config.trustedOrigins]
      .map(normalizedOrigin)
      .filter((origin): origin is string => origin !== null),
  );
  const origin = request.headers.origin;
  if (typeof origin === 'string') {
    const normalized = normalizedOrigin(origin);
    if (normalized?.startsWith('https://') && allowed.has(normalized)) return true;
  }
  const host = request.headers.host;
  if (typeof host !== 'string') return false;
  const normalizedHost = hostOrigin(host);
  return normalizedHost !== null && allowed.has(normalizedHost);
}
