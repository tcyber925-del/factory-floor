import { describe, expect, it } from 'vitest';
import { normalizeHostOrigin, normalizeOrigin } from '../../src/shared/origin';

describe('normalizeOrigin', () => {
  it('keeps only the http(s) origin and lower-cases the host', () => {
    expect(normalizeOrigin('https://Public.Example/app?x=1')).toBe('https://public.example');
    expect(normalizeOrigin('http://localhost:3000/')).toBe('http://localhost:3000');
  });

  it('drops a trailing dot from the hostname', () => {
    expect(normalizeOrigin('https://public.example.:443')).toBe('https://public.example');
    expect(normalizeOrigin('https://public.example./app')).toBe('https://public.example');
  });

  it('rejects non-http(s) and malformed values', () => {
    expect(normalizeOrigin('file:///tmp/app')).toBeNull();
    expect(normalizeOrigin('not a url')).toBeNull();
    expect(normalizeOrigin('null')).toBeNull();
  });
});

describe('normalizeHostOrigin', () => {
  it('assumes https and drops a trailing dot', () => {
    expect(normalizeHostOrigin('public.example.')).toBe('https://public.example');
    expect(normalizeHostOrigin('public.example.:443')).toBe('https://public.example');
  });

  it('keeps a non-default port', () => {
    expect(normalizeHostOrigin('localhost:3000')).toBe('https://localhost:3000');
  });

  it('rejects a value that is not a host', () => {
    expect(normalizeHostOrigin('not a host')).toBeNull();
  });
});
