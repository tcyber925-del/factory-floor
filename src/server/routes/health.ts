import type { FastifyInstance } from 'fastify';
import { binaryOnPath, probeHarness } from '../../core/live/probe';
import type { WorkerStatus } from '../../core/orchestrator';
import type { SchedulerStatus } from '../../core/scheduler';
import type { Sqlite } from '../../db/client';
import type { RuntimeConfig } from '../../shared/config';

export function createHealthRoutes(deps: {
  sqlite: Sqlite;
  config: RuntimeConfig;
  workerStatus: () => WorkerStatus;
  schedulerStatus: () => SchedulerStatus;
  schedulerLastTickAt: () => string | null;
}) {
  return async function healthRoutes(app: FastifyInstance): Promise<void> {
    const probeDeps = {
      config: deps.config,
      isOnPath: (binary: string) => binaryOnPath(binary, process.env.PATH),
    };

    app.get('/api/health', async (_request, reply) => {
      let dbStatus: 'ok' | 'error' = 'ok';
      try {
        deps.sqlite.prepare('select 1').get();
      } catch {
        dbStatus = 'error';
      }
      const worker = deps.workerStatus();
      const scheduler = deps.schedulerStatus();
      const status =
        dbStatus === 'ok' &&
        (worker === 'idle' || worker === 'running') &&
        (scheduler === 'idle' || scheduler === 'running')
          ? 'ok'
          : 'degraded';
      if (status === 'degraded') reply.status(503);

      const liveIds = ['openai', 'anthropic', 'openhands', 'claude-code', 'codex'] as const;
      const probes = await Promise.all(liveIds.map((id) => probeHarness(id, probeDeps)));

      const harnesses: Record<string, string> = { demo: 'available' };
      const harnessReasons: Record<string, string> = {};
      for (const [index, id] of liveIds.entries()) {
        const probe = probes[index];
        if (!probe) continue;
        harnesses[id] = probe.available ? 'configured' : 'unavailable';
        if (probe.reason) harnessReasons[id] = probe.reason;
      }

      return {
        status,
        db: dbStatus,
        worker,
        scheduler,
        schedulerLastTickAt: deps.schedulerLastTickAt(),
        demoMode: deps.config.demoMode,
        harnesses,
        harnessReasons,
        time: new Date().toISOString(),
      };
    });
  };
}
