import { afterEach, describe, expect, it } from 'vitest';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createDb } from '../../src/db/client';
import { migrate } from '../../src/db/migrate';
import { listOutbound, recordOutbound } from '../../src/core/outbox';
import { conversations } from '../../src/db/schema';
import {
  githubCommentSender,
  parseGithubLink,
  parseSlackThread,
  selectSender,
  slackSender,
} from '../../src/core/live/senders';

const NOW = '2026-01-01T00:00:00.000Z';

interface Recorded {
  method: string;
  url: string;
  headers: IncomingMessage['headers'];
  body: string;
}

interface StubServer {
  baseUrl: string;
  requests: Recorded[];
  close: () => Promise<void>;
}

async function stubServer(
  handler: (request: Recorded, response: ServerResponse) => void,
): Promise<StubServer> {
  const requests: Recorded[] = [];
  const server: Server = createServer((incoming, response) => {
    let body = '';
    incoming.on('data', (chunk: Buffer) => {
      body += chunk.toString();
    });
    incoming.on('end', () => {
      const record: Recorded = {
        method: incoming.method ?? 'GET',
        url: incoming.url ?? '/',
        headers: incoming.headers,
        body,
      };
      requests.push(record);
      handler(record, response);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    requests,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}

function fixture() {
  const { sqlite, db } = createDb(':memory:');
  migrate(sqlite);
  sqlite
    .prepare(
      "insert into teams (id,name,slug,created_at) values ('t1','Acme','acme','2026-01-01T00:00:00.000Z')",
    )
    .run();
  sqlite
    .prepare(
      `insert into factories (id,uid,team_id,name,alias,created_at,updated_at)
       values ('f1','factory-1','t1','Payments','payments',?,?)`,
    )
    .run(NOW, NOW);
  sqlite
    .prepare(
      `insert into work_items (id,uid,factory_id,title,prompt,source_type,status,created_at,updated_at)
       values ('w1','wu1','f1','Fix the thing','Do it','WEBHOOK','ACTIVE',?,?)`,
    )
    .run(NOW, NOW);
  return { sqlite, db };
}

const servers: StubServer[] = [];

async function start(handler: (request: Recorded, response: ServerResponse) => void) {
  const server = await stubServer(handler);
  servers.push(server);
  return server;
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

describe('slackSender', () => {
  it('posts the message and accepts a JSON ok', async () => {
    const server = await start((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ ok: true, ts: '1700000000.000100' }));
    });

    await slackSender({ channel: 'C123', threadTs: '1700.1', baseUrl: server.baseUrl })({
      provider: 'slack',
      body: 'shipped',
      token: 'xoxb-test',
    });

    expect(server.requests).toHaveLength(1);
    const request = server.requests[0]!;
    expect(request.method).toBe('POST');
    expect(request.url).toBe('/chat.postMessage');
    expect(request.headers.authorization).toBe('Bearer xoxb-test');
    expect(JSON.parse(request.body)).toEqual({
      channel: 'C123',
      text: 'shipped',
      thread_ts: '1700.1',
    });
  });

  it('treats an HTTP 200 with ok:false as a failure', async () => {
    const server = await start((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ ok: false, error: 'channel_not_found' }));
    });

    await expect(
      slackSender({ channel: 'C123', baseUrl: server.baseUrl })({
        provider: 'slack',
        body: 'shipped',
        token: 'xoxb-test',
      }),
    ).rejects.toThrow(/channel_not_found/);
  });

  it('never echoes the token in the failure reason', async () => {
    const server = await start((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ ok: false, error: 'invalid_auth xoxb-secret' }));
    });

    await expect(
      slackSender({ channel: 'C123', baseUrl: server.baseUrl })({
        provider: 'slack',
        body: 'shipped',
        token: 'xoxb-secret',
      }),
    ).rejects.toThrow(/invalid_auth \*\*\*/);
  });
});

describe('githubCommentSender', () => {
  it('posts a comment to the issue', async () => {
    const server = await start((_request, response) => {
      response.writeHead(201, { 'content-type': 'application/json' });
      response.end('{}');
    });

    await githubCommentSender({ repo: 'acme/payments', number: 42, baseUrl: server.baseUrl })({
      provider: 'github',
      body: 'shipped in #43',
      token: 'ghp-test',
    });

    const request = server.requests[0]!;
    expect(request.url).toBe('/repos/acme/payments/issues/42/comments');
    expect(request.headers.authorization).toBe('Bearer ghp-test');
    expect(JSON.parse(request.body)).toEqual({ body: 'shipped in #43' });
  });

  it('keeps the provider message in the failure reason', async () => {
    const server = await start((_request, response) => {
      response.writeHead(403, { 'content-type': 'application/json' });
      response.end('{"message":"Resource not accessible by integration"}');
    });

    await expect(
      githubCommentSender({ repo: 'acme/payments', number: 42, baseUrl: server.baseUrl })({
        provider: 'github',
        body: 'shipped',
        token: 'ghp-test',
      }),
    ).rejects.toThrow(/status 403: Resource not accessible by integration/);
  });

  it('reports the status alone when the error body is not JSON', async () => {
    const server = await start((_request, response) => {
      response.writeHead(502, { 'content-type': 'text/html' });
      response.end('<html>Bad gateway</html>');
    });

    await expect(
      githubCommentSender({ repo: 'acme/payments', number: 42, baseUrl: server.baseUrl })({
        provider: 'github',
        body: 'shipped',
        token: 'ghp-test',
      }),
    ).rejects.toThrow(/status 502$/);
  });

  it('fails on a non-2xx status', async () => {
    const server = await start((_request, response) => {
      response.writeHead(403, { 'content-type': 'application/json' });
      response.end('{"message":"Resource not accessible"}');
    });

    await expect(
      githubCommentSender({ repo: 'acme/payments', number: 42, baseUrl: server.baseUrl })({
        provider: 'github',
        body: 'shipped',
        token: 'ghp-test',
      }),
    ).rejects.toThrow(/status 403/);
  });
});

describe('selectSender', () => {
  it('builds a GitHub sender from the intake link', () => {
    const selection = selectSender({
      sourceRef: { provider: 'github', link: 'https://github.com/acme/payments/issues/42' },
      config: { githubToken: 'ghp-test' },
      liveMode: true,
    });
    expect(selection?.provider).toBe('github');
    expect(selection?.token).toBe('ghp-test');
    expect(selection?.send).toBeTypeOf('function');
  });

  it('builds a Slack sender from the intake thread key', () => {
    const selection = selectSender({
      sourceRef: { provider: 'slack', thread: 'slack:C0123456789:1700000000.000100' },
      config: { slackBotToken: 'xoxb-test' },
      liveMode: true,
    });
    expect(selection?.provider).toBe('slack');
    expect(selection?.token).toBe('xoxb-test');
  });

  it('carries no credential or sender while live mode is off', () => {
    const selection = selectSender({
      sourceRef: { provider: 'slack', thread: 'slack:C0123456789:1700000000.000100' },
      config: { slackBotToken: 'xoxb-test' },
      liveMode: false,
    });
    expect(selection).toEqual({ provider: 'slack' });
  });

  it('reports a provider it has no sender for instead of skipping it', () => {
    // The item has an external target, so live mode must fail the send rather
    // than let the reply disappear (design D8).
    expect(
      selectSender({
        sourceRef: { provider: 'linear', link: 'https://linear.app/acme/issue/ABC-1' },
        config: {},
        liveMode: true,
      }),
    ).toEqual({ provider: 'linear', missing: 'sender' });
  });

  it('falls back to a failed send for a repo-only GitHub link', () => {
    // Intake records `https://github.com/owner/repo` when an event has no issue
    // number; the reply still has an external origin, so it must not vanish.
    expect(
      selectSender({
        sourceRef: { provider: 'github', link: 'https://github.com/acme/payments' },
        config: { githubToken: 'ghp-test' },
        liveMode: true,
      }),
    ).toEqual({ provider: 'github', missing: 'target' });
    expect(
      selectSender({
        sourceRef: { provider: 'slack', thread: 'C1' },
        config: { slackBotToken: 'xoxb-test' },
        liveMode: true,
      }),
    ).toEqual({ provider: 'slack', missing: 'target' });
    expect(
      selectSender({
        sourceRef: { provider: 'slack', thread: 'slack:channel:C0123456789' },
        config: { slackBotToken: 'xoxb-test' },
        liveMode: true,
      }),
    ).toEqual({ provider: 'slack', missing: 'target' });
  });

  it('ignores a work item with no external target at all', () => {
    expect(
      selectSender({ sourceRef: { provider: 'github' }, config: {}, liveMode: true }),
    ).toBeUndefined();
    expect(selectSender({ sourceRef: {}, config: {}, liveMode: true })).toBeUndefined();
  });

  it('parses a pull request link as well as an issue link', () => {
    expect(parseGithubLink('https://github.com/acme/payments/pull/7')).toEqual({
      repo: 'acme/payments',
      number: 7,
    });
    expect(parseGithubLink('not a link')).toBeUndefined();
    expect(parseSlackThread('slack:C0123456789:1700000000.000100')).toEqual({
      channel: 'C0123456789',
      threadTs: '1700000000.000100',
    });
    expect(parseSlackThread('C1')).toBeUndefined();
    // Intake's fallback for an event with no `ts` must not look like a target:
    // posting to channel "channel" would be a real request to Slack.
    expect(parseSlackThread('slack:channel:C0123456789')).toBeUndefined();
    expect(parseSlackThread('slack:C0123456789:1700000000')).toBeUndefined();
  });
});

describe('recordOutbound in live mode', () => {
  it('records FAILED when no sender is configured', async () => {
    const { db } = fixture();
    const result = await recordOutbound(db, {
      workItemId: 'w1',
      provider: 'slack',
      body: 'shipped',
      now: () => NOW,
      requireSend: true,
    });

    expect(result.status).toBe('FAILED');
    expect(listOutbound(db, 'w1')[0]!.error).toBe('sender not configured');
  });

  it('records FAILED when the credential is missing', async () => {
    const { db } = fixture();
    const result = await recordOutbound(db, {
      workItemId: 'w1',
      provider: 'slack',
      body: 'shipped',
      now: () => NOW,
      send: async () => undefined,
      requireSend: true,
    });

    expect(result.status).toBe('FAILED');
    expect(listOutbound(db, 'w1')[0]!.error).toBe('credential not configured');
  });

  it('writes the message and the outbox row in one audited transaction', async () => {
    const { db, sqlite } = fixture();
    const result = await recordOutbound(db, {
      workItemId: 'w1',
      provider: 'slack',
      body: 'shipped',
      role: 'USER',
      now: () => NOW,
      requireSend: true,
    });

    const messages = db.select().from(conversations).all();
    expect(messages).toHaveLength(1);
    expect(result.message.id).toBe(messages[0]!.id);
    expect(listOutbound(db, 'w1')[0]!.conversationId).toBe(result.message.id);
    // The outbox row shares the message's audit entry; it never gets its own.
    const audited = sqlite
      .prepare("select count(*) as n from audit_log where action = 'work_item.message.created'")
      .get() as { n: number };
    expect(audited.n).toBe(1);
  });

  it('records SENT when the send succeeds', async () => {
    const server = await start((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ ok: true }));
    });
    const { db } = fixture();
    const result = await recordOutbound(db, {
      workItemId: 'w1',
      provider: 'slack',
      body: 'shipped',
      now: () => NOW,
      token: 'xoxb-test',
      send: slackSender({ channel: 'C123', baseUrl: server.baseUrl }),
      requireSend: true,
    });

    expect(result.status).toBe('SENT');
    expect(server.requests).toHaveLength(1);
  });
});
