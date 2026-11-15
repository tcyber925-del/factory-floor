import { desc, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { auditLog, secrets } from '../../src/db/schema';
import { closeApp, loginAs, makeApp } from './helpers';

describe('secret API', () => {
  it('creates, lists, reveals, rotates, and deletes a factory secret', async () => {
    const ctx = await makeApp();
    const cookie = await loginAs(ctx.app, 'lin@acme.dev');
    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/factories/demo-payments/secrets',
      headers: { cookie },
      payload: { name: 'DEPLOY_TOKEN', value: 'top-secret-value', description: 'Deploy' },
    });
    expect(created.statusCode).toBe(201);
    expect(created.json().secret.name).toBe('DEPLOY_TOKEN');
    // Creation is one of the two explicit moments where the plaintext is returned.
    expect(created.json().value).toBe('top-secret-value');
    expect(JSON.stringify(created.json().secret)).not.toContain('top-secret-value');

    const list = await ctx.app.inject({
      method: 'GET',
      url: '/api/app/factories/demo-payments/secrets',
      headers: { cookie },
    });
    expect(list.statusCode).toBe(200);
    const body = list.body;
    expect(body).not.toContain('top-secret-value');
    expect(body).not.toContain('ciphertext');

    const revealed = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/factories/demo-payments/secrets/${created.json().secret.id}/reveal`,
      headers: { cookie },
    });
    expect(revealed.statusCode).toBe(200);
    expect(revealed.json().value).toBe('top-secret-value');
    expect(revealed.headers['cache-control']).toBe('no-store');

    const rotated = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/app/factories/demo-payments/secrets/${created.json().secret.id}`,
      headers: { cookie },
      payload: { value: 'rotated-value' },
    });
    expect(rotated.statusCode).toBe(200);
    expect(revealed.json().value).toBe('top-secret-value');

    const revealAgain = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/factories/demo-payments/secrets/${created.json().secret.id}/reveal`,
      headers: { cookie },
    });
    expect(revealAgain.json().value).toBe('rotated-value');

    const audit = ctx.db.select().from(auditLog).orderBy(desc(auditLog.createdAt)).all();
    expect(JSON.stringify(audit)).not.toContain('top-secret-value');
    expect(JSON.stringify(audit)).not.toContain('rotated-value');

    const deleted = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/app/factories/demo-payments/secrets/${created.json().secret.id}`,
      headers: { cookie: await loginAs(ctx.app, 'ada@acme.dev') },
    });
    expect(deleted.statusCode).toBe(200);
    expect(ctx.db.select().from(secrets).where(eq(secrets.id, created.json().secret.id)).get()).toBeUndefined();
    await closeApp(ctx);
  });

  it('requires Editor to read secrets and Admin to delete', async () => {
    const ctx = await makeApp();
    const viewer = await loginAs(ctx.app, 'vic@acme.dev');
    const editor = await loginAs(ctx.app, 'lin@acme.dev');
    const admin = await loginAs(ctx.app, 'ada@acme.dev');

    const denied = await ctx.app.inject({
      method: 'GET', url: '/api/app/factories/demo-payments/secrets', headers: { cookie: viewer },
    });
    expect(denied.statusCode).toBe(403);

    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/factories/demo-payments/secrets',
      headers: { cookie: editor },
      payload: { name: 'DOCS_TOKEN', value: 'x' },
    });
    expect(created.statusCode).toBe(201);

    const deleteDenied = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/app/factories/demo-payments/secrets/${created.json().secret.id}`,
      headers: { cookie: editor },
    });
    expect(deleteDenied.statusCode).toBe(403);

    const deleted = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/app/factories/demo-payments/secrets/${created.json().secret.id}`,
      headers: { cookie: admin },
    });
    expect(deleted.statusCode).toBe(200);
    await closeApp(ctx);
  });

  it('attaches secrets to agents and rejects cross-factory secrets', async () => {
    const ctx = await makeApp();
    const cookie = await loginAs(ctx.app, 'lin@acme.dev');
    const secret = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/factories/demo-payments/secrets',
      headers: { cookie },
      payload: { name: 'AGENT_TOKEN', value: 'x' },
    });
    expect(secret.statusCode).toBe(201);

    const agent = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/factories/demo-payments/agents',
      headers: { cookie },
      payload: { name: 'agent-a', agentType: 'CUSTOM', model: 'auto' },
    });
    expect(agent.statusCode).toBe(201);

    const attached = await ctx.app.inject({
      method: 'PUT',
      url: `/api/app/factories/demo-payments/agents/${agent.json().agent.id}/secrets`,
      headers: { cookie },
      payload: { secretIds: [secret.json().secret.id] },
    });
    expect(attached.statusCode).toBe(200);
    expect(attached.json().secrets.map((item: { name: string }) => item.name)).toEqual(['AGENT_TOKEN']);
    expect(JSON.stringify(attached.json())).not.toContain('"value"');

    const docsAgent = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/factories/demo-docs/agents',
      headers: { cookie },
      payload: { name: 'docs-agent', agentType: 'CUSTOM', model: 'auto' },
    });
    const cross = await ctx.app.inject({
      method: 'PUT',
      url: `/api/app/factories/demo-docs/agents/${docsAgent.json().agent.id}/secrets`,
      headers: { cookie },
      payload: { secretIds: [secret.json().secret.id] },
    });
    expect(cross.statusCode).toBe(400);
    await closeApp(ctx);
  });

  it('validates secret names and duplicates', async () => {
    const ctx = await makeApp();
    const cookie = await loginAs(ctx.app, 'lin@acme.dev');
    const bad = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/factories/demo-payments/secrets',
      headers: { cookie },
      payload: { name: 'bad-name', value: 'x' },
    });
    expect(bad.statusCode).toBe(400);

    await ctx.app.inject({
      method: 'POST',
      url: '/api/app/factories/demo-payments/secrets',
      headers: { cookie },
      payload: { name: 'DUP', value: 'x' },
    });
    const duplicate = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/factories/demo-payments/secrets',
      headers: { cookie },
      payload: { name: 'DUP', value: 'y' },
    });
    expect(duplicate.statusCode).toBe(409);
    await closeApp(ctx);
  });
});
