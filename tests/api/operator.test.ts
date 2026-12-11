import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { provisionOperator } from '../../src/cli/operator';
import { createWorkItem } from '../../src/core/work-items';
import { auditLog, teamMemberships, teams, users, workItems } from '../../src/db/schema';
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
