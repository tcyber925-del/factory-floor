import type { FastifyRequest } from 'fastify';
import type { RuntimeConfig } from '../shared/config';

/**
 * `Secure` follows the request protocol, falling back to configured HTTPS
 * origins. A loopback APP_URL behind an HTTPS proxy therefore keeps a secure
 * cookie, while a mixed HTTP origin on the same deployment still works.
 */
export function secureSessionCookie(
  config: Pick<RuntimeConfig, 'appUrl' | 'trustedOrigins'>,
  request: Pick<FastifyRequest, 'protocol' | 'headers'>,
): boolean {
  if (request.protocol === 'https') return true;
  if (config.appUrl.toLowerCase().startsWith('https://')) return true;
  const host = request.headers.host?.toLowerCase();
  if (!host) return false;
  return config.trustedOrigins.some((origin) => origin.toLowerCase() === `https://${host}`);
}
