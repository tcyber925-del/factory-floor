// tests/api/factory-config.test.ts
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { syncFactoryFiles } from '../../src/core/definitions';
import { agents, factories, factoryFiles, repositories } from '../../src/db/schema';
import { closeApp, loginAs, makeApp } from './helpers';

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('factory configuration API', () => {
  it('creates a factory with repositories, default agents, and integrations', async () => {
    const ctx = await makeApp();
    const cookie = await loginAs(ctx.app, 'lin@acme.dev');
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/factories',
      headers: { cookie },
      payload: {
        name: 'Billing',
        alias: 'billing',
        description: 'Billing changes.',
        repositories: [{ owner: 'acme', name: 'billing-api', codeForge: 'GITHUB' }],
        agents: ['TRIAGE', 'IMPLEMENT', 'REVIEW'],
        integrations: ['GITHUB', 'SLACK'],
        agentDefaults: { model: 'auto' },
      },
    });
    expect(response.statusCode).toBe(201);
    const created = response.json().factory;
    expect(created.uid).toMatch(/^[0-9a-f-]{36}$/);
    expect(created.name).toBe('Billing');
    expect(created.settings.agentDefaults).toEqual({ model: 'auto' });
    expect(response.json().role).toBe('ADMIN');

    const rows = ctx.db.select().from(agents).where(eq(agents.factoryId, created.id)).all();
    expect(rows.map((row) => row.agentType).sort()).toEqual(['FOREMAN', 'IMPLEMENT', 'REVIEW', 'TRIAGE']);
    // `uid` is exposed to Warp-compatible clients, so every table's uid is UUID v4,
    // including `agents` — which used to receive a prefixed ULID by mistake.
    for (const row of rows) {
      expect(row.uid).toMatch(UUID_V4);
    }
    expect(ctx.db.select().from(repositories).where(eq(repositories.factoryId, created.id)).all()).toHaveLength(1);
    await closeApp(ctx);
  });

  it('rejects duplicate aliases and duplicate foremen', async () => {
    const ctx = await makeApp();
    const cookie = await loginAs(ctx.app, 'lin@acme.dev');
    const duplicate = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/factories',
      headers: { cookie },
      payload: { name: 'Payments 2', alias: 'payments', repositories: [] },
    });
    expect(duplicate.statusCode).toBe(409);

    // The demo seed applies the definition tree, so demo-payments already has a
    // FOREMAN. Creating another is rejected directly.
    const seededForeman = ctx.db
      .select()
      .from(agents)
      .where(eq(agents.factoryId, 'fac_demo_payments'))
      .all()
      .filter((row) => row.agentType === 'FOREMAN');
    expect(seededForeman).toHaveLength(1);

    const secondForeman = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/factories/demo-payments/agents',
      headers: { cookie },
      payload: { name: 'other-foreman', agentType: 'FOREMAN', model: 'auto' },
    });
    expect(secondForeman.statusCode).toBe(409);
    await closeApp(ctx);
  });

  it('manages repositories and keeps exactly one primary', async () => {
    const ctx = await makeApp();
    const cookie = await loginAs(ctx.app, 'lin@acme.dev');
    const first = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/factories/demo-payments/repositories',
      headers: { cookie },
      payload: { owner: 'acme', name: 'payments-extra', codeForge: 'GITHUB' },
    });
    expect(first.statusCode).toBe(201);
    const second = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/factories/demo-payments/repositories',
      headers: { cookie },
      payload: { owner: 'acme', name: 'payments-extra-2', codeForge: 'GITHUB' },
    });
    expect(second.statusCode).toBe(201);

    const promoted = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/app/factories/demo-payments/repositories/${second.json().repository.id}`,
      headers: { cookie },
      payload: { isPrimary: true },
    });
    expect(promoted.statusCode).toBe(200);
    const rows = ctx.db.select().from(repositories).where(eq(repositories.factoryId, 'fac_demo_payments')).all();
    expect(rows.filter((row) => row.isPrimary)).toHaveLength(1);
    expect(rows.find((row) => row.isPrimary)?.name).toBe('payments-extra-2');
    await closeApp(ctx);
  });

  it('creates and edits agents, routers, skills, runners, and environments', async () => {
    const ctx = await makeApp();
    const cookie = await loginAs(ctx.app, 'lin@acme.dev');
    const agent = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/factories/demo-payments/agents',
      headers: { cookie },
      payload: {
        name: 'release-captain',
        displayName: 'Release captain',
        agentType: 'CUSTOM',
        description: 'Cuts releases.',
        instructions: 'Prepare the release.',
        model: 'gpt-5',
      },
    });
    expect(agent.statusCode).toBe(201);

    const router = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/factories/demo-payments/routers',
      headers: { cookie },
      payload: {
        name: 'by-task-e2e',
        type: 'COMPLEXITY',
        default: 'gpt-5',
        routing: { easy: 'gpt-5-mini', medium: 'gpt-5', hard: 'claude-4.5-sonnet' },
      },
    });
    expect(router.statusCode).toBe(201);

    const badRouter = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/factories/demo-payments/routers',
      headers: { cookie },
      payload: { name: 'bad', type: 'COMPLEXITY', default: 'auto' },
    });
    expect(badRouter.statusCode).toBe(400);

    const skill = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/factories/demo-payments/skills',
      headers: { cookie },
      payload: { name: 'conventions', description: 'Shared.', content: '# Conventions' },
    });
    expect(skill.statusCode).toBe(201);

    const runner = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/factories/demo-payments/runners',
      headers: { cookie },
      payload: {
        name: 'linux-e2e',
        description: 'Linux',
        os: 'linux',
        arch: 'x86_64',
        vcpus: 4,
        memoryGb: 8,
        dockerImage: 'ubuntu:24.04',
        setupCommands: ['npm ci'],
      },
    });
    expect(runner.statusCode).toBe(201);

    const environment = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/factories/demo-payments/environments',
      headers: { cookie },
      payload: { name: 'e2e-env', description: 'E2E environment', setupCommands: ['npm ci'], envVars: { NODE_ENV: 'test' } },
    });
    expect(environment.statusCode).toBe(201);
    await closeApp(ctx);
  });

  it('never lets a Viewer or Factory user mutate configuration', async () => {
    const ctx = await makeApp();
    for (const email of ['vic@acme.dev', 'sam@acme.dev']) {
      const cookie = await loginAs(ctx.app, email);
      const response = await ctx.app.inject({
        method: 'PATCH',
        url: '/api/app/factories/demo-payments',
        headers: { cookie },
        payload: { name: 'Renamed' },
      });
      expect(response.statusCode).toBe(403);
    }
    await closeApp(ctx);
  });

  it('restricts access management and factory deletion to Admin', async () => {
    const ctx = await makeApp();
    const editor = await loginAs(ctx.app, 'lin@acme.dev');
    const admin = await loginAs(ctx.app, 'ada@acme.dev');

    const denied = await ctx.app.inject({
      method: 'PUT',
      url: '/api/app/factories/demo-payments/access/usr_vic',
      headers: { cookie: editor },
      payload: { role: 'EDITOR' },
    });
    expect(denied.statusCode).toBe(403);

    const deleteDenied = await ctx.app.inject({
      method: 'DELETE',
      url: '/api/app/factories/demo-docs',
      headers: { cookie: editor },
    });
    expect(deleteDenied.statusCode).toBe(403);

    const changed = await ctx.app.inject({
      method: 'PUT',
      url: '/api/app/factories/demo-payments/access/usr_vic',
      headers: { cookie: admin },
      payload: { role: 'EDITOR' },
    });
    expect(changed.statusCode).toBe(200);
    expect(changed.json().members.find((member: { userId: string }) => member.userId === 'usr_vic').role).toBe('EDITOR');

    const deleted = await ctx.app.inject({
      method: 'DELETE',
      url: '/api/app/factories/demo-docs',
      headers: { cookie: admin },
    });
    expect(deleted.statusCode).toBe(200);
    expect(ctx.db.select().from(factories).where(eq(factories.uid, 'demo-docs')).get()).toBeUndefined();
    await closeApp(ctx);
  });

  it('connects demo integrations only in demo mode and disconnects them', async () => {
    const ctx = await makeApp();
    const cookie = await loginAs(ctx.app, 'lin@acme.dev');
    const connected = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/factories/demo-payments/integrations',
      headers: { cookie },
      payload: { provider: 'SLACK', account: 'acme' },
    });
    expect(connected.statusCode).toBe(201);
    expect(connected.json().integration.status).toBe('SIMULATED');

    const listed = await ctx.app.inject({
      method: 'GET',
      url: '/api/app/factories/demo-payments/integrations',
      headers: { cookie },
    });
    expect(
      listed.json().integrations.some((item: { provider: string }) => item.provider === 'SLACK'),
    ).toBe(true);

    const removed = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/app/factories/demo-payments/integrations/${connected.json().integration.id}`,
      headers: { cookie },
    });
    expect(removed.statusCode).toBe(200);
    await closeApp(ctx);
  });

  it('switches demo users only when demo mode is on', async () => {
    const ctx = await makeApp();
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/switch-user',
      payload: { email: 'vic@acme.dev' },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().user.email).toBe('vic@acme.dev');
    expect(response.headers['set-cookie']).toBeTruthy();
    await closeApp(ctx);
  });

  it('rejects malformed agentDefaults and unknown factory settings', async () => {
    const ctx = await makeApp();
    const cookie = await loginAs(ctx.app, 'lin@acme.dev');

    const bothDefaults = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/factories',
      headers: { cookie },
      payload: {
        name: 'Both Defaults',
        repositories: [],
        agentDefaults: { model: 'auto', harness: { type: 'demo' } },
      },
    });
    expect(bothDefaults.statusCode).toBe(400);

    const unknownSetting = await ctx.app.inject({
      method: 'PATCH',
      url: '/api/app/factories/demo-payments',
      headers: { cookie },
      payload: { settings: { notARealSetting: true } },
    });
    expect(unknownSetting.statusCode).toBe(400);
    await closeApp(ctx);
  });

  it('keeps one primary repository and rejects duplicate or demoted-foreman input', async () => {
    const ctx = await makeApp();
    const cookie = await loginAs(ctx.app, 'lin@acme.dev');

    const twoPrimary = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/factories',
      headers: { cookie },
      payload: {
        name: 'Two Primary',
        repositories: [
          { owner: 'acme', name: 'one', isPrimary: true },
          { owner: 'acme', name: 'two', isPrimary: true },
        ],
      },
    });
    expect(twoPrimary.statusCode).toBe(201);
    const repoRows = ctx.db
      .select()
      .from(repositories)
      .where(eq(repositories.factoryId, twoPrimary.json().factory.id))
      .all();
    expect(repoRows.filter((row) => row.isPrimary)).toHaveLength(1);

    const duplicateRepos = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/factories',
      headers: { cookie },
      payload: {
        name: 'Duplicate Repos',
        repositories: [
          { owner: 'acme', name: 'same' },
          { owner: 'acme', name: 'same' },
        ],
      },
    });
    expect(duplicateRepos.statusCode).toBe(409);

    const aliasCollision = await ctx.app.inject({
      method: 'PATCH',
      url: '/api/app/factories/demo-payments',
      headers: { cookie },
      payload: { alias: 'DOCS' },
    });
    expect(aliasCollision.statusCode).toBe(409);

    // The demo seed already applied a definition tree, so demo-payments has a
    // FOREMAN; demoting it must be rejected (a factory always keeps one).
    const foreman = ctx.db
      .select()
      .from(agents)
      .where(eq(agents.factoryId, 'fac_demo_payments'))
      .all()
      .find((row) => row.agentType === 'FOREMAN');
    expect(foreman).toBeTruthy();
    const demoted = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/app/factories/demo-payments/agents/${foreman!.id}`,
      headers: { cookie },
      payload: { agentType: 'CUSTOM' },
    });
    expect(demoted.statusCode).toBe(409);
    await closeApp(ctx);
  });

  it('switches an agent between model and harness with one-sided PATCH payloads', async () => {
    const ctx = await makeApp();
    const cookie = await loginAs(ctx.app, 'lin@acme.dev');
    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/factories/demo-payments/agents',
      headers: { cookie },
      payload: { name: 'model-harness', agentType: 'CUSTOM', model: 'gpt-5' },
    });
    expect(created.statusCode).toBe(201);
    const agentId = created.json().agent.id;

    const blankModel = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/app/factories/demo-payments/agents/${agentId}`,
      headers: { cookie },
      payload: { model: '   ' },
    });
    expect(blankModel.statusCode).toBe(200);
    expect(blankModel.json().agent).toMatchObject({ model: null, harness: null });

    const modelAgain = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/app/factories/demo-payments/agents/${agentId}`,
      headers: { cookie },
      payload: { model: 'gpt-5' },
    });
    expect(modelAgain.statusCode).toBe(200);
    expect(modelAgain.json().agent).toMatchObject({ model: 'gpt-5', harness: null });

    // The web client sends only the selected side.
    const toHarness = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/app/factories/demo-payments/agents/${agentId}`,
      headers: { cookie },
      payload: { harness: 'openhands' },
    });
    expect(toHarness.statusCode).toBe(200);
    expect(toHarness.json().agent).toMatchObject({ model: null, harness: 'openhands' });

    const blankHarness = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/app/factories/demo-payments/agents/${agentId}`,
      headers: { cookie },
      payload: { harness: '   ' },
    });
    expect(blankHarness.statusCode).toBe(200);
    expect(blankHarness.json().agent).toMatchObject({ model: null, harness: null });

    const harnessAgain = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/app/factories/demo-payments/agents/${agentId}`,
      headers: { cookie },
      payload: { harness: 'openhands' },
    });
    expect(harnessAgain.statusCode).toBe(200);
    expect(harnessAgain.json().agent).toMatchObject({ model: null, harness: 'openhands' });

    const toModel = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/app/factories/demo-payments/agents/${agentId}`,
      headers: { cookie },
      payload: { model: 'gpt-5' },
    });
    expect(toModel.statusCode).toBe(200);
    expect(toModel.json().agent).toMatchObject({ model: 'gpt-5', harness: null });

    const whitespace = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/app/factories/demo-payments/agents/${agentId}`,
      headers: { cookie },
      payload: { model: '   ', harness: 'openhands' },
    });
    expect(whitespace.statusCode).toBe(200);
    expect(whitespace.json().agent).toMatchObject({ model: null, harness: 'openhands' });

    const both = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/app/factories/demo-payments/agents/${agentId}`,
      headers: { cookie },
      payload: { model: 'gpt-5', harness: 'openhands' },
    });
    expect(both.statusCode).toBe(400);
    expect(both.json().error.message).toMatch(/mutually exclusive/);

    const inherited = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/factories/demo-payments/agents',
      headers: { cookie },
      payload: { name: 'inherited-defaults', agentType: 'CUSTOM' },
    });
    expect(inherited.statusCode).toBe(201);
    const inheritedId = inherited.json().agent.id;
    const unrelated = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/app/factories/demo-payments/agents/${inheritedId}`,
      headers: { cookie },
      payload: { displayName: 'Inherited defaults' },
    });
    expect(unrelated.statusCode).toBe(200);
    expect(unrelated.json().agent).toMatchObject({ model: null, harness: null });

    const emptyModelKeepsHarness = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/app/factories/demo-payments/agents/${agentId}`,
      headers: { cookie },
      payload: { model: '' },
    });
    expect(emptyModelKeepsHarness.statusCode).toBe(200);
    expect(emptyModelKeepsHarness.json().agent).toMatchObject({ model: null, harness: 'openhands' });

    ctx.sqlite.prepare("update agents set model='', harness=null where id=?").run(agentId);
    const legacyModel = await ctx.app.inject({
      method: 'GET',
      url: `/api/app/factories/demo-payments/agents/${agentId}`,
      headers: { cookie },
    });
    expect(legacyModel.statusCode).toBe(200);
    expect(legacyModel.json().agent.model).toBeNull();
    await closeApp(ctx);
  });

  it('normalizes whitespace and rejects both sides on create', async () => {
    const ctx = await makeApp();
    const cookie = await loginAs(ctx.app, 'lin@acme.dev');
    const blank = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/factories/demo-payments/agents',
      headers: { cookie },
      payload: { name: 'blank-model', agentType: 'CUSTOM', model: '   ' },
    });
    expect(blank.statusCode).toBe(201);
    expect(blank.json().agent).toMatchObject({ model: null, harness: null });

    const both = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/factories/demo-payments/agents',
      headers: { cookie },
      payload: { name: 'both-sides', agentType: 'CUSTOM', model: 'gpt-5', harness: 'openhands' },
    });
    expect(both.statusCode).toBe(400);
    expect(both.json().error.message).toMatch(/mutually exclusive/);
    await closeApp(ctx);
  });

  it('clears a stale definition harness setting when switching to a model', async () => {
    const ctx = await makeApp();
    const cookie = await loginAs(ctx.app, 'lin@acme.dev');
    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/factories/demo-payments/agents',
      headers: { cookie },
      payload: {
        name: 'definition-harness',
        agentType: 'CUSTOM',
        harness: 'demo',
        settings: { harness: { type: 'oz' } },
      },
    });
    expect(created.statusCode).toBe(201);
    const agentId = created.json().agent.id;

    const switched = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/app/factories/demo-payments/agents/${agentId}`,
      headers: { cookie },
      payload: { model: 'gpt-5' },
    });
    expect(switched.statusCode).toBe(200);
    expect(switched.json().agent).toMatchObject({ model: 'gpt-5', harness: null });

    const file = ctx.db
      .select()
      .from(factoryFiles)
      .where(eq(factoryFiles.path, 'agents/definition-harness/agent.md'))
      .all()
      .find((row) => row.factoryId === 'fac_demo_payments');
    expect(file?.content).toContain('model: gpt-5');
    expect(file?.content).not.toContain('harness:');

    const toHarness = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/app/factories/demo-payments/agents/${agentId}`,
      headers: { cookie },
      payload: { harness: 'anthropic' },
    });
    expect(toHarness.statusCode).toBe(200);
    const harnessFile = ctx.db
      .select()
      .from(factoryFiles)
      .where(eq(factoryFiles.path, 'agents/definition-harness/agent.md'))
      .all()
      .find((row) => row.factoryId === 'fac_demo_payments');
    expect(harnessFile?.content).toContain('type: claude');
    expect(harnessFile?.content).not.toContain('model:');

    const staleModel = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/factories/demo-payments/agents',
      headers: { cookie },
      payload: {
        name: 'stale-model-setting',
        agentType: 'CUSTOM',
        model: 'gpt-5',
        settings: { harness: { type: 'oz' } },
      },
    });
    expect(staleModel.statusCode).toBe(201);
    const staleFile = ctx.db
      .select()
      .from(factoryFiles)
      .where(eq(factoryFiles.path, 'agents/stale-model-setting/agent.md'))
      .all()
      .find((row) => row.factoryId === 'fac_demo_payments');
    expect(staleFile?.content).not.toContain('harness:');

    const unrelated = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/app/factories/demo-payments/agents/${staleModel.json().agent.id}`,
      headers: { cookie },
      payload: { displayName: 'Stale model setting' },
    });
    expect(unrelated.statusCode).toBe(200);
    const staleFileAfter = ctx.db
      .select()
      .from(factoryFiles)
      .where(eq(factoryFiles.path, 'agents/stale-model-setting/agent.md'))
      .all()
      .find((row) => row.factoryId === 'fac_demo_payments');
    expect(staleFileAfter?.content).not.toContain('harness:');

    ctx.sqlite.prepare("update agents set model=null, harness=' openhands ', settings='{}' where id=?").run(agentId);
    ctx.db.transaction((tx) => syncFactoryFiles(tx, 'fac_demo_payments'));
    const legacyHarnessFile = ctx.db
      .select()
      .from(factoryFiles)
      .where(eq(factoryFiles.path, 'agents/definition-harness/agent.md'))
      .all()
      .find((row) => row.factoryId === 'fac_demo_payments');
    expect(legacyHarnessFile?.content).toContain('type: oz');

    ctx.sqlite
      .prepare("update agents set model='gpt-5', harness=null, settings='{\"harness\":{\"type\":\"oz\"}}' where id=?")
      .run(staleModel.json().agent.id);
    ctx.db.transaction((tx) => syncFactoryFiles(tx, 'fac_demo_payments'));
    const legacyModelFile = ctx.db
      .select()
      .from(factoryFiles)
      .where(eq(factoryFiles.path, 'agents/stale-model-setting/agent.md'))
      .all()
      .find((row) => row.factoryId === 'fac_demo_payments');
    expect(legacyModelFile?.content).toContain('model: gpt-5');
    expect(legacyModelFile?.content).not.toContain('harness:');
    await closeApp(ctx);
  });

  it('revokes an explicit admin override by falling back to the team role', async () => {
    const ctx = await makeApp();
    const admin = await loginAs(ctx.app, 'ada@acme.dev');
    const granted = await ctx.app.inject({
      method: 'PUT',
      url: '/api/app/factories/demo-payments/access/usr_ada',
      headers: { cookie: admin },
      payload: { role: 'ADMIN' },
    });
    expect(granted.statusCode).toBe(200);

    // The sole admin holds an explicit ADMIN override that mirrors the team
    // role; revoking it must not be rejected as "no admin left".
    const revoked = await ctx.app.inject({
      method: 'DELETE',
      url: '/api/app/factories/demo-payments/access/usr_ada',
      headers: { cookie: admin },
    });
    expect(revoked.statusCode).toBe(200);
    await closeApp(ctx);
  });
});
