import { afterEach, describe, expect, it } from 'vitest';
import { createFactoryClient, FactoryApiError } from '../../src/sdk/client';
import { closeApp, loginAs, makeApp, type TestContext } from '../api/helpers';

const apps: TestContext[] = [];

afterEach(async () => {
  while (apps.length) {
    const ctx = apps.pop();
    if (ctx) await closeApp(ctx);
  }
});

interface RunningServer {
  ctx: TestContext;
  baseUrl: string;
  apiKey: string;
  cookie: string;
}

/**
 * A real listener, not `inject`: the SDK calls `fetch`, so the test has to
 * exercise a real socket to prove the paths, headers, and envelopes agree.
 */
async function startServer(): Promise<RunningServer> {
  const ctx = await makeApp();
  apps.push(ctx);
  await ctx.app.listen({ port: 0, host: '127.0.0.1' });
  const address = ctx.app.server.address();
  if (!address || typeof address === 'string') throw new Error('server did not bind a port');
  const baseUrl = `http://127.0.0.1:${address.port}`;

  const cookie = await loginAs(ctx.app, 'lin@acme.dev');
  const keyResponse = await ctx.app.inject({
    method: 'POST',
    url: '/api/app/api-keys',
    headers: { cookie },
    payload: { name: 'sdk-test' },
  });
  expect(keyResponse.statusCode).toBe(201);
  const { key } = keyResponse.json() as { key: string };
  return { ctx, baseUrl, apiKey: key, cookie };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

interface CapturedCall {
  url: string;
  init: RequestInit | undefined;
}

function capturingFetch(respond: () => Response): { calls: CapturedCall[]; fetchImpl: typeof fetch } {
  const calls: CapturedCall[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return respond();
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected the promise to reject');
}

describe('createFactoryClient against a live server', () => {
  it('returns the same factories the raw route returns for the same caller', async () => {
    const { baseUrl, apiKey, cookie } = await startServer();
    const raw = await fetch(`${baseUrl}/api/v1/factory`, { headers: { cookie } });
    expect(raw.status).toBe(200);
    const rawBody = (await raw.json()) as { data: Array<{ uid: string }> };

    const client = createFactoryClient({ baseUrl, apiKey });
    const factories = await client.factories.list();

    expect(factories.map((factory) => factory.uid)).toEqual(
      rawBody.data.map((factory) => factory.uid),
    );
    expect(factories.length).toBeGreaterThan(0);
  });

  it('round-trips a task through create and get', async () => {
    const { baseUrl, apiKey } = await startServer();
    const client = createFactoryClient({ baseUrl, apiKey });

    const created = await client.tasks.create('demo-payments', {
      title: 'SDK round trip',
      prompt: 'Prove the SDK can create and read a task',
    });
    expect(created.task.uid).toMatch(UUID_V4);

    const fetched = await client.tasks.get('demo-payments', created.task.uid);
    expect(fetched.task.uid).toBe(created.task.uid);
    expect(fetched.task.title).toBe('SDK round trip');
    expect(fetched.task.prompt).toBe('Prove the SDK can create and read a task');
    expect(Array.isArray(fetched.runs)).toBe(true);
  });

  it('pages tasks with nextCursor and returns different rows on the second call', async () => {
    const { baseUrl, apiKey } = await startServer();
    const client = createFactoryClient({ baseUrl, apiKey });

    const first = await client.tasks.list('demo-payments', { limit: 2 });
    expect(first.data).toHaveLength(2);
    expect(first.nextCursor).not.toBeNull();

    const second = await client.tasks.list('demo-payments', {
      limit: 2,
      cursor: first.nextCursor,
    });
    expect(second.data).toHaveLength(2);
    const firstUids = first.data.map((task) => task.uid);
    expect(second.data.map((task) => task.uid)).not.toEqual(firstUids);
    for (const task of second.data) expect(firstUids).not.toContain(task.uid);
  });

  it('raises resource_not_found with status 404 for a missing factory', async () => {
    const { baseUrl, apiKey } = await startServer();
    const client = createFactoryClient({ baseUrl, apiKey });

    const error = await rejection(client.factories.get('no-such-factory'));
    expect(error).toBeInstanceOf(FactoryApiError);
    expect(error).toMatchObject({ code: 'resource_not_found', status: 404 });
  });

  it('creates a run and reads its prompt back with runs.get', async () => {
    const { baseUrl, apiKey } = await startServer();
    const client = createFactoryClient({ baseUrl, apiKey });

    const prompt = 'Prove runs.get returns the prompt the caller asked for';
    const created = await client.runs.create({ factory_uid: 'demo-payments', prompt });

    const fetched = await client.runs.get(created.run.uid);
    expect(fetched.run.uid).toBe(created.run.uid);
    expect(fetched.run.prompt).toBe(prompt);
    expect(fetched.work_item_uid).toBe(created.work_item_uid);
  });

  it('reaches every remaining v1 route with the documented shape', async () => {
    const { baseUrl, apiKey } = await startServer();
    const client = createFactoryClient({ baseUrl, apiKey });

    const catalog = await client.schemas.catalog();
    expect(catalog.versions[0]?.version).toBe('v1alpha1');

    const scorers = await client.scorers.list('demo-payments');
    expect(Array.isArray(scorers)).toBe(true);

    const metrics = await client.metrics.get('demo-payments', {
      from: '2020-01-01',
      to: '2020-01-31',
    });
    expect(metrics.from).toBe('2020-01-01');
    expect(metrics.to).toBe('2020-01-31');

    const runs = await client.runs.list({ state: 'SUCCEEDED', limit: 2 });
    expect(Array.isArray(runs.data)).toBe(true);
    expect(runs.data.every((run) => run.status === 'SUCCEEDED')).toBe(true);

    const created = await client.runs.create({
      factory_uid: 'demo-payments',
      prompt: 'Start a run through the SDK',
    });
    expect(created.run.uid).toMatch(UUID_V4);
    expect(created.work_item_uid).toMatch(UUID_V4);
  });
});

describe('createFactoryClient with fetchImpl', () => {
  it('sends the API key and query parameters without a server', async () => {
    const { calls, fetchImpl } = capturingFetch(() => jsonResponse({ data: [], next_cursor: null }));
    const client = createFactoryClient({
      baseUrl: 'https://factory.example/',
      apiKey: 'wf_test_key',
      fetchImpl,
    });

    const page = await client.tasks.list('fac_1', { limit: 5, cursor: 'abc' });
    expect(page).toEqual({ data: [], nextCursor: null });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(
      'https://factory.example/api/v1/factory/fac_1/tasks?limit=5&cursor=abc',
    );
    const headers = calls[0]?.init?.headers as Record<string, string>;
    expect(headers.authorization).toBe('Bearer wf_test_key');
  });

  it('gets a run by id from the detail path', async () => {
    const { calls, fetchImpl } = capturingFetch(() =>
      jsonResponse({ run: { uid: 'run_1', prompt: 'hello' }, work_item_uid: 'wi_1' }),
    );
    const client = createFactoryClient({ baseUrl: 'https://factory.example', fetchImpl });

    const body = await client.runs.get('run/with space');
    expect(body).toEqual({ run: { uid: 'run_1', prompt: 'hello' }, work_item_uid: 'wi_1' });
    expect(calls[0]?.url).toBe(
      'https://factory.example/api/v1/agent/runs/run%2Fwith%20space',
    );
  });

  it('posts a follow-up to the run path with the prompt body', async () => {
    const { calls, fetchImpl } = capturingFetch(() => jsonResponse({ run: { uid: 'run_1' } }, 201));
    const client = createFactoryClient({ baseUrl: 'https://factory.example', fetchImpl });

    const body = await client.runs.followUp('run_1', 'please continue');
    expect(body).toEqual({ run: { uid: 'run_1' } });
    expect(calls[0]?.url).toBe('https://factory.example/api/v1/agent/runs/run_1/followups');
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ prompt: 'please continue' });
  });

  it('posts a retry to the run path without a body', async () => {
    const { calls, fetchImpl } = capturingFetch(() => jsonResponse({ run: { uid: 'run_1' } }, 201));
    const client = createFactoryClient({ baseUrl: 'https://factory.example', fetchImpl });

    const body = await client.runs.retry('run/with space');
    expect(body).toEqual({ run: { uid: 'run_1' } });
    expect(calls[0]?.url).toBe(
      'https://factory.example/api/v1/agent/runs/run%2Fwith%20space/retry',
    );
    expect(calls[0]?.init?.body).toBeUndefined();
  });

  it('converts a non-JSON body into internal_error, not SyntaxError', async () => {
    const { fetchImpl } = capturingFetch(
      () => new Response('<!doctype html><h1>gateway</h1>', { status: 200 }),
    );
    const client = createFactoryClient({ baseUrl: 'https://factory.example', fetchImpl });

    const error = await rejection(client.factories.list());
    expect(error).toBeInstanceOf(FactoryApiError);
    expect(error).not.toBeInstanceOf(SyntaxError);
    expect(error).toMatchObject({ code: 'internal_error' });
  });

  it('converts a network failure into network_error with status 0', async () => {
    const fetchImpl = (async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    const client = createFactoryClient({ baseUrl: 'https://factory.example', fetchImpl });

    const error = await rejection(client.factories.list());
    expect(error).toBeInstanceOf(FactoryApiError);
    expect(error).toMatchObject({ code: 'network_error', status: 0 });
  });
});
