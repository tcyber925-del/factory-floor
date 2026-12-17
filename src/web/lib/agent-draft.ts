import type { Agent, AgentType } from './types';

/** `inherit` keeps both sides null so the agent follows `agentDefaults`. */
export type AgentModelMode = 'inherit' | 'model' | 'harness';

export interface AgentDraft {
  displayName: string;
  agentType: AgentType;
  description: string;
  instructions: string;
  mode: AgentModelMode;
  model: string;
  harness: string;
  runnerId: string;
  environmentId: string;
  enabled: boolean;
  isDefault: boolean;
}

export const DEFAULT_MODEL = 'auto';
export const DEFAULT_HARNESS = 'demo';

export function draftFromAgent(agent: Agent): AgentDraft {
  return {
    displayName: agent.displayName,
    agentType: agent.agentType,
    description: agent.description,
    instructions: agent.instructions,
    mode: agent.harness ? 'harness' : agent.model ? 'model' : 'inherit',
    model: agent.model ?? DEFAULT_MODEL,
    harness: agent.harness ?? DEFAULT_HARNESS,
    runnerId: agent.runnerId ?? '',
    environmentId: agent.environmentId ?? '',
    enabled: agent.enabled,
    isDefault: agent.isDefault,
  };
}

export type ModelSelectionPatch =
  | { model: string }
  | { harness: string }
  | { model: null; harness: null };

/**
 * The model/harness part of a PATCH. `inherit` sends both nulls so saving an
 * unchanged inherited agent leaves it inheriting; one side sends only that side
 * and the API clears the other.
 */
export function modelSelectionPatch(
  mode: AgentModelMode,
  model: string,
  harness: string,
): ModelSelectionPatch {
  if (mode === 'harness') return { harness };
  if (mode === 'model') return { model };
  return { model: null, harness: null };
}
