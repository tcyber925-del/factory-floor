import { describe, expect, it } from 'vitest';
import { redactUrlToken } from '../../src/server/app';

describe('log redaction: url_token webhooks', () => {
  it('masks the token segment', () => {
    expect(redactUrlToken('/webhooks/w/whuid_abc/super-secret-token')).toBe(
      '/webhooks/w/whuid_abc/[redacted]',
    );
  });

  it('masks the token but keeps a query string', () => {
    expect(redactUrlToken('/webhooks/w/whuid_abc/secret?x=1')).toBe(
      '/webhooks/w/whuid_abc/[redacted]?x=1',
    );
  });

  it('leaves a token-less webhook URL alone', () => {
    expect(redactUrlToken('/webhooks/w/whuid_abc')).toBe('/webhooks/w/whuid_abc');
  });

  it('leaves unrelated URLs alone', () => {
    expect(redactUrlToken('/api/factories/fac_1/work-items')).toBe(
      '/api/factories/fac_1/work-items',
    );
    expect(redactUrlToken('/webhooks/github')).toBe('/webhooks/github');
  });
});
