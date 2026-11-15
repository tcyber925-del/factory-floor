import { and, eq, inArray } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { listFactoryAccess, requireFactoryAccess, resolveFactoryAccess, teamRoleFor } from '../../core/access';
import { writeAudit } from '../../core/audit';
import { deriveKey } from '../../core/crypto';
import { syncFactoryFiles } from '../../core/definitions';
import { atLeast, parseRole } from '../../core/rbac';
import {
  createSecret,
  listSecrets,
  revealSecret,
  toSecretSummary,
  updateSecret,
} from '../../core/secrets';
import type { Db } from '../../db/client';
import { agentSecrets, agents, factories, secrets, teamMemberships, users } from '../../db/schema';
import type { RuntimeConfig } from '../../shared/config';
import { AppError } from '../../shared/errors';
import type { Role } from '../../shared/types';

const NAME_RE = /^[A-Z0-9_]+$/;

const SecretBody = z.object({
  name: z.string().regex(NAME_RE, 'Secret names use A-Z, 0-9, and _ only'),
  value: z.string().min(1),
  description: z.string().max(500).optional(),
});

const SecretPatchBody = z.object({
  value: z.string().min(1).optional(),
  description: z.string().max(500).optional(),
});

const TeamSecretBody = z.object({
  teamId: z.string().optional(),
  name: z.string().regex(NAME_RE, 'Secret names use A-Z, 0-9, and _ only'),
  value: z.string().min(1),
  description: z.string().max(500).optional(),
});

const AttachBody = z.object({ secretIds: z.array(z.string()).default([]) });

export function createSecretRoutes(deps: { db: Db; config: RuntimeConfig }) {
  const { db, config } = deps;
  const key = deriveKey(config.secretKey);

  return async function secretRoutes(app: FastifyInstance): Promise<void> {
    const requireUser = (request: FastifyRequest) => {
      const user = request.auth;
      if (!user) throw new AppError('authentication_required', 'Authentication required', 401);
      return user;
    };

    const factoryCtx = async (request: FastifyRequest, uid: string, minimum: Role) => {
      const user = requireUser(request);
      const access = requireFactoryAccess(resolveFactoryAccess(db, user.id, uid), minimum);
      return { user, factory: access.factory, role: access.role };
    };

    // A factory secret is editable only through the factory that owns it; team
    // secrets are attachable but not editable through a factory route.
    const secretForFactory = (factoryId: string, secretId: string) => {
      const row = db
        .select()
        .from(secrets)
        .where(and(eq(secrets.id, secretId), eq(secrets.factoryId, factoryId)))
        .get();
      if (!row) throw new AppError('resource_not_found', 'Secret not found', 404);
      return row;
    };

    const assertUniqueName = (factoryId: string | null, teamId: string, name: string): void => {
      const existing = db.select().from(secrets).where(eq(secrets.teamId, teamId)).all();
      const clash = existing.find(
        (row) => row.name === name && (row.factoryId ?? null) === (factoryId ?? null),
      );
      if (clash) throw new AppError('conflict', 'A secret with this name already exists', 409);
    };

    // Global secret access: a factory secret needs EDITOR on that factory, a team
    // secret needs EDITOR on the team. Delete needs ADMIN.
    const teamSecretAccess = (userId: string, secretId: string, minimum: Role) => {
      const row = db.select().from(secrets).where(eq(secrets.id, secretId)).get();
      if (!row) throw new AppError('resource_not_found', 'Secret not found', 404);
      if (row.factoryId) {
        const factory = db.select().from(factories).where(eq(factories.id, row.factoryId)).get();
        const access = factory ? resolveFactoryAccess(db, userId, factory.uid) : null;
        if (!access || !atLeast(access.role, minimum)) {
          throw new AppError('not_authorized', 'You do not have access to this secret', 403);
        }
        return row;
      }
      const role = teamRoleFor(db, userId, row.teamId);
      if (!role || !atLeast(role, minimum)) {
        throw new AppError('not_authorized', 'You do not have access to this secret', 403);
      }
      return row;
    };

    // ---- Factory secrets ----

    app.get<{ Params: { uid: string } }>(
      '/api/app/factories/:uid/secrets',
      { preHandler: app.authenticate },
      async (request) => {
        const { factory } = await factoryCtx(request, request.params.uid, 'EDITOR');
        return { secrets: listSecrets(db, { factoryId: factory.id }) };
      },
    );

    app.post<{ Params: { uid: string } }>(
      '/api/app/factories/:uid/secrets',
      { preHandler: app.authenticate },
      async (request, reply) => {
        const { user, factory } = await factoryCtx(request, request.params.uid, 'EDITOR');
        const body = SecretBody.parse(request.body);
        assertUniqueName(factory.id, factory.teamId, body.name);
        const summary = createSecret(db, {
          teamId: factory.teamId,
          factoryId: factory.id,
          name: body.name,
          value: body.value,
          description: body.description,
          actorUserId: user.id,
          key,
        });
        reply.code(201);
        return { secret: summary, value: body.value };
      },
    );

    app.patch<{ Params: { uid: string; secretId: string } }>(
      '/api/app/factories/:uid/secrets/:secretId',
      { preHandler: app.authenticate },
      async (request) => {
        const { user, factory } = await factoryCtx(request, request.params.uid, 'EDITOR');
        const body = SecretPatchBody.parse(request.body);
        secretForFactory(factory.id, request.params.secretId);
        return {
          secret: updateSecret(db, request.params.secretId, {
            value: body.value,
            description: body.description,
            actorUserId: user.id,
            key,
          }),
        };
      },
    );

    app.delete<{ Params: { uid: string; secretId: string } }>(
      '/api/app/factories/:uid/secrets/:secretId',
      { preHandler: app.authenticate },
      async (request) => {
        const { user, factory } = await factoryCtx(request, request.params.uid, 'ADMIN');
        secretForFactory(factory.id, request.params.secretId);
        db.transaction((tx) => {
          writeAudit(tx, {
            actorUserId: user.id,
            action: 'secret.deleted',
            subjectType: 'secret',
            subjectId: request.params.secretId,
            detail: { scope: 'factory' },
          });
          tx.delete(secrets).where(eq(secrets.id, request.params.secretId)).run();
          syncFactoryFiles(tx, factory.id);
        });
        return { ok: true };
      },
    );

    app.post<{ Params: { uid: string; secretId: string } }>(
      '/api/app/factories/:uid/secrets/:secretId/reveal',
      { preHandler: app.authenticate },
      async (request, reply) => {
        const { user, factory } = await factoryCtx(request, request.params.uid, 'EDITOR');
        secretForFactory(factory.id, request.params.secretId);
        reply.header('cache-control', 'no-store');
        return { value: revealSecret(db, request.params.secretId, key, user.id) };
      },
    );

    // ---- Global secrets ----

    app.get('/api/app/secrets', { preHandler: app.authenticate }, async (request) => {
      const user = requireUser(request);
      const seen = new Set<string>();
      const out: Array<Record<string, unknown>> = [];
      for (const access of listFactoryAccess(db, user.id)) {
        if (!atLeast(access.role, 'EDITOR')) continue;
        for (const summary of listSecrets(db, { factoryId: access.factory.id })) {
          if (seen.has(summary.id)) continue;
          seen.add(summary.id);
          out.push({ ...summary, factory: { uid: access.factory.uid, name: access.factory.name } });
        }
      }
      for (const membership of db.select().from(teamMemberships).where(eq(teamMemberships.userId, user.id)).all()) {
        if (!atLeast(parseRole(membership.role) ?? 'VIEWER', 'EDITOR')) continue;
        for (const summary of listSecrets(db, { teamId: membership.teamId })) {
          if (summary.factoryId || seen.has(summary.id)) continue;
          seen.add(summary.id);
          out.push({ ...summary, factory: null });
        }
      }
      return { secrets: out.sort((a, b) => String(a.name).localeCompare(String(b.name))) };
    });

    app.post('/api/app/secrets', { preHandler: app.authenticate }, async (request, reply) => {
      const user = requireUser(request);
      const body = TeamSecretBody.parse(request.body);
      const memberships = db
        .select()
        .from(teamMemberships)
        .where(eq(teamMemberships.userId, user.id))
        .all();
      const target = body.teamId
        ? memberships.find((row) => row.teamId === body.teamId)
        : memberships.find((row) => atLeast(parseRole(row.role) ?? 'VIEWER', 'EDITOR'));
      if (!target || !atLeast(parseRole(target.role) ?? 'VIEWER', 'EDITOR')) {
        throw new AppError('not_authorized', 'You need editor access to create a team secret', 403);
      }
      assertUniqueName(null, target.teamId, body.name);
      const summary = createSecret(db, {
        teamId: target.teamId,
        factoryId: null,
        name: body.name,
        value: body.value,
        description: body.description,
        actorUserId: user.id,
        key,
      });
      reply.code(201);
      return { secret: summary, value: body.value };
    });

    app.patch<{ Params: { secretId: string } }>(
      '/api/app/secrets/:secretId',
      { preHandler: app.authenticate },
      async (request) => {
        const user = requireUser(request);
        const body = SecretPatchBody.parse(request.body);
        teamSecretAccess(user.id, request.params.secretId, 'EDITOR');
        return {
          secret: updateSecret(db, request.params.secretId, {
            value: body.value,
            description: body.description,
            actorUserId: user.id,
            key,
          }),
        };
      },
    );

    app.delete<{ Params: { secretId: string } }>(
      '/api/app/secrets/:secretId',
      { preHandler: app.authenticate },
      async (request) => {
        const user = requireUser(request);
        const row = teamSecretAccess(user.id, request.params.secretId, 'ADMIN');
        // A team secret can be attached by agents across several factories; sync
        // each affected factory so their frontmatter drops the name.
        const factoryIds = new Set<string>();
        if (!row.factoryId) {
          const attachments = db
            .select()
            .from(agentSecrets)
            .where(eq(agentSecrets.secretId, row.id))
            .all();
          const agentIds = attachments.map((entry) => entry.agentId);
          if (agentIds.length) {
            for (const agent of db.select().from(agents).where(inArray(agents.id, agentIds)).all()) {
              factoryIds.add(agent.factoryId);
            }
          }
        } else {
          factoryIds.add(row.factoryId);
        }
        db.transaction((tx) => {
          writeAudit(tx, {
            actorUserId: user.id,
            action: 'secret.deleted',
            subjectType: 'secret',
            subjectId: row.id,
            detail: { scope: row.factoryId ? 'factory' : 'team' },
          });
          tx.delete(secrets).where(eq(secrets.id, row.id)).run();
          for (const factoryId of factoryIds) syncFactoryFiles(tx, factoryId);
        });
        return { ok: true };
      },
    );

    app.post<{ Params: { secretId: string } }>(
      '/api/app/secrets/:secretId/reveal',
      { preHandler: app.authenticate },
      async (request, reply) => {
        const user = requireUser(request);
        teamSecretAccess(user.id, request.params.secretId, 'EDITOR');
        reply.header('cache-control', 'no-store');
        return { value: revealSecret(db, request.params.secretId, key, user.id) };
      },
    );

    // ---- Agent attachments ----

    app.get<{ Params: { uid: string; agentId: string } }>(
      '/api/app/factories/:uid/agents/:agentId/secrets',
      { preHandler: app.authenticate },
      async (request) => {
        const { factory } = await factoryCtx(request, request.params.uid, 'VIEWER');
        const agent = db
          .select()
          .from(agents)
          .where(and(eq(agents.id, request.params.agentId), eq(agents.factoryId, factory.id)))
          .get();
        if (!agent) throw new AppError('resource_not_found', 'Agent not found', 404);
        return { secrets: attachedSecrets(factory.id, factory.teamId, agent.id) };
      },
    );

    app.put<{ Params: { uid: string; agentId: string } }>(
      '/api/app/factories/:uid/agents/:agentId/secrets',
      { preHandler: app.authenticate },
      async (request) => {
        const { user, factory } = await factoryCtx(request, request.params.uid, 'EDITOR');
        const body = AttachBody.parse(request.body);
        const agent = db
          .select()
          .from(agents)
          .where(and(eq(agents.id, request.params.agentId), eq(agents.factoryId, factory.id)))
          .get();
        if (!agent) throw new AppError('resource_not_found', 'Agent not found', 404);

        const wanted = new Set(body.secretIds);
        const rows = wanted.size
          ? db.select().from(secrets).where(inArray(secrets.id, [...wanted])).all()
          : [];
        if (rows.length !== wanted.size) {
          throw new AppError('invalid_request', 'One or more secrets do not exist', 400);
        }
        for (const row of rows) {
          const allowed =
            row.factoryId === factory.id || (row.factoryId === null && row.teamId === factory.teamId);
          if (!allowed) {
            throw new AppError('invalid_request', 'A secret must belong to the factory or its team', 400);
          }
        }

        db.transaction((tx) => {
          tx.delete(agentSecrets).where(eq(agentSecrets.agentId, agent.id)).run();
          for (const row of rows) {
            tx.insert(agentSecrets).values({ agentId: agent.id, secretId: row.id }).run();
          }
          writeAudit(tx, {
            actorUserId: user.id,
            action: 'agent.secrets.updated',
            subjectType: 'agent',
            subjectId: agent.id,
            detail: { secrets: rows.map((row) => row.name) },
          });
          syncFactoryFiles(tx, factory.id);
        });
        return { secrets: attachedSecrets(factory.id, factory.teamId, agent.id) };
      },
    );

    function attachedSecrets(factoryId: string, teamId: string, agentId: string) {
      const attached = db
        .select()
        .from(agentSecrets)
        .where(eq(agentSecrets.agentId, agentId))
        .all()
        .map((row) => row.secretId);
      if (!attached.length) return [];
      const rows = db.select().from(secrets).where(inArray(secrets.id, attached)).all();
      const names = new Map(db.select().from(users).all().map((user) => [user.id, user.name]));
      return rows
        .filter((row) => row.factoryId === factoryId || (row.factoryId === null && row.teamId === teamId))
        .map((row) => toSecretSummary(row, row.createdBy ? names.get(row.createdBy) ?? null : null))
        .sort((a, b) => a.name.localeCompare(b.name));
    }
  };
}
