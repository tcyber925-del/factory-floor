import { and, eq, inArray } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { createSession, validateSession } from '../../core/auth';
import { writeAudit } from '../../core/audit';
import {
  assertModelOrHarness,
  createDefaultAgents,
  DEFAULT_AGENT_TYPES,
  normalizeModelOrHarness,
} from '../../core/defaults';
import { officialHarness, syncFactoryFiles } from '../../core/definitions';
import { isRecord } from '../../core/normalizers/shared';
import { newId, uuid } from '../../core/ids';
import { atLeast, parseRole } from '../../core/rbac';
import type { Db } from '../../db/client';
import {
  agents,
  environments,
  factories,
  factoryMembers,
  integrations,
  repositories,
  routers,
  runners,
  skills,
  teamMemberships,
  users,
} from '../../db/schema';
import type { RuntimeConfig } from '../../shared/config';
import { AppError } from '../../shared/errors';
import { AGENT_TYPES, PROVIDERS, type AgentType, type Role } from '../../shared/types';
import { toFactoryDetail } from '../plugins/auth';
import { secureSessionCookie } from '../session-cookie';
import {
  toAgentDto,
  toEnvironmentDto,
  toIntegrationDto,
  toRepositoryDto,
  toRouterDto,
  toRunnerDto,
  toSkillDto,
} from '../projections';

type FactoryCtx = { id: string; uid: string; teamId: string; role: Role };

const NAME_RE = /^[a-z][a-z0-9_-]*$/;
const REPO_PART_RE = /^[A-Za-z0-9_.-]+$/;
const RUNNER_PAIRS: Record<string, true> = {
  'linux/aarch64': true,
  'linux/x86_64': true,
  'macos/aarch64': true,
  'windows/x86_64': true,
};
const AGENT_SETTING_KEYS = [
  'spawnableBy',
  'workerHost',
  'reasoningLevel',
  'computerUseModel',
  'idleTimeoutMinutes',
  'networkPolicy',
  'harness',
] as const;

const RepositoryBody = z.object({
  owner: z.string().regex(REPO_PART_RE),
  name: z.string().regex(REPO_PART_RE),
  codeForge: z.enum(PROVIDERS).default('GITHUB'),
  defaultBranch: z.string().min(1).default('main'),
  localPath: z.string().optional(),
  cloneUrl: z.string().url().optional(),
  isPrimary: z.boolean().optional(),
});

const AgentBody = z.object({
  name: z.string().regex(NAME_RE),
  displayName: z.string().min(1).max(80).optional(),
  agentType: z.enum(AGENT_TYPES).default('CUSTOM'),
  description: z.string().max(2000).optional(),
  instructions: z.string().max(20000).optional(),
  model: z.string().nullable().optional(),
  harness: z.string().nullable().optional(),
  runnerId: z.string().optional(),
  environmentId: z.string().optional(),
  enabled: z.boolean().default(true),
  settings: z.record(z.string(), z.unknown()).optional(),
  isDefault: z.boolean().default(false),
});

const RouterBody = z.object({
  name: z.string().regex(NAME_RE),
  description: z.string().max(2000).optional(),
  type: z.enum(['COMPLEXITY', 'PROMPT']),
  default: z.string().min(1),
  routing: z.unknown().optional(),
});

const SkillBody = z.object({
  name: z.string().regex(NAME_RE),
  description: z.string().max(2000).optional(),
  content: z.string().min(1).max(100_000),
  agentId: z.string().nullable().optional(),
});

const RunnerBody = z.object({
  name: z.string().regex(NAME_RE),
  description: z.string().max(2000).optional(),
  os: z.enum(['linux', 'macos', 'windows']),
  arch: z.enum(['aarch64', 'x86_64']),
  vcpus: z.number().int().min(1).max(64),
  memoryGb: z.number().int().min(1).max(256),
  dockerImage: z.string().optional(),
  macosVersion: z.enum(['14', '15', '26', '27']).optional(),
  setupCommands: z.array(z.string().max(2000)).max(50).default([]),
  enabled: z.boolean().default(true),
});

const EnvironmentBody = z.object({
  name: z.string().min(1).max(80),
  description: z.string().max(2000).optional(),
  image: z.string().optional(),
  repositories: z.array(z.string()).default([]),
  setupCommands: z.array(z.string().max(2000)).max(50).default([]),
  envVars: z.record(z.string(), z.string()).default({}),
});

const IntegrationBody = z.object({
  provider: z.enum(PROVIDERS),
  account: z.string().max(120).optional(),
});

const AccessBody = z.object({ role: z.enum(['ADMIN', 'EDITOR', 'FACTORY_USER', 'VIEWER']) });

const FactorySettingsBody = z
  .object({
    specApproval: z.enum(['required', 'auto', 'never']).optional(),
    prAuthorName: z.string().max(120).optional(),
    prAuthorEmail: z.string().email().optional(),
    restrictFollowupsToStarter: z.boolean().optional(),
    selfImprovement: z.record(z.string(), z.unknown()).optional(),
    networkPolicy: z.unknown().optional(),
    cloudProviders: z.unknown().optional(),
  })
  .strict();

const FactoryCreateBody = z.object({
  name: z.string().min(1).max(80),
  alias: z.string().min(1).max(60).optional(),
  description: z.string().max(500).optional(),
  avatar: z.string().max(40).optional(),
  teamId: z.string().optional(),
  repositories: z.array(RepositoryBody).max(20).default([]),
  agents: z.array(z.enum(AGENT_TYPES)).default([...DEFAULT_AGENT_TYPES]),
  integrations: z.array(z.enum(PROVIDERS)).default([]),
  agentDefaults: z
    .object({ model: z.string().optional(), harness: z.record(z.string(), z.unknown()).optional() })
    .refine((value) => (value.model === undefined) !== (value.harness === undefined), {
      message: 'agentDefaults must declare exactly one of model or harness',
    })
    .default({ model: 'auto' }),
});

const FactoryPatchBody = z.object({
  name: z.string().min(1).max(80).optional(),
  alias: z.string().min(1).max(60).optional(),
  description: z.string().max(500).optional(),
  avatar: z.string().max(40).optional(),
  analysisModel: z.string().nullable().optional(),
  settings: FactorySettingsBody.optional(),
});

const SwitchBody = z.object({ email: z.string().min(1) });

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

function pickKeys(source: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of keys) if (key in source) out[key] = source[key];
  return out;
}

function syncHarnessSetting(settings: Record<string, unknown>, model: string | null, harness: string | null): void {
  if (model || !harness) {
    delete settings.harness;
    return;
  }
  const type = officialHarness(harness);
  const current = isRecord(settings.harness) ? settings.harness : null;
  if (!current || current.type !== type) settings.harness = { type };
}

export function createFactoryConfigRoutes(deps: { db: Db; config: RuntimeConfig }) {
  const { db, config } = deps;

  return async function factoryConfigRoutes(app: FastifyInstance): Promise<void> {
    const requireUser = (request: FastifyRequest) => {
      const user = request.auth;
      if (!user) throw new AppError('authentication_required', 'Authentication required', 401);
      return user;
    };

    const scoped = async (
      request: FastifyRequest,
      uid: string,
      minimum: Role = 'VIEWER',
    ): Promise<FactoryCtx> => {
      const { factory, role } = await app.authorizeFactory(request, uid, minimum);
      return { id: factory.id, uid: factory.uid, teamId: factory.teamId, role };
    };

    const routerNames = (factoryId: string): string[] =>
      db.select().from(routers).where(eq(routers.factoryId, factoryId)).all().map((row) => row.name);

    const agentNames = (factoryId: string): string[] =>
      db.select().from(agents).where(eq(agents.factoryId, factoryId)).all().map((row) => row.name);

    const assertUnique = (condition: boolean, message: string): void => {
      if (condition) throw new AppError('conflict', message, 409);
    };

    // ---- Factory create / update / delete ----

    app.post('/api/app/factories', { preHandler: app.authenticate }, async (request, reply) => {
      const user = requireUser(request);
      const body = FactoryCreateBody.parse(request.body);

      const memberships = db
        .select()
        .from(teamMemberships)
        .where(eq(teamMemberships.userId, user.id))
        .all();
      let teamId = body.teamId;
      if (teamId) {
        const membership = memberships.find((row) => row.teamId === teamId);
        if (!membership || !atLeast(parseRole(membership.role), 'EDITOR')) {
          throw new AppError('not_authorized', 'You cannot create a factory in that team', 403);
        }
      } else {
        const candidate = memberships.find((row) => atLeast(parseRole(row.role), 'EDITOR'));
        if (!candidate) {
          throw new AppError('not_authorized', 'You need editor access to create a factory', 403);
        }
        teamId = candidate.teamId;
      }

      const alias = (body.alias ?? slugify(body.name)) || slugify(body.name);
      const siblings = db.select().from(factories).where(eq(factories.teamId, teamId)).all();
      assertUnique(
        siblings.some((row) => row.alias.toLowerCase() === alias.toLowerCase()),
        'A factory with this alias already exists',
      );

      const repoKeys = body.repositories.map((repo) => `${repo.owner}/${repo.name}/${repo.codeForge}`);
      assertUnique(new Set(repoKeys).size !== repoKeys.length, 'The payload has duplicate repositories');

      const id = newId.factory();
      const uid = uuid();
      const now = new Date().toISOString();
      const row = db.transaction((tx) => {
        tx.insert(factories)
          .values({
            id,
            uid,
            teamId,
            name: body.name,
            alias,
            description: body.description ?? '',
            avatar: body.avatar ?? alias,
            definitionMode: 'WARP',
            credentialStrategy: 'EXECUTOR',
            settings: JSON.stringify({ agentDefaults: body.agentDefaults }),
            createdAt: now,
            updatedAt: now,
          })
          .run();
        tx.insert(factoryMembers).values({ factoryId: id, userId: user.id, role: 'ADMIN' }).run();

        // Exactly one repository is primary: the first explicitly flagged one,
        // otherwise the first repository in the payload.
        const primaryIndex = body.repositories.findIndex((repo) => repo.isPrimary === true);
        body.repositories.forEach((repo, index) => {
          tx.insert(repositories)
            .values({
              id: newId.repository(),
              factoryId: id,
              owner: repo.owner,
              name: repo.name,
              codeForge: repo.codeForge,
              defaultBranch: repo.defaultBranch,
              localPath: repo.localPath ?? null,
              cloneUrl: repo.cloneUrl ?? null,
              isPrimary: index === (primaryIndex === -1 ? 0 : primaryIndex),
              createdAt: now,
            })
            .run();
        });

        createDefaultAgents(tx, id, body.agents, now);

        for (const provider of body.integrations) {
          tx.insert(integrations)
            .values({
              id: newId.integration(),
              factoryId: id,
              provider,
              status: config.demoMode ? 'SIMULATED' : 'NOT_CONNECTED',
              account: null,
              config: config.demoMode ? JSON.stringify({ simulated: true }) : '{}',
              permissions: JSON.stringify({ scopes: [] }),
              connectedAt: config.demoMode ? now : null,
            })
            .run();
        }

        syncFactoryFiles(tx, id);
        writeAudit(tx, {
          actorUserId: user.id,
          action: 'factory.created',
          subjectType: 'factory',
          subjectId: id,
          detail: { name: body.name, uid },
        });
        return tx.select().from(factories).where(eq(factories.id, id)).get()!;
      });

      reply.code(201);
      return { factory: toFactoryDetail(row), role: 'ADMIN' };
    });

    app.patch<{ Params: { uid: string } }>(
      '/api/app/factories/:uid',
      { preHandler: app.authenticate },
      async (request) => {
        const user = requireUser(request);
        const ctx = await scoped(request, request.params.uid, 'EDITOR');
        const body = FactoryPatchBody.parse(request.body);
        const current = db.select().from(factories).where(eq(factories.id, ctx.id)).get()!;

        const alias = body.alias;
        if (alias && alias.toLowerCase() !== current.alias.toLowerCase()) {
          const siblings = db
            .select()
            .from(factories)
            .where(eq(factories.teamId, ctx.teamId))
            .all();
          assertUnique(
            siblings.some(
              (row) => row.id !== current.id && row.alias.toLowerCase() === alias.toLowerCase(),
            ),
            'A factory with this alias already exists',
          );
        }

        const now = new Date().toISOString();
        const row = db.transaction((tx) => {
          const settings = body.settings
            ? { ...(JSON.parse(current.settings) as Record<string, unknown>), ...body.settings }
            : (JSON.parse(current.settings) as Record<string, unknown>);
          tx.update(factories)
            .set({
              name: body.name ?? current.name,
              alias: alias ?? current.alias,
              description: body.description ?? current.description,
              avatar: body.avatar ?? current.avatar,
              analysisModel: body.analysisModel === undefined ? current.analysisModel : body.analysisModel,
              settings: JSON.stringify(settings),
              updatedAt: now,
            })
            .where(eq(factories.id, ctx.id))
            .run();
          syncFactoryFiles(tx, ctx.id);
          writeAudit(tx, {
            actorUserId: user.id,
            action: 'factory.updated',
            subjectType: 'factory',
            subjectId: ctx.id,
          });
          return tx.select().from(factories).where(eq(factories.id, ctx.id)).get()!;
        });
        return { factory: toFactoryDetail(row), role: ctx.role };
      },
    );

    app.delete<{ Params: { uid: string } }>(
      '/api/app/factories/:uid',
      { preHandler: app.authenticate },
      async (request) => {
        const user = requireUser(request);
        const ctx = await scoped(request, request.params.uid, 'ADMIN');
        db.transaction((tx) => {
          writeAudit(tx, {
            actorUserId: user.id,
            action: 'factory.deleted',
            subjectType: 'factory',
            subjectId: ctx.id,
            detail: { uid: ctx.uid },
          });
          tx.delete(factories).where(eq(factories.id, ctx.id)).run();
        });
        return { ok: true };
      },
    );

    // ---- Repositories ----

    app.get<{ Params: { uid: string } }>(
      '/api/app/factories/:uid/repositories',
      { preHandler: app.authenticate },
      async (request) => {
        const ctx = await scoped(request, request.params.uid, 'VIEWER');
        const rows = db.select().from(repositories).where(eq(repositories.factoryId, ctx.id)).all();
        return { repositories: rows.map(toRepositoryDto) };
      },
    );

    app.post<{ Params: { uid: string } }>(
      '/api/app/factories/:uid/repositories',
      { preHandler: app.authenticate },
      async (request, reply) => {
        const user = requireUser(request);
        const ctx = await scoped(request, request.params.uid, 'EDITOR');
        const body = RepositoryBody.parse(request.body);
        const existing = db.select().from(repositories).where(eq(repositories.factoryId, ctx.id)).all();
        assertUnique(
          existing.some(
            (row) => row.owner === body.owner && row.name === body.name && row.codeForge === body.codeForge,
          ),
          'A repository with that owner, name, and forge already exists',
        );

        const now = new Date().toISOString();
        const row = db.transaction((tx) => {
          const makePrimary = body.isPrimary === true || existing.length === 0;
          if (makePrimary) {
            tx.update(repositories).set({ isPrimary: false }).where(eq(repositories.factoryId, ctx.id)).run();
          }
          const id = newId.repository();
          tx.insert(repositories)
            .values({
              id,
              factoryId: ctx.id,
              owner: body.owner,
              name: body.name,
              codeForge: body.codeForge,
              defaultBranch: body.defaultBranch,
              localPath: body.localPath ?? null,
              cloneUrl: body.cloneUrl ?? null,
              isPrimary: makePrimary,
              createdAt: now,
            })
            .run();
          syncFactoryFiles(tx, ctx.id);
          writeAudit(tx, {
            actorUserId: user.id,
            action: 'repository.created',
            subjectType: 'repository',
            subjectId: id,
            detail: { owner: body.owner, name: body.name },
          });
          return tx.select().from(repositories).where(eq(repositories.id, id)).get()!;
        });
        reply.code(201);
        return { repository: toRepositoryDto(row) };
      },
    );

    app.patch<{ Params: { uid: string; repositoryId: string } }>(
      '/api/app/factories/:uid/repositories/:repositoryId',
      { preHandler: app.authenticate },
      async (request) => {
        const user = requireUser(request);
        const ctx = await scoped(request, request.params.uid, 'EDITOR');
        const body = RepositoryBody.partial().parse(request.body);
        const current = db
          .select()
          .from(repositories)
          .where(and(eq(repositories.id, request.params.repositoryId), eq(repositories.factoryId, ctx.id)))
          .get();
        if (!current) throw new AppError('resource_not_found', 'Repository not found', 404);

        const row = db.transaction((tx) => {
          if (body.isPrimary === true) {
            tx.update(repositories).set({ isPrimary: false }).where(eq(repositories.factoryId, ctx.id)).run();
          }
          tx.update(repositories)
            .set({
              owner: body.owner ?? current.owner,
              name: body.name ?? current.name,
              codeForge: body.codeForge ?? current.codeForge,
              defaultBranch: body.defaultBranch ?? current.defaultBranch,
              localPath: body.localPath ?? current.localPath,
              cloneUrl: body.cloneUrl ?? current.cloneUrl,
              isPrimary: body.isPrimary === true ? true : current.isPrimary,
            })
            .where(eq(repositories.id, current.id))
            .run();
          syncFactoryFiles(tx, ctx.id);
          writeAudit(tx, {
            actorUserId: user.id,
            action: 'repository.updated',
            subjectType: 'repository',
            subjectId: current.id,
          });
          return tx.select().from(repositories).where(eq(repositories.id, current.id)).get()!;
        });
        return { repository: toRepositoryDto(row) };
      },
    );

    app.delete<{ Params: { uid: string; repositoryId: string } }>(
      '/api/app/factories/:uid/repositories/:repositoryId',
      { preHandler: app.authenticate },
      async (request) => {
        const user = requireUser(request);
        const ctx = await scoped(request, request.params.uid, 'EDITOR');
        const current = db
          .select()
          .from(repositories)
          .where(and(eq(repositories.id, request.params.repositoryId), eq(repositories.factoryId, ctx.id)))
          .get();
        if (!current) throw new AppError('resource_not_found', 'Repository not found', 404);
        db.transaction((tx) => {
          tx.delete(repositories).where(eq(repositories.id, current.id)).run();
          if (current.isPrimary) {
            const remaining = tx
              .select()
              .from(repositories)
              .where(eq(repositories.factoryId, ctx.id))
              .all()
              .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
            const next = remaining[0];
            if (next) tx.update(repositories).set({ isPrimary: true }).where(eq(repositories.id, next.id)).run();
          }
          syncFactoryFiles(tx, ctx.id);
          writeAudit(tx, {
            actorUserId: user.id,
            action: 'repository.deleted',
            subjectType: 'repository',
            subjectId: current.id,
          });
        });
        return { ok: true };
      },
    );

    // ---- Agents ----

    const agentDto = (row: typeof agents.$inferSelect) => {
      const runner = row.runnerId
        ? db.select().from(runners).where(eq(runners.id, row.runnerId)).get()
        : undefined;
      const environment = row.environmentId
        ? db.select().from(environments).where(eq(environments.id, row.environmentId)).get()
        : undefined;
      return toAgentDto(row, runner?.name ?? null, environment?.name ?? null);
    };

    const assertForemanRule = (factoryId: string, type: AgentType, excludeId?: string): void => {
      if (type !== 'FOREMAN') return;
      const foreman = db
        .select()
        .from(agents)
        .where(and(eq(agents.factoryId, factoryId), eq(agents.agentType, 'FOREMAN')))
        .all()
        .find((row) => row.id !== excludeId);
      assertUnique(Boolean(foreman), 'A factory can have only one Foreman');
    };

    const assertBelongsToFactory = (factoryId: string, runnerId?: string, environmentId?: string): void => {
      if (runnerId) {
        const runner = db
          .select()
          .from(runners)
          .where(and(eq(runners.id, runnerId), eq(runners.factoryId, factoryId)))
          .get();
        if (!runner) throw new AppError('invalid_request', 'Runner does not belong to this factory', 400);
      }
      if (environmentId) {
        const environment = db
          .select()
          .from(environments)
          .where(and(eq(environments.id, environmentId), eq(environments.factoryId, factoryId)))
          .get();
        if (!environment) {
          throw new AppError('invalid_request', 'Environment does not belong to this factory', 400);
        }
      }
    };

    app.get<{ Params: { uid: string } }>(
      '/api/app/factories/:uid/agents',
      { preHandler: app.authenticate },
      async (request) => {
        const ctx = await scoped(request, request.params.uid, 'VIEWER');
        const rows = db.select().from(agents).where(eq(agents.factoryId, ctx.id)).all();
        return { agents: rows.map(agentDto) };
      },
    );

    app.post<{ Params: { uid: string } }>(
      '/api/app/factories/:uid/agents',
      { preHandler: app.authenticate },
      async (request, reply) => {
        const user = requireUser(request);
        const ctx = await scoped(request, request.params.uid, 'EDITOR');
        const body = AgentBody.parse(request.body);
        const model = normalizeModelOrHarness(body.model);
        const harness = normalizeModelOrHarness(body.harness);
        assertModelOrHarness(model, harness, routerNames(ctx.id));
        const settings = pickKeys(body.settings ?? {}, AGENT_SETTING_KEYS);
        syncHarnessSetting(settings, model, harness);
        assertBelongsToFactory(ctx.id, body.runnerId, body.environmentId);
        assertForemanRule(ctx.id, body.agentType);
        assertUnique(
          agentNames(ctx.id).includes(body.name),
          'An agent with that name already exists',
        );

        const now = new Date().toISOString();
        const id = newId.agent();
        const row = db.transaction((tx) => {
          tx.insert(agents)
            .values({
              id,
              uid: uuid(),
              factoryId: ctx.id,
              name: body.name,
              displayName: body.displayName ?? body.name,
              agentType: body.agentType,
              description: body.description ?? '',
              instructions: body.instructions ?? '',
              model,
              harness,
              runnerId: body.runnerId ?? null,
              environmentId: body.environmentId ?? null,
              enabled: body.enabled,
              isDefault: body.isDefault,
              settings: JSON.stringify(settings),
              metadata: '{}',
              createdAt: now,
              updatedAt: now,
            })
            .run();
          syncFactoryFiles(tx, ctx.id);
          writeAudit(tx, {
            actorUserId: user.id,
            action: 'agent.created',
            subjectType: 'agent',
            subjectId: id,
            detail: { name: body.name },
          });
          return tx.select().from(agents).where(eq(agents.id, id)).get()!;
        });
        reply.code(201);
        return { agent: agentDto(row) };
      },
    );

    app.get<{ Params: { uid: string; agentId: string } }>(
      '/api/app/factories/:uid/agents/:agentId',
      { preHandler: app.authenticate },
      async (request) => {
        const ctx = await scoped(request, request.params.uid, 'VIEWER');
        const row = db
          .select()
          .from(agents)
          .where(and(eq(agents.id, request.params.agentId), eq(agents.factoryId, ctx.id)))
          .get();
        if (!row) throw new AppError('resource_not_found', 'Agent not found', 404);
        return { agent: agentDto(row) };
      },
    );

    app.patch<{ Params: { uid: string; agentId: string } }>(
      '/api/app/factories/:uid/agents/:agentId',
      { preHandler: app.authenticate },
      async (request) => {
        const user = requireUser(request);
        const ctx = await scoped(request, request.params.uid, 'EDITOR');
        const body = AgentBody.partial().parse(request.body);
        const current = db
          .select()
          .from(agents)
          .where(and(eq(agents.id, request.params.agentId), eq(agents.factoryId, ctx.id)))
          .get();
        if (!current) throw new AppError('resource_not_found', 'Agent not found', 404);

        let model = body.model === undefined ? normalizeModelOrHarness(current.model) : normalizeModelOrHarness(body.model);
        let harness = body.harness === undefined ? normalizeModelOrHarness(current.harness) : normalizeModelOrHarness(body.harness);
        // A non-empty single side clears the other, so the web client can switch modes without sending both keys.
        if (body.model !== undefined && body.harness === undefined && model) harness = null;
        if (body.harness !== undefined && body.model === undefined && harness) model = null;
        assertModelOrHarness(model, harness, routerNames(ctx.id));
        assertBelongsToFactory(ctx.id, body.runnerId, body.environmentId);
        if (body.agentType) assertForemanRule(ctx.id, body.agentType, current.id);
        if (current.agentType === 'FOREMAN' && body.agentType && body.agentType !== 'FOREMAN') {
          throw new AppError('conflict', 'A factory must keep its Foreman; assign another agent first', 409);
        }

        const settings = body.settings
          ? pickKeys(body.settings, AGENT_SETTING_KEYS)
          : (JSON.parse(current.settings) as Record<string, unknown>);
        syncHarnessSetting(settings, model, harness);

        const now = new Date().toISOString();
        const row = db.transaction((tx) => {
          tx.update(agents)
            .set({
              displayName: body.displayName ?? current.displayName,
              agentType: body.agentType ?? current.agentType,
              description: body.description ?? current.description,
              instructions: body.instructions ?? current.instructions,
              model,
              harness,
              runnerId: body.runnerId === undefined ? current.runnerId : body.runnerId,
              environmentId: body.environmentId === undefined ? current.environmentId : body.environmentId,
              enabled: body.enabled ?? current.enabled,
              isDefault: body.isDefault ?? current.isDefault,
              settings: JSON.stringify(settings),
              updatedAt: now,
            })
            .where(eq(agents.id, current.id))
            .run();
          syncFactoryFiles(tx, ctx.id);
          writeAudit(tx, {
            actorUserId: user.id,
            action: 'agent.updated',
            subjectType: 'agent',
            subjectId: current.id,
          });
          return tx.select().from(agents).where(eq(agents.id, current.id)).get()!;
        });
        return { agent: agentDto(row) };
      },
    );

    app.delete<{ Params: { uid: string; agentId: string } }>(
      '/api/app/factories/:uid/agents/:agentId',
      { preHandler: app.authenticate },
      async (request) => {
        const user = requireUser(request);
        const ctx = await scoped(request, request.params.uid, 'EDITOR');
        const current = db
          .select()
          .from(agents)
          .where(and(eq(agents.id, request.params.agentId), eq(agents.factoryId, ctx.id)))
          .get();
        if (!current) throw new AppError('resource_not_found', 'Agent not found', 404);
        assertUnique(
          current.agentType === 'FOREMAN',
          'A factory must keep its Foreman; assign another agent first',
        );
        db.transaction((tx) => {
          tx.delete(agents).where(eq(agents.id, current.id)).run();
          syncFactoryFiles(tx, ctx.id);
          writeAudit(tx, {
            actorUserId: user.id,
            action: 'agent.deleted',
            subjectType: 'agent',
            subjectId: current.id,
          });
        });
        return { ok: true };
      },
    );

    // ---- Routers ----

    const assertRouterTargets = (factoryId: string, model: string, routing: unknown): void => {
      const names = new Set(routerNames(factoryId));
      const check = (target: string) => {
        if (target === 'auto') {
          throw new AppError('invalid_request', 'A router target cannot be "auto"', 400);
        }
        if (names.has(target)) {
          throw new AppError('invalid_request', 'A router target cannot be another router', 400);
        }
      };
      check(model);
      if (Array.isArray(routing)) {
        for (const rule of routing) {
          if (rule && typeof rule === 'object' && typeof (rule as { model?: unknown }).model === 'string') {
            check((rule as { model: string }).model);
          }
        }
      } else if (routing && typeof routing === 'object') {
        for (const value of Object.values(routing)) {
          if (typeof value === 'string') check(value);
        }
      }
    };

    app.get<{ Params: { uid: string } }>(
      '/api/app/factories/:uid/routers',
      { preHandler: app.authenticate },
      async (request) => {
        const ctx = await scoped(request, request.params.uid, 'VIEWER');
        const rows = db.select().from(routers).where(eq(routers.factoryId, ctx.id)).all();
        return { routers: rows.map(toRouterDto) };
      },
    );

    app.post<{ Params: { uid: string } }>(
      '/api/app/factories/:uid/routers',
      { preHandler: app.authenticate },
      async (request, reply) => {
        const user = requireUser(request);
        const ctx = await scoped(request, request.params.uid, 'EDITOR');
        const body = RouterBody.parse(request.body);
        assertRouterTargets(ctx.id, body.default, body.routing ?? null);
        assertUnique(routerNames(ctx.id).includes(body.name), 'A router with that name already exists');

        const id = newId.router();
        const row = db.transaction((tx) => {
          tx.insert(routers)
            .values({
              id,
              factoryId: ctx.id,
              name: body.name,
              description: body.description ?? '',
              type: body.type,
              defaultModel: body.default,
              routing: JSON.stringify(body.routing ?? null),
              sourcePath: null,
            })
            .run();
          syncFactoryFiles(tx, ctx.id);
          writeAudit(tx, {
            actorUserId: user.id,
            action: 'router.created',
            subjectType: 'router',
            subjectId: id,
            detail: { name: body.name },
          });
          return tx.select().from(routers).where(eq(routers.id, id)).get()!;
        });
        reply.code(201);
        return { router: toRouterDto(row) };
      },
    );

    app.get<{ Params: { uid: string; name: string } }>(
      '/api/app/factories/:uid/routers/:name',
      { preHandler: app.authenticate },
      async (request) => {
        const ctx = await scoped(request, request.params.uid, 'VIEWER');
        const row = db
          .select()
          .from(routers)
          .where(and(eq(routers.name, request.params.name), eq(routers.factoryId, ctx.id)))
          .get();
        if (!row) throw new AppError('resource_not_found', 'Router not found', 404);
        return { router: toRouterDto(row) };
      },
    );

    app.patch<{ Params: { uid: string; name: string } }>(
      '/api/app/factories/:uid/routers/:name',
      { preHandler: app.authenticate },
      async (request) => {
        const user = requireUser(request);
        const ctx = await scoped(request, request.params.uid, 'EDITOR');
        const body = RouterBody.partial().parse(request.body);
        const current = db
          .select()
          .from(routers)
          .where(and(eq(routers.name, request.params.name), eq(routers.factoryId, ctx.id)))
          .get();
        if (!current) throw new AppError('resource_not_found', 'Router not found', 404);

        const defaultModel = body.default ?? current.defaultModel;
        const routing = body.routing === undefined ? JSON.parse(current.routing) : body.routing;
        assertRouterTargets(ctx.id, defaultModel, routing);

        const row = db.transaction((tx) => {
          tx.update(routers)
            .set({
              description: body.description ?? current.description,
              type: body.type ?? current.type,
              defaultModel,
              routing: JSON.stringify(routing ?? null),
            })
            .where(eq(routers.id, current.id))
            .run();
          syncFactoryFiles(tx, ctx.id);
          writeAudit(tx, {
            actorUserId: user.id,
            action: 'router.updated',
            subjectType: 'router',
            subjectId: current.id,
          });
          return tx.select().from(routers).where(eq(routers.id, current.id)).get()!;
        });
        return { router: toRouterDto(row) };
      },
    );

    app.delete<{ Params: { uid: string; name: string } }>(
      '/api/app/factories/:uid/routers/:name',
      { preHandler: app.authenticate },
      async (request) => {
        const user = requireUser(request);
        const ctx = await scoped(request, request.params.uid, 'EDITOR');
        const current = db
          .select()
          .from(routers)
          .where(and(eq(routers.name, request.params.name), eq(routers.factoryId, ctx.id)))
          .get();
        if (!current) throw new AppError('resource_not_found', 'Router not found', 404);
        const referencing = db
          .select()
          .from(agents)
          .where(eq(agents.factoryId, ctx.id))
          .all()
          .filter((row) => row.model === current.name).length;
        db.transaction((tx) => {
          tx.delete(routers).where(eq(routers.id, current.id)).run();
          syncFactoryFiles(tx, ctx.id);
          writeAudit(tx, {
            actorUserId: user.id,
            action: 'router.deleted',
            subjectType: 'router',
            subjectId: current.id,
          });
        });
        return { ok: true, warnings: referencing };
      },
    );

    // ---- Skills ----

    app.get<{ Params: { uid: string }; Querystring: { agentId?: string } }>(
      '/api/app/factories/:uid/skills',
      { preHandler: app.authenticate },
      async (request) => {
        const ctx = await scoped(request, request.params.uid, 'VIEWER');
        let rows = db.select().from(skills).where(eq(skills.factoryId, ctx.id)).all();
        if (request.query.agentId) rows = rows.filter((row) => row.agentId === request.query.agentId);
        return { skills: rows.map(toSkillDto) };
      },
    );

    app.post<{ Params: { uid: string } }>(
      '/api/app/factories/:uid/skills',
      { preHandler: app.authenticate },
      async (request, reply) => {
        const user = requireUser(request);
        const ctx = await scoped(request, request.params.uid, 'EDITOR');
        const body = SkillBody.parse(request.body);
        if (body.agentId) assertBelongsToFactoryAgent(ctx.id, body.agentId);
        const scopedRows = db
          .select()
          .from(skills)
          .where(eq(skills.factoryId, ctx.id))
          .all()
          .filter((row) => (row.agentId ?? null) === (body.agentId ?? null));
        assertUnique(scopedRows.some((row) => row.name === body.name), 'A skill with that name already exists');

        const id = newId.skill();
        const row = db.transaction((tx) => {
          tx.insert(skills)
            .values({
              id,
              factoryId: ctx.id,
              agentId: body.agentId ?? null,
              name: body.name,
              description: body.description ?? '',
              content: body.content,
              sourcePath: null,
            })
            .run();
          syncFactoryFiles(tx, ctx.id);
          writeAudit(tx, {
            actorUserId: user.id,
            action: 'skill.created',
            subjectType: 'skill',
            subjectId: id,
            detail: { name: body.name },
          });
          return tx.select().from(skills).where(eq(skills.id, id)).get()!;
        });
        reply.code(201);
        return { skill: toSkillDto(row) };
      },
    );

    app.patch<{ Params: { uid: string; skillId: string } }>(
      '/api/app/factories/:uid/skills/:skillId',
      { preHandler: app.authenticate },
      async (request) => {
        const user = requireUser(request);
        const ctx = await scoped(request, request.params.uid, 'EDITOR');
        const body = SkillBody.partial().parse(request.body);
        const current = db
          .select()
          .from(skills)
          .where(and(eq(skills.id, request.params.skillId), eq(skills.factoryId, ctx.id)))
          .get();
        if (!current) throw new AppError('resource_not_found', 'Skill not found', 404);

        const row = db.transaction((tx) => {
          tx.update(skills)
            .set({
              description: body.description ?? current.description,
              content: body.content ?? current.content,
            })
            .where(eq(skills.id, current.id))
            .run();
          syncFactoryFiles(tx, ctx.id);
          writeAudit(tx, {
            actorUserId: user.id,
            action: 'skill.updated',
            subjectType: 'skill',
            subjectId: current.id,
          });
          return tx.select().from(skills).where(eq(skills.id, current.id)).get()!;
        });
        return { skill: toSkillDto(row) };
      },
    );

    app.delete<{ Params: { uid: string; skillId: string } }>(
      '/api/app/factories/:uid/skills/:skillId',
      { preHandler: app.authenticate },
      async (request) => {
        const user = requireUser(request);
        const ctx = await scoped(request, request.params.uid, 'EDITOR');
        const current = db
          .select()
          .from(skills)
          .where(and(eq(skills.id, request.params.skillId), eq(skills.factoryId, ctx.id)))
          .get();
        if (!current) throw new AppError('resource_not_found', 'Skill not found', 404);
        db.transaction((tx) => {
          tx.delete(skills).where(eq(skills.id, current.id)).run();
          syncFactoryFiles(tx, ctx.id);
          writeAudit(tx, {
            actorUserId: user.id,
            action: 'skill.deleted',
            subjectType: 'skill',
            subjectId: current.id,
          });
        });
        return { ok: true };
      },
    );

    // ---- Runners ----

    app.get<{ Params: { uid: string } }>(
      '/api/app/factories/:uid/runners',
      { preHandler: app.authenticate },
      async (request) => {
        const ctx = await scoped(request, request.params.uid, 'VIEWER');
        const rows = db.select().from(runners).where(eq(runners.factoryId, ctx.id)).all();
        return { runners: rows.map(toRunnerDto) };
      },
    );

    app.post<{ Params: { uid: string } }>(
      '/api/app/factories/:uid/runners',
      { preHandler: app.authenticate },
      async (request, reply) => {
        const user = requireUser(request);
        const ctx = await scoped(request, request.params.uid, 'EDITOR');
        const body = RunnerBody.parse(request.body);
        if (!RUNNER_PAIRS[`${body.os}/${body.arch}`]) {
          throw new AppError('invalid_request', 'Unsupported operating system and architecture pair', 400);
        }
        const names = db.select().from(runners).where(eq(runners.factoryId, ctx.id)).all().map((row) => row.name);
        assertUnique(names.includes(body.name), 'A runner with that name already exists');

        const id = newId.runner();
        const row = db.transaction((tx) => {
          tx.insert(runners)
            .values({
              id,
              factoryId: ctx.id,
              name: body.name,
              description: body.description ?? '',
              os: body.os,
              arch: body.arch,
              vcpus: body.vcpus,
              memoryGb: body.memoryGb,
              dockerImage: body.dockerImage ?? null,
              macosVersion: body.macosVersion ?? null,
              setupCommands: JSON.stringify(body.setupCommands),
              enabled: body.enabled,
            })
            .run();
          syncFactoryFiles(tx, ctx.id);
          writeAudit(tx, {
            actorUserId: user.id,
            action: 'runner.created',
            subjectType: 'runner',
            subjectId: id,
            detail: { name: body.name },
          });
          return tx.select().from(runners).where(eq(runners.id, id)).get()!;
        });
        reply.code(201);
        return { runner: toRunnerDto(row) };
      },
    );

    app.patch<{ Params: { uid: string; runnerId: string } }>(
      '/api/app/factories/:uid/runners/:runnerId',
      { preHandler: app.authenticate },
      async (request) => {
        const user = requireUser(request);
        const ctx = await scoped(request, request.params.uid, 'EDITOR');
        const body = RunnerBody.partial().parse(request.body);
        const current = db
          .select()
          .from(runners)
          .where(and(eq(runners.id, request.params.runnerId), eq(runners.factoryId, ctx.id)))
          .get();
        if (!current) throw new AppError('resource_not_found', 'Runner not found', 404);
        const os = body.os ?? current.os;
        const arch = body.arch ?? current.arch;
        if (!RUNNER_PAIRS[`${os}/${arch}`]) {
          throw new AppError('invalid_request', 'Unsupported operating system and architecture pair', 400);
        }

        const row = db.transaction((tx) => {
          tx.update(runners)
            .set({
              description: body.description ?? current.description,
              os,
              arch,
              vcpus: body.vcpus ?? current.vcpus,
              memoryGb: body.memoryGb ?? current.memoryGb,
              dockerImage: body.dockerImage ?? current.dockerImage,
              macosVersion: body.macosVersion ?? current.macosVersion,
              setupCommands: body.setupCommands ? JSON.stringify(body.setupCommands) : current.setupCommands,
              enabled: body.enabled ?? current.enabled,
            })
            .where(eq(runners.id, current.id))
            .run();
          syncFactoryFiles(tx, ctx.id);
          writeAudit(tx, {
            actorUserId: user.id,
            action: 'runner.updated',
            subjectType: 'runner',
            subjectId: current.id,
          });
          return tx.select().from(runners).where(eq(runners.id, current.id)).get()!;
        });
        return { runner: toRunnerDto(row) };
      },
    );

    app.delete<{ Params: { uid: string; runnerId: string } }>(
      '/api/app/factories/:uid/runners/:runnerId',
      { preHandler: app.authenticate },
      async (request) => {
        const user = requireUser(request);
        const ctx = await scoped(request, request.params.uid, 'EDITOR');
        const current = db
          .select()
          .from(runners)
          .where(and(eq(runners.id, request.params.runnerId), eq(runners.factoryId, ctx.id)))
          .get();
        if (!current) throw new AppError('resource_not_found', 'Runner not found', 404);
        db.transaction((tx) => {
          tx.delete(runners).where(eq(runners.id, current.id)).run();
          syncFactoryFiles(tx, ctx.id);
          writeAudit(tx, {
            actorUserId: user.id,
            action: 'runner.deleted',
            subjectType: 'runner',
            subjectId: current.id,
          });
        });
        return { ok: true };
      },
    );

    // ---- Environments ----

    app.get<{ Params: { uid: string } }>(
      '/api/app/factories/:uid/environments',
      { preHandler: app.authenticate },
      async (request) => {
        const ctx = await scoped(request, request.params.uid, 'VIEWER');
        const rows = db.select().from(environments).where(eq(environments.factoryId, ctx.id)).all();
        return { environments: rows.map(toEnvironmentDto) };
      },
    );

    app.post<{ Params: { uid: string } }>(
      '/api/app/factories/:uid/environments',
      { preHandler: app.authenticate },
      async (request, reply) => {
        const user = requireUser(request);
        const ctx = await scoped(request, request.params.uid, 'EDITOR');
        const body = EnvironmentBody.parse(request.body);
        assertRepositoriesBelong(ctx.id, body.repositories);
        const names = db
          .select()
          .from(environments)
          .where(eq(environments.factoryId, ctx.id))
          .all()
          .map((row) => row.name);
        assertUnique(names.includes(body.name), 'An environment with that name already exists');

        const id = newId.environment();
        const row = db.transaction((tx) => {
          tx.insert(environments)
            .values({
              id,
              factoryId: ctx.id,
              name: body.name,
              description: body.description ?? '',
              image: body.image ?? null,
              repositories: JSON.stringify(body.repositories),
              setupCommands: JSON.stringify(body.setupCommands),
              envVars: JSON.stringify(body.envVars),
            })
            .run();
          syncFactoryFiles(tx, ctx.id);
          writeAudit(tx, {
            actorUserId: user.id,
            action: 'environment.created',
            subjectType: 'environment',
            subjectId: id,
            detail: { name: body.name },
          });
          return tx.select().from(environments).where(eq(environments.id, id)).get()!;
        });
        reply.code(201);
        return { environment: toEnvironmentDto(row) };
      },
    );

    app.patch<{ Params: { uid: string; environmentId: string } }>(
      '/api/app/factories/:uid/environments/:environmentId',
      { preHandler: app.authenticate },
      async (request) => {
        const user = requireUser(request);
        const ctx = await scoped(request, request.params.uid, 'EDITOR');
        const body = EnvironmentBody.partial().parse(request.body);
        const current = db
          .select()
          .from(environments)
          .where(and(eq(environments.id, request.params.environmentId), eq(environments.factoryId, ctx.id)))
          .get();
        if (!current) throw new AppError('resource_not_found', 'Environment not found', 404);
        if (body.repositories) assertRepositoriesBelong(ctx.id, body.repositories);

        const row = db.transaction((tx) => {
          tx.update(environments)
            .set({
              description: body.description ?? current.description,
              image: body.image ?? current.image,
              repositories: body.repositories ? JSON.stringify(body.repositories) : current.repositories,
              setupCommands: body.setupCommands ? JSON.stringify(body.setupCommands) : current.setupCommands,
              envVars: body.envVars ? JSON.stringify(body.envVars) : current.envVars,
            })
            .where(eq(environments.id, current.id))
            .run();
          syncFactoryFiles(tx, ctx.id);
          writeAudit(tx, {
            actorUserId: user.id,
            action: 'environment.updated',
            subjectType: 'environment',
            subjectId: current.id,
          });
          return tx.select().from(environments).where(eq(environments.id, current.id)).get()!;
        });
        return { environment: toEnvironmentDto(row) };
      },
    );

    app.delete<{ Params: { uid: string; environmentId: string } }>(
      '/api/app/factories/:uid/environments/:environmentId',
      { preHandler: app.authenticate },
      async (request) => {
        const user = requireUser(request);
        const ctx = await scoped(request, request.params.uid, 'EDITOR');
        const current = db
          .select()
          .from(environments)
          .where(and(eq(environments.id, request.params.environmentId), eq(environments.factoryId, ctx.id)))
          .get();
        if (!current) throw new AppError('resource_not_found', 'Environment not found', 404);
        db.transaction((tx) => {
          tx.delete(environments).where(eq(environments.id, current.id)).run();
          syncFactoryFiles(tx, ctx.id);
          writeAudit(tx, {
            actorUserId: user.id,
            action: 'environment.deleted',
            subjectType: 'environment',
            subjectId: current.id,
          });
        });
        return { ok: true };
      },
    );

    // ---- Integrations ----

    app.get<{ Params: { uid: string } }>(
      '/api/app/factories/:uid/integrations',
      { preHandler: app.authenticate },
      async (request) => {
        const ctx = await scoped(request, request.params.uid, 'VIEWER');
        const rows = db.select().from(integrations).where(eq(integrations.factoryId, ctx.id)).all();
        return { integrations: rows.map(toIntegrationDto) };
      },
    );

    app.post<{ Params: { uid: string } }>(
      '/api/app/factories/:uid/integrations',
      { preHandler: app.authenticate },
      async (request, reply) => {
        const user = requireUser(request);
        const ctx = await scoped(request, request.params.uid, 'EDITOR');
        const body = IntegrationBody.parse(request.body);
        if (!config.demoMode) {
          throw new AppError('feature_not_available', 'Live OAuth is not available in this build', 501);
        }
        const now = new Date().toISOString();
        const row = db.transaction((tx) => {
          const existing = tx
            .select()
            .from(integrations)
            .where(and(eq(integrations.factoryId, ctx.id), eq(integrations.provider, body.provider)))
            .get();
          if (existing) {
            tx.update(integrations)
              .set({ account: body.account ?? existing.account, status: 'SIMULATED', connectedAt: now })
              .where(eq(integrations.id, existing.id))
              .run();
            syncFactoryFiles(tx, ctx.id);
            writeAudit(tx, {
              actorUserId: user.id,
              action: 'integration.connected',
              subjectType: 'integration',
              subjectId: existing.id,
              detail: { provider: body.provider },
            });
            return tx.select().from(integrations).where(eq(integrations.id, existing.id)).get()!;
          }
          const id = newId.integration();
          tx.insert(integrations)
            .values({
              id,
              factoryId: ctx.id,
              provider: body.provider,
              status: 'SIMULATED',
              account: body.account ?? null,
              config: JSON.stringify({ simulated: true }),
              permissions: JSON.stringify({ scopes: [] }),
              connectedAt: now,
            })
            .run();
          syncFactoryFiles(tx, ctx.id);
          writeAudit(tx, {
            actorUserId: user.id,
            action: 'integration.connected',
            subjectType: 'integration',
            subjectId: id,
            detail: { provider: body.provider },
          });
          return tx.select().from(integrations).where(eq(integrations.id, id)).get()!;
        });
        reply.code(201);
        return { integration: toIntegrationDto(row) };
      },
    );

    app.delete<{ Params: { uid: string; integrationId: string } }>(
      '/api/app/factories/:uid/integrations/:integrationId',
      { preHandler: app.authenticate },
      async (request) => {
        const user = requireUser(request);
        const ctx = await scoped(request, request.params.uid, 'EDITOR');
        const current = db
          .select()
          .from(integrations)
          .where(and(eq(integrations.id, request.params.integrationId), eq(integrations.factoryId, ctx.id)))
          .get();
        if (!current) throw new AppError('resource_not_found', 'Integration not found', 404);
        db.transaction((tx) => {
          tx.delete(integrations).where(eq(integrations.id, current.id)).run();
          syncFactoryFiles(tx, ctx.id);
          writeAudit(tx, {
            actorUserId: user.id,
            action: 'integration.disconnected',
            subjectType: 'integration',
            subjectId: current.id,
            detail: { provider: current.provider },
          });
        });
        return { ok: true };
      },
    );

    // ---- Access ----

    const buildMembers = (factoryId: string, teamId: string) => {
      const team = db.select().from(teamMemberships).where(eq(teamMemberships.teamId, teamId)).all();
      const explicit = db.select().from(factoryMembers).where(eq(factoryMembers.factoryId, factoryId)).all();
      const userIds = new Set<string>([...team.map((row) => row.userId), ...explicit.map((row) => row.userId)]);
      if (!userIds.size) return [];
      const userRows = db.select().from(users).where(inArray(users.id, [...userIds])).all();
      const teamRoles = new Map(team.map((row) => [row.userId, parseRole(row.role)]));
      const explicitRoles = new Map(explicit.map((row) => [row.userId, parseRole(row.role)]));
      return userRows
        .map((row) => {
          const teamRole = teamRoles.get(row.id) ?? null;
          const explicitRole = explicitRoles.get(row.id) ?? null;
          return {
            userId: row.id,
            name: row.name,
            email: row.email,
            role: (explicitRole ?? teamRole) as Role,
            explicit: explicitRole !== null,
            teamRole,
          };
        })
        .filter((member) => Boolean(member.role))
        .sort((a, b) => a.name.localeCompare(b.name));
    };

    const assertAdminsRemain = (factoryId: string, teamId: string, changes: Array<{ userId: string; role: Role | null }>): void => {
      const members = buildMembers(factoryId, teamId);
      const overrides = new Map(changes.map((change) => [change.userId, change.role]));
      const admins = members.filter((member) => {
        if (overrides.has(member.userId)) return overrides.get(member.userId) === 'ADMIN';
        return member.role === 'ADMIN';
      });
      if (!admins.length) throw new AppError('conflict', 'A factory must keep at least one admin', 409);
    };

    app.get<{ Params: { uid: string } }>(
      '/api/app/factories/:uid/access',
      { preHandler: app.authenticate },
      async (request) => {
        const ctx = await scoped(request, request.params.uid, 'VIEWER');
        return { members: buildMembers(ctx.id, ctx.teamId) };
      },
    );

    app.put<{ Params: { uid: string; userId: string } }>(
      '/api/app/factories/:uid/access/:userId',
      { preHandler: app.authenticate },
      async (request) => {
        const user = requireUser(request);
        const ctx = await scoped(request, request.params.uid, 'ADMIN');
        const body = AccessBody.parse(request.body);
        const target = request.params.userId;
        const teamMembership = db
          .select()
          .from(teamMemberships)
          .where(and(eq(teamMemberships.teamId, ctx.teamId), eq(teamMemberships.userId, target)))
          .get();
        if (!teamMembership) {
          throw new AppError('invalid_request', 'That user is not a member of this team', 400);
        }
        assertAdminsRemain(ctx.id, ctx.teamId, [{ userId: target, role: body.role }]);
        db.transaction((tx) => {
          tx.insert(factoryMembers)
            .values({ factoryId: ctx.id, userId: target, role: body.role })
            .onConflictDoUpdate({
              target: [factoryMembers.factoryId, factoryMembers.userId],
              set: { role: body.role },
            })
            .run();
          writeAudit(tx, {
            actorUserId: user.id,
            action: 'factory.access.granted',
            subjectType: 'factory_member',
            subjectId: `${ctx.id}:${target}`,
            detail: { role: body.role },
          });
        });
        return { members: buildMembers(ctx.id, ctx.teamId) };
      },
    );

    app.delete<{ Params: { uid: string; userId: string } }>(
      '/api/app/factories/:uid/access/:userId',
      { preHandler: app.authenticate },
      async (request) => {
        const user = requireUser(request);
        const ctx = await scoped(request, request.params.uid, 'ADMIN');
        const target = request.params.userId;
        // Removing the override falls back to the team role, so that is the
        // effective role to test against the "keep one admin" rule.
        const teamMembership = db
          .select()
          .from(teamMemberships)
          .where(and(eq(teamMemberships.teamId, ctx.teamId), eq(teamMemberships.userId, target)))
          .get();
        assertAdminsRemain(ctx.id, ctx.teamId, [
          { userId: target, role: parseRole(teamMembership?.role) },
        ]);
        db.transaction((tx) => {
          tx.delete(factoryMembers)
            .where(and(eq(factoryMembers.factoryId, ctx.id), eq(factoryMembers.userId, target)))
            .run();
          writeAudit(tx, {
            actorUserId: user.id,
            action: 'factory.access.revoked',
            subjectType: 'factory_member',
            subjectId: `${ctx.id}:${target}`,
          });
        });
        return { members: buildMembers(ctx.id, ctx.teamId) };
      },
    );

    // ---- Demo user switching ----

    app.post('/api/app/switch-user', async (request, reply) => {
      if (!config.demoMode) {
        throw new AppError('feature_not_available', 'Demo user switching is not available in this build', 501);
      }
      const body = SwitchBody.parse(request.body);
      const email = body.email.toLowerCase();
      const user = db.select().from(users).where(eq(users.email, email)).get();
      if (!user) throw new AppError('resource_not_found', 'User not found', 404);

      const session = db.transaction((tx) => {
        const token = createSession(tx, user.id);
        writeAudit(tx, {
          actorUserId: user.id,
          action: 'auth.demo_switch',
          subjectType: 'user',
          subjectId: user.id,
          detail: { email },
        });
        return { token, user: validateSession(tx, token) };
      });

      reply.setCookie('wf_session', session.token, {
        signed: true,
        httpOnly: true,
        sameSite: 'lax',
        secure: secureSessionCookie(config, request),
        path: '/',
        maxAge: 7 * 24 * 60 * 60,
      });
      return { user: session.user };
    });

    function assertBelongsToFactoryAgent(factoryId: string, agentId: string): void {
      const agent = db
        .select()
        .from(agents)
        .where(and(eq(agents.id, agentId), eq(agents.factoryId, factoryId)))
        .get();
      if (!agent) throw new AppError('invalid_request', 'Agent does not belong to this factory', 400);
    }

    function assertRepositoriesBelong(factoryId: string, repositoryIds: string[]): void {
      if (!repositoryIds.length) return;
      const rows = db
        .select()
        .from(repositories)
        .where(and(eq(repositories.factoryId, factoryId), inArray(repositories.id, repositoryIds)))
        .all();
      if (rows.length !== new Set(repositoryIds).size) {
        throw new AppError('invalid_request', 'A repository does not belong to this factory', 400);
      }
    }
  };
}
