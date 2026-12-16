import type { Db } from '../db/client';
import { agents } from '../db/schema';
import { newId, uuid } from './ids';
import type { AgentType } from '../shared/types';
import { AppError } from '../shared/errors';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

export const BUILTIN_MODELS = [
  'auto', 'gpt-5', 'gpt-5-mini', 'o3', 'claude-4.5-sonnet', 'demo',
] as const;
export const INTERNAL_HARNESSES = [
  'demo', 'openai', 'anthropic', 'openhands', 'claude-code', 'codex',
] as const;

/** Names the vendored schema accepts, including ones the runtime cannot execute. */
export const OFFICIAL_HARNESSES = ['claude', 'claude-code', 'codex', 'gemini', 'oz', 'pi'] as const;

/** Every harness a stored run can carry, from either the runtime or a definition. */
export const FILTERABLE_HARNESSES: readonly string[] = [
  ...new Set<string>([...INTERNAL_HARNESSES, ...OFFICIAL_HARNESSES]),
];

export const HARNESS_ALIASES: Record<string, string> = {
  oz: 'demo', claude: 'claude-code', 'claude-code': 'claude-code', codex: 'codex',
};

export function normalizeHarness(value: string): string {
  // `in`/direct indexing would also see inherited names such as `constructor`.
  return Object.hasOwn(HARNESS_ALIASES, value) ? (HARNESS_ALIASES[value] ?? value) : value;
}

/**
 * Every spelling a harness filter value can match. Runs store the harness the
 * agent declared, which may be an alias (`oz`, `claude`) or the internal name,
 * so a filter has to accept both directions.
 */
export function harnessFilterValues(value: string): string[] {
  const normalized = normalizeHarness(value);
  return [
    ...new Set([
      value,
      normalized,
      ...Object.keys(HARNESS_ALIASES).filter((alias) => HARNESS_ALIASES[alias] === normalized),
    ]),
  ];
}

export function normalizeModelOrHarness(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

export function assertModelOrHarness(model: string | null | undefined, harness: string | null | undefined, routerNames: string[]): void {
  if (model && harness) throw new AppError('invalid_request', 'model and harness are mutually exclusive', 400);
  if (model && ![...BUILTIN_MODELS, ...routerNames].includes(model)) {
    throw new AppError('invalid_request', `Unknown model or router "${model}"`, 400);
  }
  if (harness && !INTERNAL_HARNESSES.includes(normalizeHarness(harness) as never)) {
    throw new AppError('invalid_request', `Unsupported harness "${harness}"`, 400);
  }
}

interface AgentTemplate {
  name: string;
  displayName: string;
  agentType: AgentType;
  description: string;
  instructions: string;
}

/** Original prompts written for this clone; none are copied from Warp. */
export const DEFAULT_AGENTS: AgentTemplate[] = [
  {
    name: 'foreman',
    displayName: 'Foreman',
    agentType: 'FOREMAN',
    description: 'Decides how each work item moves through the factory.',
    instructions: 'Read the work item and the repository context. Decide whether the work needs triage, a written spec, or can go straight to implementation. Keep the decision short and state which stage runs next. Do not approve a spec or merge a pull request; those are human gates.',
  },
  {
    name: 'triage',
    displayName: 'Triage',
    agentType: 'TRIAGE',
    description: 'Finds the relevant code and estimates the size of the change.',
    instructions: 'Inspect the repository and identify the files, tests, and risks that matter for this work item. Return findings, open questions, and a size estimate of easy, medium, or hard. Do not change code.',
  },
  {
    name: 'spec',
    displayName: 'Spec',
    agentType: 'SPEC',
    description: 'Writes an implementation-ready specification.',
    instructions: 'Turn the work item and triage findings into a concise specification: the behavior to change, the files involved, the tests to add, and the risks. Stop at the specification; implementation waits for human approval when the factory requires it.',
  },
  {
    name: 'implementer',
    displayName: 'Implementer',
    agentType: 'IMPLEMENT',
    description: 'Makes the scoped change and proves it works.',
    instructions: 'Implement only what the work item or approved spec describes. Add or update tests for changed behavior, run the repository commands, and report the exact commands and results. Keep the change reviewable.',
  },
  {
    name: 'reviewer',
    displayName: 'Reviewer',
    agentType: 'REVIEW',
    description: 'Reviews the change adversarially before handoff.',
    instructions: 'Review the diff against the work item and the repository conventions. Look for correctness, security, test gaps, and unnecessary scope. Classify findings as blocking or advisory and cite the file and line. Do not merge or approve the change.',
  },
  {
    name: 'verifier',
    displayName: 'Verifier',
    agentType: 'VERIFY',
    description: 'Checks user-facing behavior in a real browser.',
    instructions: 'Run the application in an isolated workspace, exercise the acceptance criteria in a browser, and attach screenshots, console output, and the tested commit. If a browser is unavailable, report the run as blocked rather than guessing.',
  },
];

export const DEFAULT_AGENT_TYPES: AgentType[] = ['TRIAGE', 'SPEC', 'IMPLEMENT', 'REVIEW'];

export function createDefaultAgents(
  tx: Tx,
  factoryId: string,
  types: AgentType[],
  timestamp: string,
): void {
  const selected = new Set<AgentType>(['FOREMAN', ...types]);
  if ([...selected].filter((type) => type === 'FOREMAN').length !== 1) {
    throw new AppError('invalid_request', 'Exactly one Foreman is required', 400);
  }
  for (const template of DEFAULT_AGENTS) {
    if (!selected.has(template.agentType)) continue;
    tx.insert(agents).values({
      id: newId.agent(),
      uid: uuid(),
      factoryId,
      name: template.name,
      displayName: template.displayName,
      agentType: template.agentType,
      description: template.description,
      instructions: template.instructions,
      model: 'auto',
      enabled: true,
      isDefault: true,
      settings: '{}',
      metadata: '{}',
      createdAt: timestamp,
      updatedAt: timestamp,
    }).run();
  }
}
