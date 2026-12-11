import { CronExpressionParser } from 'cron-parser';
import { and, eq, lte } from 'drizzle-orm';
import type { Db } from '../db/client';
import { automationSchedules, automations } from '../db/schema';
import { writeAudit } from './audit';
import { dispatchNextRun } from './orchestrator/worker';
import type { WorkerDeps } from './orchestrator/worker';
import { createWorkItem } from './work-items';

/**
 * §11.4. Cron is always UTC: a `CRON_TZ=` prefix or a six-field seconds form
 * is rejected rather than silently reinterpreted.
 */

const DESCRIPTOR_ALIASES = new Set([
  '@annually',
  '@yearly',
  '@monthly',
  '@weekly',
  '@daily',
  '@midnight',
  '@hourly',
]);

const EVERY_UNIT_MS: Record<string, number> = {
  s: 1000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
};

/** `@every <n><s|m|h|d>` — cron-parser has no equivalent, so parse it here. */
function parseEvery(descriptor: string, from: Date): Date | null {
  const match = /^@every\s+(\d+)\s*([smhd])$/.exec(descriptor);
  if (match === null) return null;
  const amount = Number(match[1]);
  const unit = EVERY_UNIT_MS[match[2]!];
  if (amount <= 0 || unit === undefined) return null;
  return new Date(from.getTime() + amount * unit);
}

export function parseCron(expression: string, from: Date): Date {
  const trimmed = expression.trim();

  if (/CRON_TZ=|(^|\s)TZ=/i.test(trimmed)) {
    throw new Error('Cron expressions are always UTC; a CRON_TZ or TZ prefix is not allowed');
  }

  if (trimmed.startsWith('@every')) {
    const next = parseEvery(trimmed, from);
    if (next === null) {
      throw new Error(`Malformed @every descriptor: ${trimmed} (expected e.g. "@every 1h")`);
    }
    return next;
  }

  if (trimmed.startsWith('@')) {
    const alias = trimmed.toLowerCase();
    if (!DESCRIPTOR_ALIASES.has(alias)) {
      throw new Error(`Unknown cron descriptor: ${trimmed}`);
    }
    return CronExpressionParser.parse(alias, { currentDate: from }).next().toDate();
  }

  // cron-parser tolerates four- and six-field input; the schema does not.
  const fields = trimmed.split(/\s+/);
  if (fields.length !== 5) {
    throw new Error(
      `Cron expressions must have exactly five fields (found ${fields.length}): ${trimmed}`,
    );
  }

  return CronExpressionParser.parse(trimmed, { currentDate: from }).next().toDate();
}

export interface TickOptions {
  now?: () => string;
  dataDir: string;
  /** Present in the server; tests that only assert rows omit it. */
  logger?: { warn: (obj: unknown, msg: string) => void; error: (obj: unknown, msg: string) => void };
  /**
   * Starts the TRIAGE run for a schedule's work item. Omitted in tests that
   * only assert the item exists.
   */
  worker?: WorkerDeps;
}

interface ClaimedSchedule {
  id: string;
  automationId: string;
  cron: string;
  nextRunAt: string;
}

/** `paused` reports a schedule that was disabled instead of claimed. */
type ClaimOutcome = ClaimedSchedule | { paused: true };

/**
 * Claims one due schedule inside the caller's transaction: the conditional
 * update matches only while `next_run_at` still equals the value we read, so two
 * ticks at the same instant cannot both fire. Returns the claimed row, or null
 * when the claim lost.
 */
function claimScheduleInTx(db: Db, nowIso: string): ClaimOutcome | null {
  const due = db
    .select({
      id: automationSchedules.id,
      automationId: automationSchedules.automationId,
      cron: automationSchedules.cron,
      nextRunAt: automationSchedules.nextRunAt,
      enabled: automations.enabled,
    })
    .from(automationSchedules)
    .innerJoin(automations, eq(automations.id, automationSchedules.automationId))
    .where(
      and(
        eq(automationSchedules.paused, false),
        lte(automationSchedules.nextRunAt, nowIso),
        eq(automations.enabled, true),
      ),
    )
    .all()
    .sort((a, b) => a.nextRunAt.localeCompare(b.nextRunAt));

  const candidate = due[0];
  if (candidate === undefined) return null;

  let nextRunAt: string;
  try {
    nextRunAt = parseCron(candidate.cron, new Date(nowIso)).toISOString();
  } catch {
    // An unparseable cron would throw on every tick with this row still first,
    // so no other schedule would ever run. Pause it and let the loop continue;
    // pausing removes it from the due set, so the next pass makes progress.
    db.update(automationSchedules)
      .set({ paused: true, updatedAt: nowIso })
      .where(eq(automationSchedules.id, candidate.id))
      .run();
    writeAudit(db, {
      actorUserId: null,
      action: 'schedule.paused',
      subjectType: 'automation_schedule',
      subjectId: candidate.id,
      detail: { automationId: candidate.automationId, cron: candidate.cron, reason: 'invalid_cron' },
    });
    return { paused: true };
  }

  const claimed = db
    .update(automationSchedules)
    .set({ nextRunAt, lastRunAt: nowIso, updatedAt: nowIso })
    .where(
      and(
        eq(automationSchedules.id, candidate.id),
        eq(automationSchedules.nextRunAt, candidate.nextRunAt),
      ),
    )
    .run();
  if (claimed.changes !== 1) return null;

  return {
    id: candidate.id,
    automationId: candidate.automationId,
    cron: candidate.cron,
    nextRunAt: candidate.nextRunAt,
  };
}


/**
 * Runs one scheduler pass: claims and fires every due schedule. Claim, work
 * item, and audit commit together, so a failure anywhere rolls the claim back
 * and the next tick retries instead of silently skipping the run.
 */
export function tick(db: Db, options: TickOptions): { fired: number } {
  const now = options.now ?? (() => new Date().toISOString());
  let fired = 0;

  for (;;) {
    const nowIso = now();
    const claimed = db.transaction(
      (tx) => {
        const txDb = tx as unknown as Db;
        const claim = claimScheduleInTx(txDb, nowIso);
        if (claim === null) return null;
        // A paused schedule produced no work, but the loop must keep going so
        // the remaining due rows still fire.
        if ('paused' in claim) return { paused: true };

        const automation = txDb
          .select()
          .from(automations)
          .where(eq(automations.id, claim.automationId))
          .get();
        if (automation === undefined) return null;

        const item = createWorkItem(txDb, {
          factoryId: automation.factoryId,
          requesterUserId: null,
          title: `${automation.name} — schedule ${claim.cron}`,
          prompt: automation.prompt,
          sourceType: 'SCHEDULE',
          sourceRef: {
            provider: 'schedule',
            event: 'cron_fired',
            automationId: automation.id,
            scheduleId: claim.id,
            cron: claim.cron,
            firedAt: nowIso,
          },
          createdAt: nowIso,
        });

        writeAudit(txDb, {
          actorUserId: null,
          action: 'schedule.fired',
          subjectType: 'automation_schedule',
          subjectId: claim.id,
          detail: { automationId: automation.id, cron: claim.cron },
        });

        return { claim, item };
      },
      { behavior: 'immediate' },
    );

    if (claimed === null) break;
    if ('paused' in claimed) {
      // Pausing an invalid cron made progress without firing anything; keep
      // looping so the other due schedules still get their turn.
      continue;
    }
    if (options.worker !== undefined) {
      options.worker.events.publish({
        type: 'work_item.created',
        factoryId: claimed.item.factoryId,
        factoryUid: claimed.item.factoryUid,
        workItemUid: claimed.item.uid,
        data: { title: claimed.item.title, stage: 'TRIAGE', status: 'ACTIVE' },
      });
      // The claim, the work item, and the audit row are already committed, so a
      // refused dispatch must not escape: it would abort the whole tick and skip
      // every other due schedule, and the occurrence is already spent because
      // `next_run_at` advanced. The item stays startable by hand.
      try {
        dispatchNextRun(options.worker, {
          factoryId: claimed.item.factoryId,
          workItemId: claimed.item.id,
          title: claimed.item.title,
          prompt: claimed.item.prompt,
          requesterUserId: null,
        });
      } catch (error) {
        options.logger?.warn(
          { err: error, workItemId: claimed.item.id },
          'schedule fired but no run could start; the work item stays startable',
        );
      }
    }
    fired += 1;
  }

  return { fired };
}

export interface SchedulerHandle {
  /** This handle's own state; independent of any other scheduler instance. */
  status(): SchedulerStatus;
  /** When this handle last completed a tick successfully, or null. */
  lastTickAt(): string | null;
  stop(): void;
}

const TICK_INTERVAL_MS = 15_000;

export type SchedulerStatus = 'stopped' | 'idle' | 'running';

/**
 * Every started handle, in start order. The server runs one scheduler and
 * passes that handle's own readers into `buildApp`; these module-level defaults
 * exist only for callers that did not inject one. They follow the newest handle
 * that is still live, so stopping one handle falls back to another. Multi-
 * instance health aggregation is out of scope.
 */
const activeSchedulers = new Set<SchedulerHandle>();

function newestActiveScheduler(): SchedulerHandle | null {
  let newest: SchedulerHandle | null = null;
  for (const handle of activeSchedulers) {
    if (handle.status() !== 'stopped') newest = handle;
  }
  return newest;
}

export function getSchedulerStatus(): SchedulerStatus {
  return newestActiveScheduler()?.status() ?? 'stopped';
}

export function getSchedulerLastTickAt(): string | null {
  return newestActiveScheduler()?.lastTickAt() ?? null;
}

/** The 15-second ticker. Returns a handle so shutdown (and tests) can stop it. */
export function startScheduler(db: Db, options: TickOptions): SchedulerHandle {
  const now = options.now ?? (() => new Date().toISOString());
  let stopped = false;
  let status: SchedulerStatus = 'idle';
  let lastTickAt: string | null = null;
  const timer = setInterval(() => {
    if (stopped) return;
    status = 'running';
    try {
      tick(db, options);
      lastTickAt = now();
    } catch (error) {
      // A single bad schedule must not kill the ticker; the next tick retries.
      // A failed tick does not advance `lastTickAt`.
      options.logger?.error({ err: error }, 'scheduler tick failed');
    } finally {
      if (!stopped) status = 'idle';
    }
  }, TICK_INTERVAL_MS);
  timer.unref();
  const handle: SchedulerHandle = {
    status: () => status,
    lastTickAt: () => lastTickAt,
    stop: () => {
      stopped = true;
      clearInterval(timer);
      status = 'stopped';
      activeSchedulers.delete(handle);
    },
  };
  activeSchedulers.add(handle);
  return handle;
}
