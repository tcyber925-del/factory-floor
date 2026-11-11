import type { FastifyInstance } from 'fastify';
import type { Sqlite } from '../../db/client';
import type { RuntimeConfig } from '../../shared/config';

export function createHealthRoutes(deps: { sqlite: Sqlite; config: RuntimeConfig }) {
  return async function healthRoutes(app: FastifyInstance): Promise<void> {
    app.get('/api/health', async (_request, reply) => {
      let dbStatus: 'ok' | 'error' = 'ok';
      try {
        deps.sqlite.prepare('select 1').get();
      } catch {
        dbStatus = 'error';
      }
      if (dbStatus === 'error') reply.status(503);

      return {
        status: dbStatus === 'ok' ? 'ok' : 'degraded',
        db: dbStatus,
        worker: 'idle',
        scheduler: 'idle',
        demoMode: deps.config.demoMode,
        harnesses: {
          demo: 'available',
          openai: deps.config.openaiApiKey ? 'configured' : 'unavailable',
          anthropic: deps.config.anthropicApiKey ? 'configured' : 'unavailable',
          'claude-code': 'unknown',
          codex: 'unknown',
        },
        time: new Date().toISOString(),
      };
    });
  };
}
