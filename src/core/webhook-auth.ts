import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

import { AppError } from '../shared/errors';
export type SignatureScheme =
  | 'github'
  | 'pagerduty'
  | 'sentry'
  | 'standard_webhooks'
  | 'stripe'
  | 'vercel'
  /** Slack Events API: HMAC-SHA256 over `v0:{timestamp}:{body}`, hex. */
  | 'slack'
  /** Linear: HMAC-SHA256 over the raw body, hex. */
  | 'linear'
  /** GitLab legacy secret token: a plain shared-secret compare, no HMAC. */
  | 'gitlab'
  /** Teams outgoing webhook: HMAC-SHA256 over the raw body, base64. */
  | 'teams'
  /** Jira admin webhook: `X-Hub-Signature: sha256=<hex>` over the raw body. */
  | 'jira'
  /** Azure DevOps: HTTP Basic credentials configured on the subscription. */
  | 'azure_devops';

export type AuthMode = 'token' | 'url_token' | 'signature';

export interface WebhookEndpointConfig {
  uid: string;
  authMode: AuthMode;
  /** SHA-256 of the URL token; the plaintext is never stored. */
  tokenHash: string;
  signatureScheme?: SignatureScheme | undefined;
  deliveryIdHeader?: string | undefined;
}

export type Headers = Record<string, string | string[] | undefined>;

export interface VerifyResult {
  ok: boolean;
  reason?: string;
}

const FAILED = (reason: string): VerifyResult => ({ ok: false, reason });

function header(headers: Headers, name: string): string | undefined {
  const value = headers[name] ?? headers[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  return left.length === right.length && timingSafeEqual(left, right);
}

function hmac(
  algorithm: 'sha256' | 'sha1',
  secret: string | Buffer,
  body: string | Buffer,
  encoding: 'hex' | 'base64',
) {
  // A Buffer is hashed as the exact bytes received. Decoding to a string first
  // would replace invalid UTF-8 with U+FFFD and change the digest, so a body
  // with such bytes could never verify against the provider's signature.
  return createHmac(algorithm, secret)
    .update(typeof body === 'string' ? Buffer.from(body, 'utf8') : body)
    .digest(encoding);
}

/**
 * A signed prefix followed by the body bytes exactly as they arrived.
 * Concatenating as strings would decode the body as UTF-8 first, and a body
 * that is not valid UTF-8 would verify against bytes the provider never signed.
 */
function prefixBytes(prefix: string, body: string | Buffer): Buffer {
  return Buffer.concat([
    Buffer.from(prefix, 'utf8'),
    typeof body === 'string' ? Buffer.from(body, 'utf8') : body,
  ]);
}

/**
 * §11.5 signature schemes. Every comparison is constant-time and every scheme
 * fails closed when its header is absent or the secret is missing.
 */
function verifySignature(
  scheme: SignatureScheme,
  headers: Headers,
  rawBody: string | Buffer,
  secret: string,
  nowMs: number,
): VerifyResult {
  switch (scheme) {
    case 'github': {
      const value = header(headers, 'x-hub-signature-256');
      if (value === undefined || !value.startsWith('sha256=')) return FAILED('missing signature');
      return safeEqual(value.slice('sha256='.length), hmac('sha256', secret, rawBody, 'hex'))
        ? { ok: true }
        : FAILED('signature mismatch');
    }

    case 'stripe': {
      const value = header(headers, 'stripe-signature');
      if (value === undefined) return FAILED('missing signature');
      const parts = new Map(
        value.split(',').map((part) => {
          const [key, ...rest] = part.split('=');
          return [key ?? '', rest.join('=')] as const;
        }),
      );
      const timestamp = parts.get('t');
      const v1 = parts.get('v1');
      if (timestamp === undefined || v1 === undefined) return FAILED('malformed signature');
      // Stripe's own tolerance is 5 minutes; a replay outside it is refused.
      const ageMs = Math.abs(nowMs - Number(timestamp) * 1000);
      if (!Number.isFinite(ageMs) || ageMs > STRIPE_TOLERANCE_MS) return FAILED('stale timestamp');
      return safeEqual(v1, hmac('sha256', secret, prefixBytes(`${timestamp}.`, rawBody), 'hex'))
        ? { ok: true }
        : FAILED('signature mismatch');
    }

    case 'standard_webhooks': {
      const id = header(headers, 'webhook-id');
      const timestamp = header(headers, 'webhook-timestamp');
      const signature = header(headers, 'webhook-signature');
      if (id === undefined || timestamp === undefined || signature === undefined) {
        return FAILED('missing signature');
      }
      const ageMs = Math.abs(nowMs - Number(timestamp) * 1000);
      if (!Number.isFinite(ageMs) || ageMs > STANDARD_WEBHOOKS_TOLERANCE_MS) {
        return FAILED('stale timestamp');
      }
      const expected = hmac('sha256', secret, prefixBytes(`${id}.${timestamp}.`, rawBody), 'base64');
      // The header may carry several space-separated `v1,<sig>` entries.
      const candidates = signature.split(' ').map((entry) => entry.split(',')[1] ?? '');
      return candidates.some((candidate) => safeEqual(candidate, expected))
        ? { ok: true }
        : FAILED('signature mismatch');
    }

    case 'vercel': {
      const value = header(headers, 'x-vercel-signature');
      if (value === undefined) return FAILED('missing signature');
      return safeEqual(value, hmac('sha1', secret, rawBody, 'hex'))
        ? { ok: true }
        : FAILED('signature mismatch');
    }

    case 'sentry': {
      const value = header(headers, 'sentry-hook-signature');
      if (value === undefined) return FAILED('missing signature');
      return safeEqual(value, hmac('sha256', secret, rawBody, 'hex'))
        ? { ok: true }
        : FAILED('signature mismatch');
    }

    case 'pagerduty': {
      const value = header(headers, 'x-pagerduty-signature');
      if (value === undefined) return FAILED('missing signature');
      const expected = hmac('sha256', secret, rawBody, 'hex');
      // PagerDuty sends `v1=<sig>` and may send several comma-separated.
      const candidates = value
        .split(',')
        .map((entry) => entry.trim())
        .filter((entry) => entry.startsWith('v1='))
        .map((entry) => entry.slice('v1='.length));
      return candidates.some((candidate) => safeEqual(candidate, expected))
        ? { ok: true }
        : FAILED('signature mismatch');
    }

    case 'slack': {
      const timestamp = header(headers, 'x-slack-request-timestamp');
      const value = header(headers, 'x-slack-signature');
      if (timestamp === undefined || value === undefined) return FAILED('missing signature');
      if (!value.startsWith('v0=')) return FAILED('malformed signature');
      const ageMs = Math.abs(nowMs - Number(timestamp) * 1000);
      if (!Number.isFinite(ageMs) || ageMs > SLACK_TOLERANCE_MS) return FAILED('stale timestamp');
      // Slack signs `v0:{timestamp}:{body}`; the version prefix is part of the
      // base string, not just the header.
      const expected = hmac('sha256', secret, prefixBytes(`v0:${timestamp}:`, rawBody), 'hex');
      return safeEqual(value.slice('v0='.length), expected)
        ? { ok: true }
        : FAILED('signature mismatch');
    }

    case 'linear': {
      const value = header(headers, 'linear-signature');
      if (value === undefined) return FAILED('missing signature');
      // Linear signs the raw body only; its timestamp header is not signed, so
      // it cannot be used for replay protection without a separate check.
      return safeEqual(value, hmac('sha256', secret, rawBody, 'hex'))
        ? { ok: true }
        : FAILED('signature mismatch');
    }

    case 'gitlab': {
      // GitLab's legacy token is the secret itself, echoed in a header, so this
      // is a constant-time compare rather than an HMAC. It is weaker by design
      // and is why the scheme is documented as such.
      const value = header(headers, 'x-gitlab-token');
      if (value === undefined) return FAILED('missing signature');
      return safeEqual(value, secret) ? { ok: true } : FAILED('token mismatch');
    }

    case 'teams': {
      // `Authorization: HMAC <base64>`; Teams base64-decodes the registration
      // token before using it as the key, so the digest is base64 too.
      const value = header(headers, 'authorization');
      if (value === undefined) return FAILED('missing authorization header');
      const [scheme, signature] = value.split(' ');
      if (scheme?.toUpperCase() !== 'HMAC' || signature === undefined) {
        return FAILED('unsupported authorization scheme');
      }
      // The key is the base64-decoded token as raw bytes; decoding it to a
      // string first would corrupt any non-UTF-8 byte.
      const expected = hmac('sha256', Buffer.from(secret, 'base64'), rawBody, 'base64');
      return safeEqual(signature, expected) ? { ok: true } : FAILED('signature mismatch');
    }

    case 'jira': {
      // Atlassian Connect apps receive a JWT, but a REST-registered admin
      // webhook sends a WebSub-style digest over the raw body.
      const value = header(headers, 'x-hub-signature');
      if (value === undefined || !value.startsWith('sha256=')) return FAILED('missing signature');
      return safeEqual(value.slice('sha256='.length), hmac('sha256', secret, rawBody, 'hex'))
        ? { ok: true }
        : FAILED('signature mismatch');
    }

    case 'azure_devops': {
      // Azure DevOps has no signature header; it sends the credentials chosen
      // when the subscription was created. The secret holds `user:password`.
      const value = header(headers, 'authorization');
      if (value === undefined) return FAILED('missing authorization header');
      const [scheme, token] = value.split(' ');
      if (scheme?.toLowerCase() !== 'basic' || token === undefined) {
        return FAILED('unsupported authorization scheme');
      }
      const expected = Buffer.from(secret, 'utf8').toString('base64');
      return safeEqual(token, expected) ? { ok: true } : FAILED('token mismatch');
    }

    default:
      return FAILED('unknown signature scheme');
  }
}

const STRIPE_TOLERANCE_MS = 5 * 60 * 1000;
/** Slack's documented replay window. */
const SLACK_TOLERANCE_MS = 5 * 60 * 1000;
const STANDARD_WEBHOOKS_TOLERANCE_MS = 5 * 60 * 1000;

export function verifyWebhook(
  endpoint: WebhookEndpointConfig,
  headers: Headers,
  rawBody: string | Buffer,
  secret: string | undefined,
  urlToken?: string,
  nowMs: number = Date.now(),
): VerifyResult {
  switch (endpoint.authMode) {
    case 'token': {
      if (secret === undefined || secret === '') return FAILED('no secret configured');
      const value = header(headers, 'authorization');
      if (value === undefined) return FAILED('missing authorization header');
      const [scheme, token] = value.split(' ');
      if (scheme?.toLowerCase() !== 'bearer' || token === undefined) {
        return FAILED('unsupported authorization scheme');
      }
      return safeEqual(token, secret) ? { ok: true } : FAILED('token mismatch');
    }

    case 'url_token': {
      if (urlToken === undefined) return FAILED('missing url token');
      // Compare digests, never the stored plaintext: the column holds a hash.
      const supplied = createHash('sha256').update(urlToken, 'utf8').digest('hex');
      return safeEqual(supplied, endpoint.tokenHash)
        ? { ok: true }
        : FAILED('token mismatch');
    }

    case 'signature': {
      if (endpoint.signatureScheme === undefined) return FAILED('no signature scheme configured');
      if (secret === undefined || secret === '') return FAILED('no secret configured');
      return verifySignature(endpoint.signatureScheme, headers, rawBody, secret, nowMs);
    }

    default:
      return FAILED('unknown auth mode');
  }
}

/**
 * Headers that carry a credential, or a provider's own signature, must never be
 * configured as the delivery-id source: doing so would log a secret in the
 * delivery table.
 */
const FORBIDDEN_DELIVERY_HEADERS = new Set([
  'authorization',
  'cookie',
  'proxy-authorization',
  'x-hub-signature',
  'x-hub-signature-256',
  'stripe-signature',
  'webhook-signature',
  'x-vercel-signature',
  'sentry-hook-signature',
  'x-pagerduty-signature',
  'x-slack-signature',
  'linear-signature',
  'x-gitlab-token',
  'x-hub-signature',
]);

const PROVIDER_DELIVERY_HEADERS = [
  'x-github-delivery',
  'x-gitlab-event-uuid',
  'x-request-id',
  'x-slack-event-id',
  'x-linear-delivery',
  'webhook-id',
];

export interface DeliveryIdInput {
  endpoint: WebhookEndpointConfig;
  headers: Headers;
  rawBody: string | Buffer;
}

/**
 * §11.5 delivery identity: the configured header, then a provider delivery
 * header, then `X-Warp-Delivery-Id`, then a digest of the body. A digest makes
 * an unlabelled sender idempotent on identical bodies, which is what a retry
 * is.
 */
export function deliveryIdFor(input: DeliveryIdInput): string {
  const configured = input.endpoint.deliveryIdHeader?.toLowerCase();
  if (configured !== undefined) {
    if (FORBIDDEN_DELIVERY_HEADERS.has(configured)) {
      // A 4xx, not a 500: the endpoint configuration is the caller's problem.
      throw new AppError(
        'invalid_request',
        `deliveryIdHeader "${configured}" could carry a credential; refusing to use it as a delivery id`,
        400,
      );
    }
    const value = header(input.headers, configured);
    if (value !== undefined && value !== '') return value;
  }

  for (const name of PROVIDER_DELIVERY_HEADERS) {
    const value = header(input.headers, name);
    if (value !== undefined && value !== '') return value;
  }

  const warp = header(input.headers, 'x-warp-delivery-id');
  if (warp !== undefined && warp !== '') return warp;

  return createHash('sha256').update(input.rawBody).digest('hex');
}
