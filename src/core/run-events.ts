import { and, eq, gt } from 'drizzle-orm';
import type { Db } from '../db/client';
import { factories, runEvents, runs, workItems } from '../db/schema';
import type { RunEventDto } from '../shared/types';
import { newId } from './ids';
import { parseJson } from './json';
import type { EventPublisher } from './work-items';

function toDto(row: typeof runEvents.$inferSelect): RunEventDto {
  return {
    id: row.id,
    runId: row.runId,
    seq: row.seq,
    type: row.type,
    title: row.title,
    detail: row.detail,
    payload: parseJson<Record<string, unknown>>(row.payload, {}),
    createdAt: row.createdAt,
  };
}

export interface RecordRunEventInput {
  type: string;
  title: string;
  detail?: string;
  payload?: Record<string, unknown>;
}

/**
 * Appends to a run's event log. `seq` is computed inside the same transaction as
 * the insert so two events for one run can never share a sequence number.
 *
 * Pass `events` to also push the entry onto the domain bus as `run.event`; the
 * SSE route then filters it by factory like any other domain event.
 */
export function recordRunEvent(
  db: Db,
  runId: string,
  input: RecordRunEventInput,
  events?: EventPublisher,
): RunEventDto {
  const id = newId.runEvent();
  db.transaction((tx) => {
    const last = tx
      .select()
      .from(runEvents)
      .where(eq(runEvents.runId, runId))
      .all()
      .reduce((max, row) => Math.max(max, row.seq), 0);
    tx.insert(runEvents)
      .values({
        id,
        runId,
        seq: last + 1,
        type: input.type,
        title: input.title,
        detail: input.detail ?? '',
        payload: JSON.stringify(input.payload ?? {}),
        createdAt: new Date().toISOString(),
      })
      .run();
  });
  const dto = toDto(db.select().from(runEvents).where(eq(runEvents.id, id)).get()!);
  if (events) publishRunEvent(db, events, runId, dto);
  return dto;
}

function publishRunEvent(db: Db, events: EventPublisher, runId: string, dto: RunEventDto): void {
  const run = db.select().from(runs).where(eq(runs.id, runId)).get();
  if (!run) return;
  const factory = db.select().from(factories).where(eq(factories.id, run.factoryId)).get();
  if (!factory) return;
  const workItem = db.select().from(workItems).where(eq(workItems.id, run.workItemId)).get();
  events.publish({
    type: 'run.event',
    factoryId: run.factoryId,
    factoryUid: factory.uid,
    workItemUid: workItem?.uid,
    data: { runUid: run.uid, seq: dto.seq, kind: dto.type, title: dto.title },
  });
}

export function listRunEvents(db: Db, runId: string, after = 0): RunEventDto[] {
  return db
    .select()
    .from(runEvents)
    .where(and(eq(runEvents.runId, runId), gt(runEvents.seq, after)))
    .all()
    .map(toDto)
    .sort((a, b) => a.seq - b.seq);
}
