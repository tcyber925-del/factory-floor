import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  createProposal,
  groupFailures,
  listProposals,
  parseSelfImprovementSettings,
} from '../../core/self-improvement';
import type { Db } from '../../db/client';
import { factories } from '../../db/schema';
import { AppError } from '../../shared/errors';
import { PROPOSAL_STATUSES } from '../../shared/types';

const ListQuery = z.object({
  status: z.enum(PROPOSAL_STATUSES).optional(),
});

const CreateBody = z.object({
  groupKey: z.string().trim().min(1).max(500),
});

export function createSelfImprovementRoutes(deps: {
  db: Db;
  dataDir: string;
  liveMode?: boolean;
  githubToken?: string;
}) {
  const { db } = deps;

  return async function selfImprovementRoutes(app: FastifyInstance): Promise<void> {
    app.get<{ Params: { uid: string } }>(
      '/api/app/factories/:uid/self-improvement',
      { preHandler: app.authenticate },
      async (request) => {
        const { factory } = await app.authorizeFactory(request, request.params.uid, 'VIEWER');
        const query = ListQuery.parse(request.query);
        const row = db.select().from(factories).where(eq(factories.id, factory.id)).get();
        if (!row) throw new AppError('resource_not_found', 'Factory not found', 404);
        const settings = parseSelfImprovementSettings(row.settings);
        return {
          proposals: listProposals(db, factory.id, query.status),
          groups: groupFailures(db, factory.id),
          threshold: settings.failedRunThreshold,
        };
      },
    );

    app.post<{ Params: { uid: string } }>(
      '/api/app/factories/:uid/self-improvement/proposals',
      { preHandler: app.authenticate },
      async (request, reply) => {
        const { factory } = await app.authorizeFactory(
          request,
          request.params.uid,
          'FACTORY_USER',
        );
        const body = CreateBody.parse(request.body);
        const group = groupFailures(db, factory.id).find(
          (candidate) => candidate.groupKey === body.groupKey,
        );
        if (!group) throw new AppError('resource_not_found', 'Failure group not found', 404);
        const proposal = await createProposal(db, app.domainEvents, group, {
          dataDir: deps.dataDir,
          actorUserId: request.auth?.id ?? null,
          liveMode: deps.liveMode,
          githubToken: deps.githubToken,
        });
        reply.code(201);
        return { proposal };
      },
    );
  };
}
