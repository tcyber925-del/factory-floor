import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { deliveryIdFor, verifyWebhook } from '../../src/core/webhook-auth';
import { AppError } from '../../src/shared/errors';
import type { WebhookEndpointConfig } from '../../src/core/webhook-auth';
import { hashToken } from '../../src/core/crypto';

const SECRET = 'whsec_test_secret';
const BODY = JSON.stringify({ action: 'opened', number: 7 });

function endpoint(overrides: Partial<WebhookEndpointConfig>): WebhookEndpointConfig {
  return {
    uid: 'wh_1',
    authMode: 'token',
    tokenHash: hashToken('url-token-plaintext'),
    signatureScheme: undefined,
    deliveryIdHeader: undefined,
    ...overrides,
  };
}

const hmacHex = (body: string, secret: string) =>
  createHmac('sha256', secret).update(body, 'utf8').digest('hex');
const hmacBase64 = (body: string, secret: string) =>
  createHmac('sha256', secret).update(body, 'utf8').digest('base64');
const hmacSha1Hex = (body: string, secret: string) =>
  createHmac('sha1', secret).update(body, 'utf8').digest('hex');
/** Timestamped schemes reject a signature older than their tolerance. */
const freshTimestamp = () => String(Math.floor(Date.now() / 1000));

describe('verifyWebhook: token mode', () => {
  it('accepts a matching bearer token', () => {
    const result = verifyWebhook(endpoint({ authMode: 'token' }), { authorization: `Bearer ${SECRET}` }, BODY, SECRET);
    expect(result.ok).toBe(true);
  });

  it('rejects a wrong bearer token', () => {
    const result = verifyWebhook(endpoint({ authMode: 'token' }), { authorization: 'Bearer nope' }, BODY, SECRET);
    expect(result.ok).toBe(false);
  });

  it('rejects a missing authorization header', () => {
    const result = verifyWebhook(endpoint({ authMode: 'token' }), {}, BODY, SECRET);
    expect(result.ok).toBe(false);
  });

  it('rejects a non-Bearer scheme', () => {
    const result = verifyWebhook(endpoint({ authMode: 'token' }), { authorization: `Basic ${SECRET}` }, BODY, SECRET);
    expect(result.ok).toBe(false);
  });

  it('rejects when no secret is configured', () => {
    const result = verifyWebhook(endpoint({ authMode: 'token' }), { authorization: `Bearer ${SECRET}` }, BODY, undefined);
    expect(result.ok).toBe(false);
  });
});

describe('verifyWebhook: url_token mode', () => {
  it('accepts the correct token', () => {
    const result = verifyWebhook(endpoint({ authMode: 'url_token' }), {}, BODY, SECRET, 'url-token-plaintext');
    expect(result.ok).toBe(true);
  });

  it('rejects a wrong token', () => {
    const result = verifyWebhook(endpoint({ authMode: 'url_token' }), {}, BODY, SECRET, 'wrong');
    expect(result.ok).toBe(false);
  });

  it('rejects a missing token', () => {
    const result = verifyWebhook(endpoint({ authMode: 'url_token' }), {}, BODY, SECRET);
    expect(result.ok).toBe(false);
  });

  it('compares the hash, so the stored plaintext is never used for comparison', () => {
    // A stored value that is not a hash of the supplied token must not pass,
    // even if it equals the token byte-for-byte.
    const result = verifyWebhook(
      endpoint({ authMode: 'url_token', tokenHash: 'url-token-plaintext' }),
      {},
      BODY,
      SECRET,
      'url-token-plaintext',
    );
    expect(result.ok).toBe(false);
  });
});

describe('verifyWebhook: signature schemes', () => {
  const sig = (scheme: WebhookEndpointConfig['signatureScheme'], headers: Record<string, string>) =>
    verifyWebhook(endpoint({ authMode: 'signature', signatureScheme: scheme }), headers, BODY, SECRET);

  it('accepts a GitHub sha256 signature', () => {
    expect(sig('github', { 'x-hub-signature-256': `sha256=${hmacHex(BODY, SECRET)}` }).ok).toBe(true);
  });

  it('rejects a wrong GitHub signature', () => {
    expect(sig('github', { 'x-hub-signature-256': `sha256=${hmacHex(BODY, 'wrong')}` }).ok).toBe(false);
  });

  it('verifies over the raw bytes, so a non-UTF-8 body still matches', () => {
    // 0xFF is not valid UTF-8. Decoding the body to a string first would
    // replace it with U+FFFD and change the digest, so a real provider body
    // containing such bytes could never verify.
    const bytes = Buffer.from([0x7b, 0x22, 0x61, 0x22, 0x3a, 0xff, 0x7d]);
    const expected = createHmac('sha256', SECRET).update(bytes).digest('hex');
    const result = verifyWebhook(
      endpoint({ authMode: 'signature', signatureScheme: 'github' }),
      { 'x-hub-signature-256': `sha256=${expected}` },
      bytes,
      SECRET,
    );
    expect(result.ok).toBe(true);
  });

  it.each([
    ['stripe', (bytes: Buffer, ts: string) => ({
      headers: { 'stripe-signature': `t=${ts},v1=${createHmac('sha256', SECRET).update(Buffer.concat([Buffer.from(`${ts}.`), bytes])).digest('hex')}` },
    })],
    ['slack', (bytes: Buffer, ts: string) => ({
      headers: { 'x-slack-request-timestamp': ts, 'x-slack-signature': `v0=${createHmac('sha256', SECRET).update(Buffer.concat([Buffer.from(`v0:${ts}:`), bytes])).digest('hex')}` },
    })],
    ['standard_webhooks', (bytes: Buffer, ts: string) => ({
      headers: {
        'webhook-id': 'msg_1',
        'webhook-timestamp': ts,
        'webhook-signature': `v1,${createHmac('sha256', SECRET).update(Buffer.concat([Buffer.from(`msg_1.${ts}.`), bytes])).digest('base64')}`,
      },
    })],
  ] as const)(
    'verifies %s over the raw bytes when the body is not valid UTF-8',
    (scheme, build) => {
      // These schemes sign a prefix plus the body. Building that base string
      // with a template literal coerces the Buffer to a UTF-8 string and
      // replaces invalid bytes with U+FFFD, so the digest would not match.
      const bytes = Buffer.from([0x7b, 0x22, 0x61, 0x22, 0x3a, 0xff, 0x7d]);
      const timestamp = String(Math.floor(Date.now() / 1000));
      const { headers } = build(bytes, timestamp);
      const result = verifyWebhook(
        endpoint({ authMode: 'signature', signatureScheme: scheme }),
        headers,
        bytes,
        SECRET,
        undefined,
        Date.now(),
      );
      expect(result.ok).toBe(true);
    },
  );

  it('rejects a non-UTF-8 body whose signature was computed over the decoded string', () => {
    const bytes = Buffer.from([0x7b, 0x22, 0x61, 0x22, 0x3a, 0xff, 0x7d]);
    // The old behaviour: sign the lossy decode. That must not be accepted.
    const decoded = createHmac('sha256', SECRET).update(bytes.toString('utf8'), 'utf8').digest('hex');
    const result = verifyWebhook(
      endpoint({ authMode: 'signature', signatureScheme: 'github' }),
      { 'x-hub-signature-256': `sha256=${decoded}` },
      bytes,
      SECRET,
    );
    expect(result.ok).toBe(false);
  });

  it('rejects a GitHub signature with no prefix', () => {
    expect(sig('github', { 'x-hub-signature-256': hmacHex(BODY, SECRET) }).ok).toBe(false);
  });

  it('accepts a Stripe t=...,v1=... signature', () => {
    const timestamp = freshTimestamp();
    const signed = `${timestamp}.${BODY}`;
    const v1 = hmacHex(signed, SECRET);
    expect(sig('stripe', { 'stripe-signature': `t=${timestamp},v1=${v1}` }).ok).toBe(true);
  });

  it('rejects a Stripe signature with a stale timestamp', () => {
    const timestamp = '1600000000';
    const v1 = hmacHex(`${timestamp}.${BODY}`, SECRET);
    expect(sig('stripe', { 'stripe-signature': `t=${timestamp},v1=${v1}` }).ok).toBe(false);
  });

  it('accepts a Standard Webhooks signature', () => {
    const id = 'msg_1';
    const timestamp = freshTimestamp();
    const signed = `${id}.${timestamp}.${BODY}`;
    const signature = `v1,${hmacBase64(signed, SECRET)}`;
    expect(
      sig('standard_webhooks', {
        'webhook-id': id,
        'webhook-timestamp': timestamp,
        'webhook-signature': signature,
      }).ok,
    ).toBe(true);
  });

  it('accepts a Vercel signature', () => {
    // Vercel signs with HMAC-SHA1, not SHA-256.
    expect(sig('vercel', { 'x-vercel-signature': hmacSha1Hex(BODY, SECRET) }).ok).toBe(true);
  });

  it('accepts a Sentry signature', () => {
    expect(sig('sentry', { 'sentry-hook-signature': hmacHex(BODY, SECRET) }).ok).toBe(true);
  });

  it('accepts a PagerDuty signature', () => {
    const header = `v1=${hmacHex(BODY, SECRET)}`;
    expect(sig('pagerduty', { 'x-pagerduty-signature': header }).ok).toBe(true);
  });

  it('rejects every scheme when the signature header is missing', () => {
    for (const scheme of [
      'github',
      'stripe',
      'standard_webhooks',
      'vercel',
      'sentry',
      'pagerduty',
      'slack',
      'linear',
      'gitlab',
      'teams',
      'jira',
      'azure_devops',
    ] as const) {
      expect(sig(scheme, {}).ok).toBe(false);
    }
  });

  it('accepts a Slack v0 signature over v0:{timestamp}:{body}', () => {
    const timestamp = freshTimestamp();
    const signature = `v0=${hmacHex(`v0:${timestamp}:${BODY}`, SECRET)}`;
    expect(
      sig('slack', { 'x-slack-request-timestamp': timestamp, 'x-slack-signature': signature }).ok,
    ).toBe(true);
  });

  it('rejects a Slack signature with a stale timestamp', () => {
    const timestamp = '1600000000';
    const signature = `v0=${hmacHex(`v0:${timestamp}:${BODY}`, SECRET)}`;
    expect(
      sig('slack', { 'x-slack-request-timestamp': timestamp, 'x-slack-signature': signature }).ok,
    ).toBe(false);
  });

  it('rejects a Slack signature computed over the body alone', () => {
    // Signing the bare body would let a captured signature be replayed with any
    // timestamp, so the version-and-timestamp prefix must be part of the input.
    const timestamp = freshTimestamp();
    const signature = `v0=${hmacHex(BODY, SECRET)}`;
    expect(
      sig('slack', { 'x-slack-request-timestamp': timestamp, 'x-slack-signature': signature }).ok,
    ).toBe(false);
  });

  it('accepts a Linear signature, which covers the raw body in hex', () => {
    expect(sig('linear', { 'linear-signature': hmacHex(BODY, SECRET) }).ok).toBe(true);
  });

  it('rejects a Linear signature made with another secret', () => {
    expect(sig('linear', { 'linear-signature': hmacHex(BODY, 'other') }).ok).toBe(false);
  });

  it('accepts a GitLab token, which is a plain shared-secret compare', () => {
    expect(sig('gitlab', { 'x-gitlab-token': SECRET }).ok).toBe(true);
  });

  it('rejects a wrong GitLab token', () => {
    expect(sig('gitlab', { 'x-gitlab-token': 'nope' }).ok).toBe(false);
  });

  it('accepts a Teams HMAC authorization header over the raw body', () => {
    const token = Buffer.from('teams-registration-token').toString('base64');
    const expected = createHmac('sha256', Buffer.from(token, 'base64'))
      .update(BODY, 'utf8')
      .digest('base64');
    const result = verifyWebhook(
      endpoint({ authMode: 'signature', signatureScheme: 'teams' }),
      { authorization: `HMAC ${expected}` },
      BODY,
      token,
    );
    expect(result.ok).toBe(true);
  });

  it('rejects a Teams header that is not the HMAC scheme', () => {
    const token = Buffer.from('teams-registration-token').toString('base64');
    const expected = createHmac('sha256', Buffer.from(token, 'base64'))
      .update(BODY, 'utf8')
      .digest('base64');
    expect(
      verifyWebhook(
        endpoint({ authMode: 'signature', signatureScheme: 'teams' }),
        { authorization: `Bearer ${expected}` },
        BODY,
        token,
      ).ok,
    ).toBe(false);
  });

  it('accepts a Jira admin webhook signature', () => {
    expect(sig('jira', { 'x-hub-signature': `sha256=${hmacHex(BODY, SECRET)}` }).ok).toBe(true);
  });

  it('rejects a Jira signature with no sha256 prefix', () => {
    expect(sig('jira', { 'x-hub-signature': hmacHex(BODY, SECRET) }).ok).toBe(false);
  });

  it('accepts Azure DevOps basic credentials', () => {
    const expected = Buffer.from(SECRET, 'utf8').toString('base64');
    expect(sig('azure_devops', { authorization: `Basic ${expected}` }).ok).toBe(true);
  });

  it('rejects Azure DevOps credentials that do not match', () => {
    const wrong = Buffer.from('other:creds', 'utf8').toString('base64');
    expect(sig('azure_devops', { authorization: `Basic ${wrong}` }).ok).toBe(false);
  });

  it('rejects a signature scheme that was never configured', () => {
    const result = verifyWebhook(
      endpoint({ authMode: 'signature', signatureScheme: undefined }),
      { 'x-hub-signature-256': `sha256=${hmacHex(BODY, SECRET)}` },
      BODY,
      SECRET,
    );
    expect(result.ok).toBe(false);
  });
});

describe('deliveryIdFor: identity chain', () => {
  it('prefers the configured header', () => {
    const id = deliveryIdFor({
      endpoint: endpoint({ deliveryIdHeader: 'x-my-delivery' }),
      headers: { 'x-my-delivery': 'from-config', 'x-github-delivery': 'from-provider' },
      rawBody: BODY,
    });
    expect(id).toBe('from-config');
  });

  it('refuses a credential-bearing header as a 4xx, not a plain error', () => {
    // The endpoint owner configured this, so it is their request error; a bare
    // `Error` surfaced as a 500.
    let thrown: unknown;
    try {
      deliveryIdFor({
        endpoint: endpoint({ deliveryIdHeader: 'authorization' }),
        headers: { authorization: 'Bearer secret' },
        rawBody: BODY,
      });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(AppError);
    expect((thrown as AppError).statusCode).toBe(400);
  });

  it('falls back to the provider delivery header', () => {
    const id = deliveryIdFor({
      endpoint: endpoint({}),
      headers: { 'x-github-delivery': 'from-provider' },
      rawBody: BODY,
    });
    expect(id).toBe('from-provider');
  });

  it('falls back to X-Warp-Delivery-Id', () => {
    const id = deliveryIdFor({
      endpoint: endpoint({}),
      headers: { 'x-warp-delivery-id': 'warp-id' },
      rawBody: BODY,
    });
    expect(id).toBe('warp-id');
  });

  it('falls back to the SHA-256 of the body', () => {
    const id = deliveryIdFor({ endpoint: endpoint({}), headers: {}, rawBody: BODY });
    expect(id).toMatch(/^[0-9a-f]{64}$/);
    // Deterministic for the same body.
    expect(deliveryIdFor({ endpoint: endpoint({}), headers: {}, rawBody: BODY })).toBe(id);
  });

  it('does not treat the configured header as a credential carrier', () => {
    // A configured header that would carry a credential is refused, so a
    // signature can never be mistaken for a delivery id.
    expect(() =>
      deliveryIdFor({
        endpoint: endpoint({ deliveryIdHeader: 'authorization' }),
        headers: { authorization: 'Bearer x' },
        rawBody: BODY,
      }),
    ).toThrow(/credential/i);
  });
});
