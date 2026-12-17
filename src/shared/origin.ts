/**
 * The http(s) origin of `value`, or null when it is not an absolute http(s)
 * URL. A trailing dot is a valid FQDN spelling, so it is dropped; both the
 * cookie policy and the cross-origin guard compare origins through this one
 * function.
 */
export function normalizeOrigin(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  const hostname = url.hostname.replace(/\.$/, '');
  return `${url.protocol}//${hostname}${url.port === '' ? '' : `:${url.port}`}`;
}

/**
 * The origin a `Host` header names, or null when it is not a host. The header
 * carries no scheme, so https is the assumed scheme: only the hostname and port
 * are compared.
 */
export function normalizeHostOrigin(value: string): string | null {
  try {
    const url = new URL(`https://${value}`);
    const hostname = url.hostname.replace(/\.$/, '');
    return `${url.protocol}//${hostname}${url.port === '' ? '' : `:${url.port}`}`;
  } catch {
    return null;
  }
}
