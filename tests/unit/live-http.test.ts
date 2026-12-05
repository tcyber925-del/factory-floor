import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { liveRequest, readJson, redact } from '../../src/core/live/http';

let server: Server;
let baseUrl: string;

beforeAll(async () => {
  server = createServer((request, response) => {
    switch (request.url) {
      case '/json':
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ ok: true, value: 42 }));
        return;
      case '/error':
        response.writeHead(503, { 'content-type': 'text/plain' });
        response.end('upstream unavailable');
        return;
      case '/html':
        response.writeHead(200, { 'content-type': 'text/html' });
        response.end(`<html>${'x'.repeat(300)}SECRET_TAIL</html>`);
        return;
      case '/slow':
        return;
      default:
        response.writeHead(404);
        response.end('not found');
    }
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function captureError(error: unknown): Error {
  if (!(error instanceof Error)) throw new Error('expected an Error instance');
  return error;
}

describe('liveRequest', () => {
  it('returns status, headers and body for a 200 JSON response', async () => {
    const response = await liveRequest({ url: `${baseUrl}/json`, method: 'GET' });

    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toBe('application/json');
    expect(readJson<{ ok: boolean; value: number }>(response.body)).toEqual({
      ok: true,
      value: 42,
    });
  });

  it('returns a non-2xx status instead of throwing', async () => {
    const response = await liveRequest({
      url: `${baseUrl}/error`,
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });

    expect(response.status).toBe(503);
    expect(response.body).toBe('upstream unavailable');
  });

  it('aborts with a message naming the URL and the limit', async () => {
    const error = captureError(
      await liveRequest({
        url: `${baseUrl}/slow`,
        method: 'GET',
        timeoutMs: 100,
      }).catch((caught: unknown) => caught),
    );

    expect(error.message).toContain(`${baseUrl}/slow`);
    expect(error.message).toContain('timed out');
    expect(error.message).toContain('100ms');
  });

  it('does not echo a request header value in the timeout error', async () => {
    const error = captureError(
      await liveRequest({
        url: `${baseUrl}/slow`,
        method: 'GET',
        headers: { authorization: 'Bearer header-secret-value' },
        timeoutMs: 100,
      }).catch((caught: unknown) => caught),
    );

    expect(error.message).not.toContain('header-secret-value');
  });
});

describe('readJson', () => {
  it('names the body shape without echoing any of its content', async () => {
    const response = await liveRequest({ url: `${baseUrl}/html`, method: 'GET' });

    let caught: unknown;
    try {
      readJson(response.body);
    } catch (error) {
      caught = error;
    }

    const message = captureError(caught).message;
    expect(message).toContain('application/json');
    expect(message).toContain('HTML');
    expect(message).not.toContain('SECRET_TAIL');
    expect(message).not.toContain('<html>');
    expect(message).not.toContain('xxx');
  });

  it('never echoes a key a provider put in its error body', () => {
    let caught: unknown;
    try {
      readJson('upstream rejected: sk-live-abcdef123456');
    } catch (error) {
      caught = error;
    }

    const message = captureError(caught).message;
    expect(message).not.toContain('sk-live-abcdef123456');
    expect(message).toContain('non-JSON text');
  });

  it('throws for a non-JSON body without the full content', () => {
    let caught: unknown;
    try {
      readJson('not json at all');
    } catch (error) {
      caught = error;
    }

    expect(captureError(caught).message).toContain('non-JSON text');
  });
});

describe('redact', () => {
  it('replaces every occurrence of a secret', () => {
    expect(redact('key abc123 and abc123 again', ['abc123'])).toBe('key *** and *** again');
  });

  it('replaces every occurrence of multiple secrets', () => {
    expect(redact('one alpha two beta', ['alpha', 'beta'])).toBe('one *** two ***');
  });

  it('redacts a secret containing regex metacharacters', () => {
    expect(redact('token a+b*c? and a+b*c? end', ['a+b*c?'])).toBe('token *** and *** end');
  });

  it('ignores empty, undefined and null secrets', () => {
    expect(redact('one alpha two beta', ['alpha', undefined, null, '', 'beta'])).toBe(
      'one *** two ***',
    );
  });

  it('is a no-op when no secrets are supplied', () => {
    expect(redact('unchanged text', [])).toBe('unchanged text');
  });
});
