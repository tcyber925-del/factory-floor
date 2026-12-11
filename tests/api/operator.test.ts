import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { markUserReal, provisionOperator, readPassword } from '../../src/cli/operator';
import { resolveFactoryAccess } from '../../src/core/access';
import { newId } from '../../src/core/ids';
import { createSpecReview } from '../../src/core/orchestrator/gates';
import { demoTeamId, seed } from '../../src/core/seed';
import { createWorkItem, transitionWorkItem } from '../../src/core/work-items';
import { auditLog, factories, teamMemberships, teams, users, workItems } from '../../src/db/schema';
import { closeApp, loginAs, makeApp, type TestContext } from './helpers';

const apps: TestContext[] = [];

afterEach(async () => {
  while (apps.length) {
    const ctx = apps.pop();
    if (ctx) await closeApp(ctx);
  }
});

describe('operator provisioning', () => {
  it('creates a real operator that passes a live-mode human gate', async () => {
    const ctx = await makeApp({ demoMode: false, liveMode: true });
    apps.push(ctx);

    const result = provisionOperator(ctx.db, {
      email: 'Operator@Example.com',
      name: 'Live Operator',
      role: 'ADMIN',
      teamSlug: 'acme',
      password: 'correct horse battery staple',
    });

    const user = ctx.db.select().from(users).where(eq(users.id, result.userId)).get();
    expect(user?.email).toBe('operator@example.com');
    expect(user?.isSynthetic).toBe(false);
    expect(user?.isAgent).toBe(false);
    const membership = ctx.db
      .select()
      .from(teamMemberships)
      .where(eq(teamMemberships.userId, result.userId))
      .get();
    expect(membership?.role).toBe('ADMIN');
    const actions = ctx.db.select().from(auditLog).all().map((row) => row.action);
    expect(actions).toContain('operator.user.created');
    const membershipAudit = ctx.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'operator.team_membership.created'))
      .get();
    expect(membershipAudit?.subjectId).toBe(`${demoTeamId}:${result.userId}`);
    expect(JSON.parse(membershipAudit?.detail ?? '{}')).toMatchObject({
      teamId: demoTeamId,
      teamSlug: 'acme',
      userId: result.userId,
      role: 'ADMIN',
    });

    const cookie = await loginAs(
      ctx.app,
      'operator@example.com',
      'correct horse battery staple',
    );
    const item = createWorkItem(ctx.db, {
      factoryId: 'fac_demo_payments',
      requesterUserId: 'usr_sam',
      title: 'Operator cancels',
      prompt: 'Cancel this item to prove the live human gate.',
    });
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/work-items/${item.uid}/cancel`,
      headers: { cookie },
    });
    expect(response.statusCode).toBe(200);
    const after = ctx.db.select().from(workItems).where(eq(workItems.id, item.id)).get();
    expect(after?.stage).toBe('CANCELLED');
  });

  it('joins the demo team when --team is omitted so the operator sees demo factories', async () => {
    const ctx = await makeApp();
    apps.push(ctx);

    const result = provisionOperator(ctx.db, {
      email: 'default-team@example.com',
      name: 'Default Team',
      role: 'ADMIN',
      password: 'correct horse battery staple',
    });

    expect(result.teamSlug).toBe('acme');
    expect(result.teamId).toBe(demoTeamId);
    expect(result.teamCreated).toBe(false);
    const membership = ctx.db
      .select()
      .from(teamMemberships)
      .where(eq(teamMemberships.userId, result.userId))
      .get();
    expect(membership?.teamId).toBe(demoTeamId);

    const cookie = await loginAs(
      ctx.app,
      'default-team@example.com',
      'correct horse battery staple',
    );
    const factories = await ctx.app.inject({
      method: 'GET',
      url: '/api/app/factories',
      headers: { cookie },
    });
    expect(factories.statusCode).toBe(200);
    const visible = factories.json().factories as Array<{ uid: string }>;
    expect(visible.map((factory) => factory.uid)).toContain('demo-payments');
  });

  it('bootstraps a genuinely fresh live database with a default team', async () => {
    const ctx = await makeApp({ demoMode: false, liveMode: true, seed: false });
    apps.push(ctx);
    expect(ctx.db.select().from(teams).all()).toHaveLength(0);

    const result = provisionOperator(ctx.db, {
      email: 'fresh@example.com',
      name: 'Fresh Operator',
      role: 'ADMIN',
      password: 'correct horse battery staple',
    });
    expect(result.teamSlug).toBe('default');
    expect(result.teamCreated).toBe(true);

    const cookie = await loginAs(ctx.app, 'fresh@example.com', 'correct horse battery staple');
    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/factories',
      headers: { cookie },
      payload: { name: 'Fresh Factory' },
    });
    expect(created.statusCode).toBe(201);
    const factory = created.json().factory as { uid: string };
    expect(resolveFactoryAccess(ctx.db, result.userId, factory.uid)?.role).toBe('ADMIN');
  });

  it('runs a live gate on a no-seed database with a manually created factory', async () => {
    const ctx = await makeApp({ demoMode: false, liveMode: true, seed: false });
    apps.push(ctx);

    const result = provisionOperator(ctx.db, {
      email: 'gate@example.com',
      name: 'Gate Operator',
      role: 'ADMIN',
      password: 'correct horse battery staple',
    });
    const cookie = await loginAs(ctx.app, 'gate@example.com', 'correct horse battery staple');

    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/factories',
      headers: { cookie },
      payload: { name: 'No Seed Factory' },
    });
    expect(created.statusCode).toBe(201);
    const factoryUid = (created.json().factory as { uid: string }).uid;
    const factory = ctx.db.select().from(factories).where(eq(factories.uid, factoryUid)).get();
    expect(factory).toBeTruthy();

    const item = createWorkItem(ctx.db, {
      factoryId: factory!.id,
      requesterUserId: result.userId,
      title: 'No-seed cancel',
      prompt: 'Cancel this item to prove the live gate on a fresh database.',
    });
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/work-items/${item.uid}/cancel`,
      headers: { cookie },
    });
    expect(response.statusCode).toBe(200);
    const after = ctx.db.select().from(workItems).where(eq(workItems.id, item.id)).get();
    expect(after?.stage).toBe('CANCELLED');
  });

  it('approves a spec on a no-seed live database with a provisioned operator', async () => {
    const ctx = await makeApp({ demoMode: false, liveMode: true, seed: false });
    apps.push(ctx);

    const result = provisionOperator(ctx.db, {
      email: 'spec@example.com',
      name: 'Spec Operator',
      role: 'ADMIN',
      password: 'correct horse battery staple',
    });
    const cookie = await loginAs(ctx.app, 'spec@example.com', 'correct horse battery staple');

    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/factories',
      headers: { cookie },
      payload: { name: 'No Seed Spec Factory' },
    });
    expect(created.statusCode).toBe(201);
    const factoryUid = (created.json().factory as { uid: string }).uid;
    const factory = ctx.db.select().from(factories).where(eq(factories.uid, factoryUid)).get();
    if (!factory) throw new Error('created factory not found');

    const item = createWorkItem(ctx.db, {
      factoryId: factory.id,
      requesterUserId: result.userId,
      title: 'No-seed spec approval',
      prompt: 'Approve this spec to prove the live gate on a fresh database.',
    });
    transitionWorkItem(ctx.db, ctx.events, {
      workItemId: item.id,
      actorUserId: null,
      toStage: 'SPEC',
      reason: 'triage done',
    });
    createSpecReview(ctx.db, {
      workItemId: item.id,
      runId: null,
      status: 'PENDING',
      requestedBy: result.userId,
    });
    transitionWorkItem(ctx.db, ctx.events, {
      workItemId: item.id,
      actorUserId: null,
      toCheckpoint: 'SPEC_APPROVAL',
      reason: 'awaiting spec approval',
    });

    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/work-items/${item.uid}/approve-spec`,
      headers: { cookie },
    });
    expect(response.statusCode).toBe(200);
    const after = ctx.db.select().from(workItems).where(eq(workItems.id, item.id)).get();
    expect(after?.stage).toBe('IMPLEMENT');
  });

  it('keeps a real operator on a demo email real across the demo seed', async () => {
    const ctx = await makeApp({ demoMode: false, liveMode: true, seed: false });
    apps.push(ctx);

    const result = provisionOperator(ctx.db, {
      email: 'ada@acme.dev',
      name: 'Real Ada',
      role: 'ADMIN',
      password: 'correct horse battery staple',
    });
    seed(ctx.db, { secretKey: Buffer.alloc(32, 7), dataDir: ctx.dataDir });

    const operator = ctx.db.select().from(users).where(eq(users.id, result.userId)).get();
    expect(operator?.isSynthetic).toBe(false);

    const cookie = await loginAs(ctx.app, 'ada@acme.dev', 'correct horse battery staple');
    const item = createWorkItem(ctx.db, {
      factoryId: 'fac_demo_payments',
      requesterUserId: result.userId,
      title: 'Real Ada cancels',
      prompt: 'Cancel this item to prove the live human gate survives the demo seed.',
    });
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/work-items/${item.uid}/cancel`,
      headers: { cookie },
    });
    expect(response.statusCode).toBe(200);
    const after = ctx.db.select().from(workItems).where(eq(workItems.id, item.id)).get();
    expect(after?.stage).toBe('CANCELLED');
  });

  it('marks a non-ULID demo fixture as synthetic on the next demo seed', async () => {
    const ctx = await makeApp({ demoMode: false, liveMode: true, seed: false });
    apps.push(ctx);

    ctx.db
      .insert(users)
      .values({
        id: 'usr_legacy_lin',
        name: 'Legacy Lin',
        email: 'lin@acme.dev',
        passwordHash: 'legacy-hash',
        avatarColor: '#000000',
        isAgent: false,
        isSynthetic: false,
        createdAt: new Date().toISOString(),
      })
      .run();
    seed(ctx.db, { secretKey: Buffer.alloc(32, 7), dataDir: ctx.dataDir });

    const legacy = ctx.db.select().from(users).where(eq(users.id, 'usr_legacy_lin')).get();
    expect(legacy?.isSynthetic).toBe(true);
    const marked = ctx.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'seed.user.marked_synthetic'))
      .all();
    expect(marked.some((row) => row.subjectId === 'usr_legacy_lin')).toBe(true);
  });

  it('creates the requested team when it does not exist yet', async () => {
    const ctx = await makeApp({ demoMode: false, liveMode: true });
    apps.push(ctx);

    const result = provisionOperator(ctx.db, {
      email: 'ops@example.com',
      name: 'Ops',
      role: 'FACTORY_USER',
      teamSlug: 'live-ops',
      password: 'correct horse battery staple',
    });

    expect(result.teamCreated).toBe(true);
    const team = ctx.db.select().from(teams).where(eq(teams.id, result.teamId)).get();
    expect(team?.slug).toBe('live-ops');
    const membership = ctx.db
      .select()
      .from(teamMemberships)
      .where(eq(teamMemberships.userId, result.userId))
      .get();
    expect(membership?.role).toBe('FACTORY_USER');
    expect(() =>
      provisionOperator(ctx.db, {
        email: 'ops@example.com',
        name: 'Duplicate',
        role: 'ADMIN',
        teamSlug: 'live-ops',
        password: 'correct horse battery staple',
      }),
    ).toThrow(/already exists/);
  });
});

describe('operator recovery', () => {
  function insertUser(
    ctx: TestContext,
    input: { id: string; email: string; isSynthetic: boolean; isAgent?: boolean },
  ): void {
    ctx.db
      .insert(users)
      .values({
        id: input.id,
        name: 'Recovery Target',
        email: input.email,
        passwordHash: 'legacy-hash',
        avatarColor: '#000000',
        isAgent: input.isAgent ?? false,
        isSynthetic: input.isSynthetic,
        createdAt: new Date().toISOString(),
      })
      .run();
  }

  it('flips a legacy demo-email account real without changing its password', async () => {
    const ctx = await makeApp({ demoMode: false, liveMode: true, seed: false });
    apps.push(ctx);
    insertUser(ctx, { id: 'usr_legacy_lin', email: 'lin@acme.dev', isSynthetic: true });

    const result = markUserReal(ctx.db, 'Lin@Acme.dev');
    expect(result.wasSynthetic).toBe(true);

    const user = ctx.db.select().from(users).where(eq(users.id, 'usr_legacy_lin')).get();
    expect(user?.isSynthetic).toBe(false);
    expect(user?.passwordHash).toBe('legacy-hash');
    const audit = ctx.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'operator.user.marked_real'))
      .get();
    expect(audit?.subjectId).toBe('usr_legacy_lin');
    expect(JSON.parse(audit?.detail ?? '{}')).toMatchObject({
      email: 'lin@acme.dev',
      wasSynthetic: true,
    });
  });

  it('survives the next demo seed for a legacy non-ULID account', async () => {
    const ctx = await makeApp({ demoMode: false, liveMode: true, seed: false });
    apps.push(ctx);
    insertUser(ctx, { id: 'usr_legacy_lin', email: 'lin@acme.dev', isSynthetic: true });

    markUserReal(ctx.db, 'lin@acme.dev');
    seed(ctx.db, { secretKey: Buffer.alloc(32, 7), dataDir: ctx.dataDir });

    const user = ctx.db.select().from(users).where(eq(users.id, 'usr_legacy_lin')).get();
    expect(user?.isSynthetic).toBe(false);
    const marked = ctx.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'seed.user.marked_synthetic'))
      .all();
    expect(marked.some((row) => row.subjectId === 'usr_legacy_lin')).toBe(false);
  });

  it('refuses a canonical demo identity', async () => {
    const ctx = await makeApp({ demoMode: false, liveMode: true, seed: false });
    apps.push(ctx);
    insertUser(ctx, { id: 'usr_ada', email: 'ada@acme.dev', isSynthetic: true });

    expect(() => markUserReal(ctx.db, 'ada@acme.dev')).toThrow(/canonical demo identity/);
    const user = ctx.db.select().from(users).where(eq(users.id, 'usr_ada')).get();
    expect(user?.isSynthetic).toBe(true);
    expect(
      ctx.db
        .select()
        .from(auditLog)
        .where(eq(auditLog.action, 'operator.user.marked_real'))
        .all(),
    ).toHaveLength(0);
  });

  it('refuses a row the seed owns', async () => {
    const ctx = await makeApp({ demoMode: false, liveMode: true, seed: false });
    apps.push(ctx);
    insertUser(ctx, { id: 'usr_legacy_seeded', email: 'seeded@acme.dev', isSynthetic: true });
    ctx.db
      .insert(auditLog)
      .values({
        id: newId.audit(),
        actorUserId: null,
        action: 'seed.user.created',
        subjectType: 'user',
        subjectId: 'usr_legacy_seeded',
        detail: '{}',
        createdAt: new Date().toISOString(),
      })
      .run();

    expect(() => markUserReal(ctx.db, 'seeded@acme.dev')).toThrow(/seed-owned/);
    const user = ctx.db
      .select()
      .from(users)
      .where(eq(users.id, 'usr_legacy_seeded'))
      .get();
    expect(user?.isSynthetic).toBe(true);
    expect(
      ctx.db
        .select()
        .from(auditLog)
        .where(eq(auditLog.action, 'operator.user.marked_real'))
        .all(),
    ).toHaveLength(0);
  });

  it('refuses a non-legacy prefixed-ULID row', async () => {
    const ctx = await makeApp({ demoMode: false, liveMode: true, seed: false });
    apps.push(ctx);
    insertUser(ctx, { id: newId.user(), email: 'ulid@example.com', isSynthetic: true });

    expect(() => markUserReal(ctx.db, 'ulid@example.com')).toThrow(/non-legacy account/);
  });

  it('protects an already-real legacy account and survives the next demo seed', async () => {
    const ctx = await makeApp({ demoMode: false, liveMode: true, seed: false });
    apps.push(ctx);
    insertUser(ctx, { id: 'usr_legacy_lin', email: 'lin@acme.dev', isSynthetic: false });

    const result = markUserReal(ctx.db, 'lin@acme.dev');
    expect(result.wasSynthetic).toBe(false);
    const user = ctx.db.select().from(users).where(eq(users.id, 'usr_legacy_lin')).get();
    expect(user?.isSynthetic).toBe(false);
    expect(user?.passwordHash).toBe('legacy-hash');
    const protection = ctx.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'operator.user.protected_real'))
      .get();
    expect(protection?.subjectId).toBe('usr_legacy_lin');
    expect(JSON.parse(protection?.detail ?? '{}')).toMatchObject({
      email: 'lin@acme.dev',
      wasSynthetic: false,
    });
    expect(
      ctx.db
        .select()
        .from(auditLog)
        .where(eq(auditLog.action, 'operator.user.marked_real'))
        .all(),
    ).toHaveLength(0);

    seed(ctx.db, { secretKey: Buffer.alloc(32, 7), dataDir: ctx.dataDir });
    const after = ctx.db.select().from(users).where(eq(users.id, 'usr_legacy_lin')).get();
    expect(after?.isSynthetic).toBe(false);
    const demoted = ctx.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'seed.user.marked_synthetic'))
      .all();
    expect(demoted.some((row) => row.subjectId === 'usr_legacy_lin')).toBe(false);
  });

  it.each([
    {
      name: 'canonical demo identity',
      id: 'usr_ada',
      email: 'ada@acme.dev',
      seedOwned: false,
      error: /canonical demo identity/,
    },
    {
      name: 'prefixed-ULID row',
      id: newId.user(),
      email: 'ulid-real@example.com',
      seedOwned: false,
      error: /non-legacy account/,
    },
    {
      name: 'seed-owned row',
      id: 'usr_legacy_seeded_real',
      email: 'seeded-real@acme.dev',
      seedOwned: true,
      error: /seed-owned/,
    },
  ])('refuses an already-real $name', async ({ id, email, seedOwned, error }) => {
    const ctx = await makeApp({ demoMode: false, liveMode: true, seed: false });
    apps.push(ctx);
    insertUser(ctx, { id, email, isSynthetic: false });
    if (seedOwned) {
      ctx.db
        .insert(auditLog)
        .values({
          id: newId.audit(),
          actorUserId: null,
          action: 'seed.user.created',
          subjectType: 'user',
          subjectId: id,
          detail: '{}',
          createdAt: new Date().toISOString(),
        })
        .run();
    }

    expect(() => markUserReal(ctx.db, email)).toThrow(error);
    expect(
      ctx.db
        .select()
        .from(auditLog)
        .where(eq(auditLog.action, 'operator.user.protected_real'))
        .all(),
    ).toHaveLength(0);
  });

  it('refuses an agent row and mutates nothing', async () => {
    const ctx = await makeApp({ demoMode: false, liveMode: true, seed: false });
    apps.push(ctx);
    insertUser(ctx, {
      id: 'usr_legacy_bot',
      email: 'bot@acme.dev',
      isSynthetic: true,
      isAgent: true,
    });

    expect(() => markUserReal(ctx.db, 'bot@acme.dev')).toThrow(/agent row/);
    const user = ctx.db.select().from(users).where(eq(users.id, 'usr_legacy_bot')).get();
    expect(user?.isSynthetic).toBe(true);
    expect(
      ctx.db
        .select()
        .from(auditLog)
        .where(eq(auditLog.action, 'operator.user.marked_real'))
        .all(),
    ).toHaveLength(0);
  });

  it('rejects an unknown email', async () => {
    const ctx = await makeApp({ demoMode: false, liveMode: true, seed: false });
    apps.push(ctx);
    expect(() => markUserReal(ctx.db, 'nobody@example.com')).toThrow(/No user/);
  });
});

describe('operator password input', () => {
  it('trims the environment variable the same way as piped stdin', async () => {
    const previous = process.env.TEST_OPERATOR_PASSWORD;
    process.env.TEST_OPERATOR_PASSWORD = '  correct horse battery staple \n';
    try {
      await expect(readPassword('TEST_OPERATOR_PASSWORD')).resolves.toBe(
        'correct horse battery staple',
      );
    } finally {
      if (previous === undefined) delete process.env.TEST_OPERATOR_PASSWORD;
      else process.env.TEST_OPERATOR_PASSWORD = previous;
    }
  });
});
