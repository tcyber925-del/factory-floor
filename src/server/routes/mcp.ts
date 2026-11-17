import { and, eq, inArray } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { listFactoryAccess, requireFactoryAccess, resolveFactoryAccess } from '../../core/access';
import { writeAudit } from '../../core/audit';
import { syncFactoryFiles } from '../../core/definitions';
import { newId } from '../../core/ids';
import type { Db } from '../../db/client';
import { agentMcpServers, agents, mcpServers } from '../../db/schema';
import { AppError } from '../../shared/errors';
import type { McpServerDto, Role } from '../../shared/types';
import { toMcpServerDto } from '../projections';

const NAME_RE = /^[a-z][a-z0-9_-]*$/;

const McpBody = z
  .object({
    name: z.string().regex(NAME_RE),
    transport: z.enum(['WARP', 'STDIO', 'HTTP']),
    warpId: z.string().min(1).optional(),
    command: z.string().min(1).optional(),
    args: z.array(z.string()).max(50).default([]),
    env: z.record(z.string(), z.string()).default({}),
    url: z.string().url().optional(),
    headers: z.record(z.string(), z.string()).default({}),
    enabled: z.boolean().default(true),
  })
  .superRefine((value, ctx) => {
    if (value.transport === 'WARP' && (!value.warpId || value.command || value.url)) {
      ctx.addIssue({ code: 'custom', message: 'WARP servers require warpId only' });
    }
    if (value.transport === 'STDIO' && (!value.command || value.url)) {
      ctx.addIssue({ code: 'custom', message: 'STDIO servers require command and no url' });
    }
    if (value.transport === 'HTTP' && (!value.url || value.command)) {
      ctx.addIssue({ code: 'custom', message: 'HTTP servers require url and no command' });
    }
  });

const AttachBody = z.object({ mcpServerIds: z.array(z.string()).default([]) });

export function createMcpRoutes(deps: { db: Db }) {
  const { db } = deps;

  return async function mcpRoutes(app: FastifyInstance): Promise<void> {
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

    // Only the fields belonging to the selected transport are stored; the rest
    // are cleared so a transport switch cannot leave stale configuration.
    const columnsFor = (body: z.infer<typeof McpBody>) => ({
      warpId: body.transport === 'WARP' ? (body.warpId ?? null) : null,
      command: body.transport === 'STDIO' ? (body.command ?? null) : null,
      args: body.transport === 'STDIO' ? JSON.stringify(body.args) : '[]',
      env: body.transport === 'STDIO' ? JSON.stringify(body.env) : '{}',
      url: body.transport === 'HTTP' ? (body.url ?? null) : null,
      headers: body.transport === 'HTTP' ? JSON.stringify(body.headers) : '{}',
    });

    const mcpForFactory = (factoryId: string, id: string) => {
      const row = db
        .select()
        .from(mcpServers)
        .where(and(eq(mcpServers.id, id), eq(mcpServers.factoryId, factoryId)))
        .get();
      if (!row) throw new AppError('resource_not_found', 'MCP server not found', 404);
      return row;
    };

    const assertUniqueName = (factoryId: string, name: string, exceptId?: string): void => {
      const clash = db
        .select()
        .from(mcpServers)
        .where(eq(mcpServers.factoryId, factoryId))
        .all()
        .find((row) => row.name === name && row.id !== exceptId);
      if (clash) throw new AppError('conflict', 'An MCP server with this name already exists', 409);
    };

    const attachedServers = (factoryId: string, agentId: string): McpServerDto[] => {
      const attached = db
        .select()
        .from(agentMcpServers)
        .where(eq(agentMcpServers.agentId, agentId))
        .all()
        .map((row) => row.mcpServerId);
      if (!attached.length) return [];
      return db
        .select()
        .from(mcpServers)
        .where(and(eq(mcpServers.factoryId, factoryId), inArray(mcpServers.id, attached)))
        .all()
        .map(toMcpServerDto)
        .sort((a, b) => a.name.localeCompare(b.name));
    };

    // ---- Factory MCP servers ----

    app.get<{ Params: { uid: string } }>(
      '/api/app/factories/:uid/mcp-servers',
      { preHandler: app.authenticate },
      async (request) => {
        const { factory } = await factoryCtx(request, request.params.uid, 'VIEWER');
        return {
          mcpServers: db
            .select()
            .from(mcpServers)
            .where(eq(mcpServers.factoryId, factory.id))
            .all()
            .map(toMcpServerDto)
            .sort((a, b) => a.name.localeCompare(b.name)),
        };
      },
    );

    app.post<{ Params: { uid: string } }>(
      '/api/app/factories/:uid/mcp-servers',
      { preHandler: app.authenticate },
      async (request, reply) => {
        const { user, factory } = await factoryCtx(request, request.params.uid, 'EDITOR');
        const body = McpBody.parse(request.body);
        assertUniqueName(factory.id, body.name);
        const id = newId.mcpServer();
        db.transaction((tx) => {
          tx.insert(mcpServers)
            .values({ id, factoryId: factory.id, name: body.name, transport: body.transport, enabled: body.enabled, ...columnsFor(body) })
            .run();
          writeAudit(tx, {
            actorUserId: user.id,
            action: 'mcp_server.created',
            subjectType: 'mcp_server',
            subjectId: id,
            detail: { name: body.name, transport: body.transport },
          });
          syncFactoryFiles(tx, factory.id);
        });
        reply.code(201);
        return { mcpServer: toMcpServerDto(mcpForFactory(factory.id, id)) };
      },
    );

    app.patch<{ Params: { uid: string; mcpServerId: string } }>(
      '/api/app/factories/:uid/mcp-servers/:mcpServerId',
      { preHandler: app.authenticate },
      async (request) => {
        const { user, factory } = await factoryCtx(request, request.params.uid, 'EDITOR');
        const body = McpBody.parse(request.body);
        mcpForFactory(factory.id, request.params.mcpServerId);
        assertUniqueName(factory.id, body.name, request.params.mcpServerId);
        db.transaction((tx) => {
          tx.update(mcpServers)
            .set({ name: body.name, transport: body.transport, enabled: body.enabled, ...columnsFor(body) })
            .where(eq(mcpServers.id, request.params.mcpServerId))
            .run();
          writeAudit(tx, {
            actorUserId: user.id,
            action: 'mcp_server.updated',
            subjectType: 'mcp_server',
            subjectId: request.params.mcpServerId,
            detail: { name: body.name, transport: body.transport },
          });
          syncFactoryFiles(tx, factory.id);
        });
        return { mcpServer: toMcpServerDto(mcpForFactory(factory.id, request.params.mcpServerId)) };
      },
    );

    app.delete<{ Params: { uid: string; mcpServerId: string } }>(
      '/api/app/factories/:uid/mcp-servers/:mcpServerId',
      { preHandler: app.authenticate },
      async (request) => {
        const { user, factory } = await factoryCtx(request, request.params.uid, 'EDITOR');
        mcpForFactory(factory.id, request.params.mcpServerId);
        db.transaction((tx) => {
          writeAudit(tx, {
            actorUserId: user.id,
            action: 'mcp_server.deleted',
            subjectType: 'mcp_server',
            subjectId: request.params.mcpServerId,
          });
          tx.delete(mcpServers).where(eq(mcpServers.id, request.params.mcpServerId)).run();
          syncFactoryFiles(tx, factory.id);
        });
        return { ok: true };
      },
    );

    // ---- Global MCP servers ----

    app.get('/api/app/mcp-servers', { preHandler: app.authenticate }, async (request) => {
      const user = requireUser(request);
      const out: Array<Record<string, unknown>> = [];
      for (const access of listFactoryAccess(db, user.id)) {
        for (const row of db.select().from(mcpServers).where(eq(mcpServers.factoryId, access.factory.id)).all()) {
          out.push({
            ...toMcpServerDto(row),
            factory: { uid: access.factory.uid, name: access.factory.name },
          });
        }
      }
      return { mcpServers: out.sort((a, b) => String(a.name).localeCompare(String(b.name))) };
    });

    // ---- Agent attachments ----

    app.get<{ Params: { uid: string; agentId: string } }>(
      '/api/app/factories/:uid/agents/:agentId/mcp-servers',
      { preHandler: app.authenticate },
      async (request) => {
        const { factory } = await factoryCtx(request, request.params.uid, 'VIEWER');
        const agent = db
          .select()
          .from(agents)
          .where(and(eq(agents.id, request.params.agentId), eq(agents.factoryId, factory.id)))
          .get();
        if (!agent) throw new AppError('resource_not_found', 'Agent not found', 404);
        return { mcpServers: attachedServers(factory.id, agent.id) };
      },
    );

    app.put<{ Params: { uid: string; agentId: string } }>(
      '/api/app/factories/:uid/agents/:agentId/mcp-servers',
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

        const wanted = new Set(body.mcpServerIds);
        const rows = wanted.size
          ? db
              .select()
              .from(mcpServers)
              .where(and(eq(mcpServers.factoryId, factory.id), inArray(mcpServers.id, [...wanted])))
              .all()
          : [];
        if (rows.length !== wanted.size) {
          throw new AppError('invalid_request', 'One or more MCP servers do not belong to this factory', 400);
        }

        db.transaction((tx) => {
          tx.delete(agentMcpServers).where(eq(agentMcpServers.agentId, agent.id)).run();
          for (const row of rows) {
            tx.insert(agentMcpServers).values({ agentId: agent.id, mcpServerId: row.id }).run();
          }
          writeAudit(tx, {
            actorUserId: user.id,
            action: 'agent.mcp_servers.updated',
            subjectType: 'agent',
            subjectId: agent.id,
            detail: { mcpServers: rows.map((row) => row.name) },
          });
          syncFactoryFiles(tx, factory.id);
        });
        return { mcpServers: attachedServers(factory.id, agent.id) };
      },
    );
  };
}
