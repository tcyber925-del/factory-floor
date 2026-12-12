import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WorkerStatus } from '../../src/core/orchestrator/worker';
import { closeApp, loginAs, makeApp, type TestContext } from './helpers';

const apps: TestContext[] = [];
const dirs: string[] = [];

afterEach(async () => {
  while (apps.length) {
    const ctx = apps.pop();
    if (ctx) await closeApp(ctx);
  }
  while (dirs.length) {
    const dir = dirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('health and security', () => {
  it('reports degraded health when the worker and scheduler are not started', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const response = await ctx.app.inject({ method: 'GET', url: '/api/health' });
    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({
      status: 'degraded',
      db: 'ok',
      worker: 'stopped',
      scheduler: 'stopped',
      schedulerLastTickAt: null,
      demoMode: true,
    });
  });

  it('derives the overall status from the injected worker and scheduler states', async () => {
    let worker: WorkerStatus = 'idle';
    let scheduler: 'stopped' | 'idle' | 'running' = 'idle';
    let lastTickAt: string | null = null;
    const ctx = await makeApp({
      workerStatus: () => worker,
      schedulerStatus: () => scheduler,
      schedulerLastTickAt: () => lastTickAt,
    });
    apps.push(ctx);

    const idle = await ctx.app.inject({ method: 'GET', url: '/api/health' });
    expect(idle.statusCode).toBe(200);
    expect(idle.json()).toMatchObject({
      status: 'ok',
      worker: 'idle',
      scheduler: 'idle',
      schedulerLastTickAt: null,
    });

    worker = 'running';
    scheduler = 'running';
    lastTickAt = '2026-12-11T12:00:00.000Z';
    const running = await ctx.app.inject({ method: 'GET', url: '/api/health' });
    expect(running.statusCode).toBe(200);
    expect(running.json()).toMatchObject({
      status: 'ok',
      worker: 'running',
      scheduler: 'running',
      schedulerLastTickAt: '2026-12-11T12:00:00.000Z',
    });

    worker = 'stopping';
    scheduler = 'idle';
    const stopping = await ctx.app.inject({ method: 'GET', url: '/api/health' });
    expect(stopping.statusCode).toBe(503);
    expect(stopping.json()).toMatchObject({
      status: 'degraded',
      worker: 'stopping',
      scheduler: 'idle',
    });

    worker = 'stopped';
    scheduler = 'idle';
    const stoppedWorker = await ctx.app.inject({ method: 'GET', url: '/api/health' });
    expect(stoppedWorker.statusCode).toBe(503);
    expect(stoppedWorker.json()).toMatchObject({
      status: 'degraded',
      worker: 'stopped',
      scheduler: 'idle',
    });

    worker = 'idle';
    scheduler = 'stopped';
    const stoppedScheduler = await ctx.app.inject({ method: 'GET', url: '/api/health' });
    expect(stoppedScheduler.statusCode).toBe(503);
    expect(stoppedScheduler.json()).toMatchObject({
      status: 'degraded',
      worker: 'idle',
      scheduler: 'stopped',
    });
  });

  it('reports degraded health when the database probe fails', async () => {
    const ctx = await makeApp({
      workerStatus: () => 'idle',
      schedulerStatus: () => 'idle',
    });
    apps.push(ctx);
    vi.spyOn(ctx.sqlite, 'prepare').mockImplementation(() => {
      throw new Error('database unavailable');
    });

    const response = await ctx.app.inject({ method: 'GET', url: '/api/health' });
    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({
      status: 'degraded',
      db: 'error',
      worker: 'idle',
      scheduler: 'idle',
    });
  });

  it('reports why a live harness is unavailable, without an unknown status', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const response = await ctx.app.inject({ method: 'GET', url: '/api/health' });
    const body = response.json() as {
      harnesses: Record<string, string>;
      harnessReasons: Record<string, string>;
    };

    expect(Object.values(body.harnesses)).not.toContain('unknown');
    expect(body.harnesses.demo).toBe('available');
    expect(body.harnesses['claude-code']).toBe('unavailable');
    expect(body.harnessReasons['claude-code']).toContain('LIVE_MODE');
    expect(body.harnessReasons.openai).toContain('LIVE_MODE');
    expect(body.harnesses.openhands).toBe('unavailable');
    expect(body.harnessReasons.openhands).toContain('LIVE_MODE');
  });

  it('returns the error envelope for unknown routes', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const response = await ctx.app.inject({ method: 'GET', url: '/api/nope' });
    expect(response.statusCode).toBe(404);
    expect(response.json().error.code).toBe('resource_not_found');
  });

  it('reports a malformed payload as a client error in the error envelope', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/login',
      headers: { 'content-type': 'application/json' },
      payload: '{not json',
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('invalid_request');
  });

  it('rejects a cookie mutation from a foreign origin without deleting the session', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');
    const blocked = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/logout',
      headers: { cookie, origin: 'https://evil.example' },
    });
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().error.code).toBe('not_authorized');

    const me = await ctx.app.inject({
      method: 'GET',
      url: '/api/app/me',
      headers: { cookie },
    });
    expect(me.statusCode).toBe(200);
  });

  it('serves the built SPA and keeps API 404s JSON', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wf-web-'));
    dirs.push(dir);
    writeFileSync(join(dir, 'index.html'), '<!doctype html><div id="root"></div>');

    const ctx = await makeApp({ webRoot: dir });
    apps.push(ctx);

    const spa = await ctx.app.inject({ method: 'GET', url: '/' });
    expect(spa.statusCode).toBe(200);
    expect(spa.body).toContain('<div id="root">');

    const fallback = await ctx.app.inject({ method: 'GET', url: '/factories/demo-payments' });
    expect(fallback.statusCode).toBe(200);
    expect(fallback.body).toContain('<div id="root">');

    const api404 = await ctx.app.inject({ method: 'GET', url: '/api/nope' });
    expect(api404.statusCode).toBe(404);
    expect(api404.json().error.code).toBe('resource_not_found');
  });
});
