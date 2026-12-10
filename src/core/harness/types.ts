import type {
  AgentDto,
  ArtifactKind,
  RepositoryDto,
  RunDto,
  RunStage,
  WorkItemDto,
} from '../../shared/types';

/** Structural subset of the factory row the harness needs. */
export interface HarnessFactory {
  id: string;
  uid: string;
  name: string;
  alias: string;
  settings: Record<string, unknown>;
}

export interface HarnessEvent {
  type: string;
  title: string;
  detail?: string;
  payload?: Record<string, unknown>;
}

export interface ArtifactInput {
  kind: ArtifactKind;
  name: string;
  content: string;
  mime?: string;
  path?: string;
}

export interface PullRequestInput {
  title: string;
  body: string;
  branch: string;
  baseBranch: string;
  /** Set when the harness already opened the forge PR, so the local row can adopt it. */
  url?: string | null;
  number?: number | null;
  /** Provider draft state; omit it when the provider did not report one. */
  draft?: boolean;
}

export interface HarnessContext {
  run: RunDto;
  workItem: WorkItemDto;
  factory: HarnessFactory;
  agent: AgentDto;
  repositories: RepositoryDto[];
  /** Absolute path to the run workspace. */
  workspace: string;
  /** Agent prompt plus the foreman policy. */
  instructions: string;
  skills: { name: string; content: string }[];
  secrets: Record<string, string>;
  /** Read-only when `ALLOW_AGENT_COMMANDS` is false. */
  allowCommands: boolean;
  /** True when the factory defines an enabled VERIFY agent (§10.6). */
  hasVerifyAgent: boolean;
  /** Multiplier applied to simulated step delays. */
  demoSpeed: number;
  signal: AbortSignal;
  emit(event: HarnessEvent): Promise<void>;
}

export interface HarnessResult {
  summary: string;
  artifacts: ArtifactInput[];
  branch?: string;
  baseBranch?: string;
  /**
   * Base ref for the orchestrator's diff when it differs from `baseBranch`,
   * such as the updated `origin/<base>` after a remote adoption.
   */
  diffBase?: string;
  commitSha?: string;
  pullRequest?: PullRequestInput;
  inputTokens?: number;
  outputTokens?: number;
  costCents?: number;
  status: 'SUCCEEDED' | 'BLOCKED' | 'FAILED';
  error?: string;
  /**
   * Stage a TRIAGE/foreman run routes the work item to (§8.5). When absent the
   * orchestrator uses its default TRIAGE → SPEC transition.
   */
  nextStage?: RunStage;
}

export interface Harness {
  id: 'demo' | 'openai' | 'anthropic' | 'openhands' | 'claude-code' | 'codex' | 'unknown';
  label: string;
  isAvailable(): Promise<{ available: boolean; reason?: string }>;
  run(ctx: HarnessContext): Promise<HarnessResult>;
}

export interface Finding {
  path: string;
  line: number | null;
  severity: 'blocking' | 'advisory';
  message: string;
}

export interface ForemanDecision {
  stage: RunStage;
  plan: string;
  /** True when the decision skips spec (docs-only/typo with `specApproval: auto`). */
  specSkipped: boolean;
}

export type SpecApproval = 'required' | 'auto' | 'never';
