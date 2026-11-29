import type { Db } from '../../db/client';
import { agents } from '../../db/schema';
import type { AgentDto, AgentType, Checkpoint, RunStage, WorkItemStage } from '../../shared/types';
import { parseJson } from '../json';

const STAGE_FOR_RUN: Record<RunStage, WorkItemStage> = {
  TRIAGE: 'TRIAGE',
  SPEC: 'SPEC',
  IMPLEMENT: 'IMPLEMENT',
  REVIEW: 'REVIEW',
  VERIFY: 'REVIEW',
};

export interface Dispatch {
  stage: RunStage;
  agent: AgentDto;
}

function toAgentDto(row: typeof agents.$inferSelect): AgentDto {
  return {
    ...row,
    agentType: row.agentType as AgentType,
    runnerName: null,
    environmentName: null,
    settings: parseJson<Record<string, unknown>>(row.settings, {}),
    metadata: parseJson<Record<string, unknown>>(row.metadata, {}),
  };
}

function enabledAgents(db: Db, factoryId: string): AgentDto[] {
  return db
    .select()
    .from(agents)
    .all()
    .filter((row) => row.factoryId === factoryId && Boolean(row.enabled))
    .map(toAgentDto);
}

function pickAgent(pool: AgentDto[], agentType: string): AgentDto | null {
  const matches = pool.filter((agent) => agent.agentType === agentType);
  if (matches.length === 0) return null;
  return matches.find((agent) => agent.isDefault) ?? matches[0]!;
}

export interface NextDispatchInput {
  factoryId: string;
  stage: WorkItemStage;
  checkpoint: Checkpoint;
  status: string;
  /**
   * True for a benchmark trial work item. A trial's run exists to measure a
   * configuration, so nothing may be dispatched after it: without this guard a
   * finished trial item is still ACTIVE and would queue a stray stage run.
   *
   * Required on purpose: an optional guard is silently lost by the next caller
   * that forgets it, and the failure would only show up as a stray run.
   */
  isBenchmark: boolean;
}

/**
 * A benchmark trial work item is labelled `benchmark` and carries the benchmark
 * ids in its source ref. It must never dispatch, and it cannot be followed up.
 * The label is the primary signal; the source ref is checked too because a
 * labels edit could drop `benchmark` and silently re-enable dispatch.
 */
export function isBenchmarkWorkItem(labels: string, sourceRef?: string | null): boolean {
  const parsed = parseJson<unknown>(labels, []);
  if (Array.isArray(parsed) && parsed.includes('benchmark')) return true;
  const ref = parseJson<Record<string, unknown>>(sourceRef ?? '', {});
  return typeof ref.benchmarkRunId === 'string' && ref.benchmarkRunId.length > 0;
}

/**
 * §8.5 stage → agent mapping. Returns the stage-advancing run to enqueue, or
 * `null` when the work item sits at a human gate, is terminal, is a benchmark
 * trial, or the factory has no agent of the required type.
 */
export function nextDispatchFor(db: Db, input: NextDispatchInput): Dispatch | null {
  if (input.isBenchmark) return null;
  if (input.status === 'WAITING_ON_HUMAN' && input.checkpoint !== 'NONE') return null;
  const pool = enabledAgents(db, input.factoryId);
  switch (input.stage) {
    case 'TRIAGE': {
      const agent = pickAgent(pool, 'TRIAGE') ?? pickAgent(pool, 'FOREMAN');
      return agent ? { stage: 'TRIAGE', agent } : null;
    }
    case 'SPEC': {
      const agent = pickAgent(pool, 'SPEC');
      return agent ? { stage: 'SPEC', agent } : null;
    }
    case 'IMPLEMENT': {
      const agent = pickAgent(pool, 'IMPLEMENT');
      return agent ? { stage: 'IMPLEMENT', agent } : null;
    }
    case 'REVIEW': {
      const agent = pickAgent(pool, 'REVIEW');
      return agent ? { stage: 'REVIEW', agent } : null;
    }
    default:
      return null;
  }
}

export function hasVerifyAgent(db: Db, factoryId: string): boolean {
  return enabledAgents(db, factoryId).some((agent) => agent.agentType === 'VERIFY');
}

export function workItemStageForRun(stage: RunStage): WorkItemStage {
  return STAGE_FOR_RUN[stage];
}
