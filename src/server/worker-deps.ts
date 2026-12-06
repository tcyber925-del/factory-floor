import type { Db } from '../db/client';
import { buildWorkerDeps, type WorkerDeps } from '../core/orchestrator/worker';
import type { EventPublisher } from '../core/work-items';
import type { RuntimeConfig } from '../shared/config';

/**
 * The server entrypoint's worker deps. Kept in its own module so a regression
 * test can prove the live settings are carried without starting the server.
 */
export function buildServerWorkerDeps(input: {
  db: Db;
  events: EventPublisher;
  config: RuntimeConfig;
}): WorkerDeps {
  return buildWorkerDeps(input);
}
