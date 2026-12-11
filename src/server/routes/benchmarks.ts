import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { summarizeResults } from '../../core/benchmark-results';
import {
  addBenchmarkTask,
  cancelBenchmarkRun,
  createBenchmark,
  deleteBenchmark,
  deleteBenchmarkTask,
  findBenchmarkByUid,
  findBenchmarkRunByUid,
  getBenchmarkRun,
  launchBenchmark,
  listBenchmarkRuns,
  listBenchmarkTasks,
  listBenchmarks,
  listTrials,
  updateBenchmark,
  type BenchmarkConfiguration,
} from '../../core/benchmarks';
import {
  allowsSyntheticActors,
  assertHumanActor,
  gateCapabilities,
  type Actor,
} from '../../core/rbac';
import type { ProbeConfig } from '../../core/live/probe';
import type { EventPublisher } from '../../core/work-items';
import type { Db } from '../../db/client';
import { AppError } from '../../shared/errors';
import type { AuthUser } from '../../shared/types';

const ConfigurationBody = z.object({
  harness: z.string().trim().min(1).max(120),
  model: z.string().trim().max(120).nullable().optional(),
  runner: z.string().trim().max(120).nullable().optional(),
  label: z.string().trim().max(120).optional(),
});

const TaskBody = z.object({
  name: z.string().trim().min(1).max(200),
  prompt: z.string().trim().min(1).max(20_000),
  correctnessCriteria: z.string().max(20_000).optional(),
  sourceRunId: z.string().min(1).nullable().optional(),
});

const CreateBody = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().max(4000).optional(),
  agentId: z.string().min(1).nullable().optional(),
  tasks: z.array(TaskBody).max(50).optional(),
});

const UpdateBody = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  description: z.string().max(4000).optional(),
  agentId: z.string().min(1).nullable().optional(),
});

const LaunchBody = z.object({
  configurations: z.array(ConfigurationBody).min(2),
  scorerIds: z.array(z.string().min(1)).max(50).optional(),
  repetitions: z.number().int().min(1).max(20).optional(),
  concurrency: z.number().int().min(1).max(8).optional(),
});

function actorOf(request: { auth: AuthUser | null }, allowSynthetic: boolean): Actor {
  if (!request.auth) {
    throw new AppError('authentication_required', 'Sign in to continue', 401);
  }
  return { ...request.auth, allowSynthetic };
}

function toConfigurations(
  body: z.infer<typeof LaunchBody>['configurations'],
): BenchmarkConfiguration[] {
  return body.map((config) => ({
    harness: config.harness,
    model: config.model ?? null,
    runner: config.runner ?? null,
    label: config.label ?? config.harness,
  }));
}

export function createBenchmarkRoutes(deps: {
  db: Db;
  events: EventPublisher;
  config: ProbeConfig & { demoMode: boolean };
}) {
  const { db, events, config } = deps;

  return async function benchmarkRoutes(app: FastifyInstance): Promise<void> {
    const suiteOr404 = (factoryId: string, uid: string) => {
      const suite = findBenchmarkByUid(db, factoryId, uid);
      if (!suite) throw new AppError('resource_not_found', 'Benchmark not found', 404);
      return suite;
    };

    const runOr404 = (suiteId: string, uid: string) => {
      const run = findBenchmarkRunByUid(db, suiteId, uid);
      if (!run) throw new AppError('resource_not_found', 'Benchmark run not found', 404);
      return run;
    };

    app.get<{ Params: { uid: string } }>(
      '/api/app/factories/:uid/benchmarks',
      { preHandler: app.authenticate },
      async (request) => {
        const { factory } = await app.authorizeFactory(request, request.params.uid, 'VIEWER');
        return { benchmarks: listBenchmarks(db, factory.id) };
      },
    );

    app.post<{ Params: { uid: string } }>(
      '/api/app/factories/:uid/benchmarks',
      { preHandler: app.authenticate },
      async (request, reply) => {
        const { factory } = await app.authorizeFactory(request, request.params.uid, 'FACTORY_USER');
        const body = CreateBody.parse(request.body);
        const benchmark = createBenchmark(db, {
          factoryId: factory.id,
          actorUserId: request.auth?.id ?? null,
          ...body,
        });
        reply.code(201);
        return { benchmark: { ...benchmark, tasks: listBenchmarkTasks(db, benchmark.id) } };
      },
    );

    app.get<{ Params: { uid: string; suiteUid: string } }>(
      '/api/app/factories/:uid/benchmarks/:suiteUid',
      { preHandler: app.authenticate },
      async (request) => {
        const { factory, role } = await app.authorizeFactory(
          request,
          request.params.uid,
          'VIEWER',
        );
        const benchmark = suiteOr404(factory.id, request.params.suiteUid);
        return {
          benchmark,
          tasks: listBenchmarkTasks(db, benchmark.id),
          runs: listBenchmarkRuns(db, benchmark.id),
          capabilities: {
            cancelRun: gateCapabilities({
              ...actorOf(request, allowsSyntheticActors(config)),
              role,
            }).cancel,
          },
        };
      },
    );

    app.patch<{ Params: { uid: string; suiteUid: string } }>(
      '/api/app/factories/:uid/benchmarks/:suiteUid',
      { preHandler: app.authenticate },
      async (request) => {
        const { factory } = await app.authorizeFactory(request, request.params.uid, 'FACTORY_USER');
        const existing = suiteOr404(factory.id, request.params.suiteUid);
        const body = UpdateBody.parse(request.body);
        return {
          benchmark: updateBenchmark(db, existing.id, {
            ...body,
            actorUserId: request.auth?.id ?? null,
          }),
        };
      },
    );

    app.delete<{ Params: { uid: string; suiteUid: string } }>(
      '/api/app/factories/:uid/benchmarks/:suiteUid',
      { preHandler: app.authenticate },
      async (request, reply) => {
        const { factory } = await app.authorizeFactory(request, request.params.uid, 'FACTORY_USER');
        const existing = suiteOr404(factory.id, request.params.suiteUid);
        deleteBenchmark(db, existing.id, request.auth?.id ?? null);
        reply.code(204);
        return null;
      },
    );

    app.get<{ Params: { uid: string; suiteUid: string } }>(
      '/api/app/factories/:uid/benchmarks/:suiteUid/tasks',
      { preHandler: app.authenticate },
      async (request) => {
        const { factory } = await app.authorizeFactory(request, request.params.uid, 'VIEWER');
        const benchmark = suiteOr404(factory.id, request.params.suiteUid);
        return { tasks: listBenchmarkTasks(db, benchmark.id) };
      },
    );

    app.post<{ Params: { uid: string; suiteUid: string } }>(
      '/api/app/factories/:uid/benchmarks/:suiteUid/tasks',
      { preHandler: app.authenticate },
      async (request, reply) => {
        const { factory } = await app.authorizeFactory(request, request.params.uid, 'FACTORY_USER');
        const benchmark = suiteOr404(factory.id, request.params.suiteUid);
        const body = TaskBody.parse(request.body);
        reply.code(201);
        return {
          task: addBenchmarkTask(db, benchmark.id, body, request.auth?.id ?? null),
        };
      },
    );

    app.delete<{ Params: { uid: string; suiteUid: string; taskId: string } }>(
      '/api/app/factories/:uid/benchmarks/:suiteUid/tasks/:taskId',
      { preHandler: app.authenticate },
      async (request, reply) => {
        const { factory } = await app.authorizeFactory(request, request.params.uid, 'FACTORY_USER');
        const benchmark = suiteOr404(factory.id, request.params.suiteUid);
        deleteBenchmarkTask(db, benchmark.id, request.params.taskId, request.auth?.id ?? null);
        reply.code(204);
        return null;
      },
    );

    app.get<{ Params: { uid: string; suiteUid: string } }>(
      '/api/app/factories/:uid/benchmarks/:suiteUid/runs',
      { preHandler: app.authenticate },
      async (request) => {
        const { factory } = await app.authorizeFactory(request, request.params.uid, 'VIEWER');
        const benchmark = suiteOr404(factory.id, request.params.suiteUid);
        return { runs: listBenchmarkRuns(db, benchmark.id) };
      },
    );

    app.post<{ Params: { uid: string; suiteUid: string } }>(
      '/api/app/factories/:uid/benchmarks/:suiteUid/runs',
      { preHandler: app.authenticate },
      async (request, reply) => {
        const { factory } = await app.authorizeFactory(request, request.params.uid, 'FACTORY_USER');
        const benchmark = suiteOr404(factory.id, request.params.suiteUid);
        const body = LaunchBody.parse(request.body);
        const run = launchBenchmark(db, events, {
          benchmarkId: benchmark.id,
          configurations: toConfigurations(body.configurations),
          scorerIds: body.scorerIds ?? [],
          repetitions: body.repetitions,
          concurrency: body.concurrency,
          actorUserId: request.auth?.id ?? null,
        }, config);
        reply.code(201);
        return { run, trials: listTrials(db, run.id) };
      },
    );

    app.get<{ Params: { uid: string; suiteUid: string; runUid: string } }>(
      '/api/app/factories/:uid/benchmarks/:suiteUid/runs/:runUid',
      { preHandler: app.authenticate },
      async (request) => {
        const { factory } = await app.authorizeFactory(request, request.params.uid, 'VIEWER');
        const benchmark = suiteOr404(factory.id, request.params.suiteUid);
        const run = runOr404(benchmark.id, request.params.runUid);
        return { run, trials: listTrials(db, run.id) };
      },
    );

    app.get<{ Params: { uid: string; suiteUid: string; runUid: string } }>(
      '/api/app/factories/:uid/benchmarks/:suiteUid/runs/:runUid/trials',
      { preHandler: app.authenticate },
      async (request) => {
        const { factory } = await app.authorizeFactory(request, request.params.uid, 'VIEWER');
        const benchmark = suiteOr404(factory.id, request.params.suiteUid);
        const run = runOr404(benchmark.id, request.params.runUid);
        return { trials: listTrials(db, run.id) };
      },
    );

    app.get<{ Params: { uid: string; suiteUid: string; runUid: string } }>(
      '/api/app/factories/:uid/benchmarks/:suiteUid/runs/:runUid/results',
      { preHandler: app.authenticate },
      async (request) => {
        const { factory } = await app.authorizeFactory(request, request.params.uid, 'VIEWER');
        const benchmark = suiteOr404(factory.id, request.params.suiteUid);
        const run = runOr404(benchmark.id, request.params.runUid);
        return { results: summarizeResults(db, run.id) };
      },
    );

    app.post<{ Params: { uid: string; suiteUid: string; runUid: string } }>(
      '/api/app/factories/:uid/benchmarks/:suiteUid/runs/:runUid/cancel',
      { preHandler: app.authenticate },
      async (request) => {
        const { factory } = await app.authorizeFactory(request, request.params.uid, 'FACTORY_USER');
        // Stopping work is a human decision, the same as cancelling a work item.
        assertHumanActor(actorOf(request, allowsSyntheticActors(config)), 'cancel a benchmark run');
        const benchmark = suiteOr404(factory.id, request.params.suiteUid);
        const run = runOr404(benchmark.id, request.params.runUid);
        const cancelled = cancelBenchmarkRun(db, run.id, request.auth?.id ?? null);
        return { run: getBenchmarkRun(db, cancelled.id) ?? cancelled };
      },
    );
  };
}
