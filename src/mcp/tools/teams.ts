import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { writeAudit } from '../../core/audit';
import { newId } from '../../core/ids';
import { factories, runs, teams, teamMemberships } from '../../db/schema';
import { AppError } from '../../shared/errors';
import { runTool, uiLink, type ToolDeps } from './shared';

/** The demo funding allowance; the spec has no stored budget column. */
const DEMO_BUDGET_CENTS = 100_000;

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

export function registerTeamTools(server: McpServer, deps: ToolDeps): void {
  const { db, auth } = deps;

  server.registerTool(
    'list_teams',
    {
      title: 'List teams',
      description: 'The caller’s current team memberships.',
    },
    () =>
      runTool(() => {
        const memberships = db
          .select()
          .from(teamMemberships)
          .where(eq(teamMemberships.userId, auth.id))
          .all();
        const members = memberships.flatMap((membership) => {
          const team = db.select().from(teams).where(eq(teams.id, membership.teamId)).get();
          return team ? [{ ...team, role: membership.role }] : [];
        });
        return {
          teams: members,
          links: { ui: uiLink(deps.baseUrl, '/settings/teams') },
        };
      }),
  );

  server.registerTool(
    'create_team',
    {
      title: 'Create team',
      description: 'Create the caller’s first team during onboarding.',
      inputSchema: {
        name: z.string().min(1).max(80),
      },
    },
    ({ name }) =>
      runTool(() => {
        const existing = db
          .select()
          .from(teamMemberships)
          .where(eq(teamMemberships.userId, auth.id))
          .all();
        if (existing.length > 0) {
          throw new AppError(
            'conflict',
            'You already belong to a team; join it instead',
            409,
          );
        }

        const slug = slugify(name);
        if (!slug) throw new AppError('invalid_request', 'Team name must contain a letter or digit', 400);
        const clash = db.select().from(teams).where(eq(teams.slug, slug)).get();
        if (clash) throw new AppError('conflict', 'A team with this slug already exists', 409);

        const id = newId.team();
        const now = new Date().toISOString();
        db.transaction((tx) => {
          tx.insert(teams).values({ id, name, slug, createdAt: now }).run();
          tx.insert(teamMemberships).values({ teamId: id, userId: auth.id, role: 'ADMIN' }).run();
          writeAudit(tx, {
            actorUserId: auth.id,
            action: 'team.created',
            subjectType: 'team',
            subjectId: id,
            detail: { name, slug, source: 'mcp' },
          });
        });

        return {
          team: { id, name, slug, createdAt: now },
          role: 'ADMIN',
          links: { ui: uiLink(deps.baseUrl, '/settings/teams') },
        };
      }),
  );

  server.registerTool(
    'join_team',
    {
      title: 'Join team',
      description: 'Join a discovered team by id or slug. Joining twice is idempotent.',
      inputSchema: {
        team_id: z.string().min(1).optional(),
        slug: z.string().min(1).optional(),
      },
    },
    ({ team_id, slug }) =>
      runTool(() => {
        if (!team_id && !slug) {
          throw new AppError('invalid_request', 'Provide team_id or slug', 400);
        }
        const team = team_id
          ? db.select().from(teams).where(eq(teams.id, team_id)).get()
          : db.select().from(teams).where(eq(teams.slug, slug ?? '')).get();
        if (!team) throw new AppError('resource_not_found', 'Team not found', 404);

        const existing = db
          .select()
          .from(teamMemberships)
          .where(eq(teamMemberships.userId, auth.id))
          .all()
          .find((row) => row.teamId === team.id);
        if (existing) {
          return {
            team,
            role: existing.role,
            joined: false,
            links: { ui: uiLink(deps.baseUrl, '/settings/teams') },
          };
        }

        db.transaction((tx) => {
          tx.insert(teamMemberships)
            .values({ teamId: team.id, userId: auth.id, role: 'VIEWER' })
            .run();
          writeAudit(tx, {
            actorUserId: auth.id,
            action: 'team.member.joined',
            subjectType: 'team',
            subjectId: team.id,
            detail: { role: 'VIEWER', source: 'mcp' },
          });
        });

        return {
          team,
          role: 'VIEWER',
          joined: true,
          links: { ui: uiLink(deps.baseUrl, '/settings/teams') },
        };
      }),
  );

  server.registerTool(
    'get_team_funding_status',
    {
      title: 'Get team funding status',
      description: 'Demo funding status for a team the caller belongs to.',
      inputSchema: {
        team_id: z.string().min(1).optional(),
      },
    },
    ({ team_id }) =>
      runTool(() => {
        const memberships = db
          .select()
          .from(teamMemberships)
          .where(eq(teamMemberships.userId, auth.id))
          .all();
        const membership = team_id
          ? memberships.find((row) => row.teamId === team_id)
          : memberships[0];
        if (!membership) {
          throw new AppError('resource_not_found', 'Team not found', 404);
        }
        const team = db.select().from(teams).where(eq(teams.id, membership.teamId)).get();
        if (!team) throw new AppError('resource_not_found', 'Team not found', 404);

        const teamFactories = db
          .select()
          .from(factories)
          .where(eq(factories.teamId, team.id))
          .all()
          .map((row) => row.id);
        const teamRuns = teamFactories.length
          ? db.select().from(runs).where(inArray(runs.factoryId, teamFactories)).all()
          : [];
        const spentCents = teamRuns.reduce((total, run) => total + (run.costCents ?? 0), 0);

        return {
          team: { id: team.id, name: team.name, slug: team.slug },
          funding: {
            mode: 'demo',
            status: spentCents >= DEMO_BUDGET_CENTS ? 'exhausted' : 'funded',
            currency: 'USD',
            budget_cents: DEMO_BUDGET_CENTS,
            spent_cents: spentCents,
            remaining_cents: Math.max(0, DEMO_BUDGET_CENTS - spentCents),
          },
          links: { ui: uiLink(deps.baseUrl, '/settings/teams') },
        };
      }),
  );
}
