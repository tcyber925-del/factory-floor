export type Role = 'ADMIN' | 'EDITOR' | 'FACTORY_USER' | 'VIEWER';
export type ActorType = 'USER' | 'AGENT';
/** PR authorship as stored in `pull_requests.author_type` (migration 0003). */
export type PullRequestAuthor = 'AGENT' | 'HUMAN';

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  isAgent: boolean;
  actorType: ActorType;
  /**
   * True for seeded, demo, or test identities. Synthetic identities hold roles
   * but are not real people, so in live mode they cannot satisfy a human-only
   * gate. Demo mode allows them explicitly through the server's actor flag.
   */
  isSynthetic: boolean;
  roles: Role[];
}

/**
 * Server-computed gate permissions. The web client renders controls from these
 * flags instead of re-deriving RBAC (or demo-mode policy) on its own.
 */
export interface GateCapabilities {
  approveSpec: boolean;
  merge: boolean;
  answer: boolean;
  cancel: boolean;
}

export interface AuthResult {
  token: string;
  user: AuthUser;
}

export interface RoleInput {
  teamRole?: Role | null;
  factoryRole?: Role | null;
}

export interface FactorySummary {
  id: string;
  uid: string;
  teamId: string;
  name: string;
  alias: string;
  description: string;
  avatar: string;
  definitionMode: string;
}

export const AGENT_TYPES = ['FOREMAN','TRIAGE','SPEC','IMPLEMENT','REVIEW','VERIFY','CUSTOM'] as const;
export type AgentType = (typeof AGENT_TYPES)[number];
export const WORK_ITEM_STAGES = ['TRIAGE','SPEC','IMPLEMENT','REVIEW','COMPLETE','CANCELLED'] as const;
export type WorkItemStage = (typeof WORK_ITEM_STAGES)[number];
export const WORK_ITEM_STATUSES = ['ACTIVE','WAITING_ON_HUMAN','BLOCKED','FAILED','COMPLETE','CANCELLED'] as const;
export type WorkItemStatus = (typeof WORK_ITEM_STATUSES)[number];
export const CHECKPOINTS = ['NONE','SPEC_APPROVAL','QUESTION','PR_REVIEW','MERGE'] as const;
export type Checkpoint = (typeof CHECKPOINTS)[number];
export const PRIORITIES = ['LOW','MEDIUM','HIGH','URGENT'] as const;
export type Priority = (typeof PRIORITIES)[number];
export const CONVERSATION_ROLES = ['USER','FOREMAN','AGENT','SYSTEM'] as const;
export type ConversationRole = (typeof CONVERSATION_ROLES)[number];
export const PROVIDERS = ['GITHUB','SLACK','LINEAR','JIRA','GITLAB','AZURE_DEVOPS','TEAMS','CUSTOM'] as const;
export type Provider = (typeof PROVIDERS)[number];

/**
 * API response shapes. JSON columns are exposed as parsed values, never as
 * strings, and secrets never include ciphertext, IV, or tag.
 */
export interface RepositoryDto {
  id: string; factoryId: string; owner: string; name: string;
  codeForge: Provider; defaultBranch: string; localPath: string | null;
  cloneUrl: string | null; isPrimary: boolean; createdAt: string;
}
export interface AgentDto {
  id: string; uid: string; factoryId: string; name: string; displayName: string;
  agentType: AgentType; description: string; instructions: string;
  model: string | null; harness: string | null; authSecretId: string | null;
  runnerId: string | null; runnerName: string | null;
  environmentId: string | null; environmentName: string | null;
  enabled: boolean; isDefault: boolean;
  settings: Record<string, unknown>; metadata: Record<string, unknown>;
  createdAt: string; updatedAt: string;
}
export interface RouterDto {
  id: string; factoryId: string; name: string; description: string;
  type: 'COMPLEXITY' | 'PROMPT'; defaultModel: string; routing: unknown;
  sourcePath: string | null;
}
export interface SkillDto {
  id: string; factoryId: string; agentId: string | null; name: string;
  description: string; content: string; sourcePath: string | null;
}
export interface RunnerDto {
  id: string; factoryId: string; name: string; description: string;
  os: 'linux' | 'macos' | 'windows'; arch: 'aarch64' | 'x86_64';
  vcpus: number; memoryGb: number; dockerImage: string | null;
  macosVersion: string | null; setupCommands: string[]; enabled: boolean;
}
export interface EnvironmentDto {
  id: string; factoryId: string; name: string; description: string;
  image: string | null; repositories: string[]; setupCommands: string[];
  envVars: Record<string, string>;
}
export interface McpServerDto {
  id: string; factoryId: string; name: string;
  transport: 'WARP' | 'STDIO' | 'HTTP'; warpId: string | null;
  command: string | null; args: string[]; env: Record<string, string>;
  url: string | null; headers: Record<string, string>; enabled: boolean;
}
export interface SecretSummaryDto {
  id: string; teamId: string; factoryId: string | null; name: string;
  description: string; createdBy: string | null; creatorName: string | null;
  createdAt: string; rotatedAt: string | null;
}
export interface IntegrationDto {
  id: string; factoryId: string; provider: Provider;
  status: 'NOT_CONNECTED' | 'SIMULATED' | 'CONNECTED' | 'ERROR';
  account: string | null; config: Record<string, unknown>;
  permissions: Record<string, unknown>; connectedAt: string | null;
}
export interface AccessMemberDto {
  userId: string; name: string; email: string; role: Role;
  explicit: boolean; teamRole: Role | null;
}
export interface ConfigCheckDto {
  id: string; factoryId: string; commitSha: string | null;
  status: 'SUCCESS' | 'FAILED'; errors: unknown[]; createdAt: string;
}
export interface WorkItemDto {
  id: string; uid: string; factoryId: string; factoryUid: string; factoryName: string;
  title: string; prompt: string; stage: WorkItemStage; status: WorkItemStatus;
  checkpoint: Checkpoint; priority: Priority; requesterUserId: string | null;
  labels: string[]; revisionCount: number;
  createdAt: string; updatedAt: string; completedAt: string | null;
}
export interface MessageDto {
  id: string; workItemId: string; runId: string | null; agentId: string | null;
  role: ConversationRole; content: string; metadata: Record<string, unknown>;
  createdAt: string;
}
export const RUN_STATUSES = [
  'QUEUED',
  'INPROGRESS',
  'SUCCEEDED',
  'BLOCKED',
  'FAILED',
  'CANCELLED',
  'INTERRUPTED',
] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];
export const RUN_STAGES = ['TRIAGE', 'SPEC', 'IMPLEMENT', 'REVIEW', 'VERIFY'] as const;
export type RunStage = (typeof RUN_STAGES)[number];
export const RUN_SOURCES = ['MANUAL', 'FOREMAN', 'FOLLOWUP', 'RETRY', 'VERIFY'] as const;
export type RunSource = (typeof RUN_SOURCES)[number];
export const ARTIFACT_KINDS = [
  'DIFF',
  'TEST_OUTPUT',
  'SCREENSHOT',
  'SPEC',
  'PR',
  'LOG',
  'REVIEW',
  'FINDINGS',
] as const;
export type ArtifactKind = (typeof ARTIFACT_KINDS)[number];
export const PULL_REQUEST_STATUSES = [
  'DRAFT',
  'OPEN',
  'CHANGES_REQUESTED',
  'APPROVED',
  'MERGED',
  'CLOSED',
] as const;
export type PullRequestStatus = (typeof PULL_REQUEST_STATUSES)[number];
export const ATTENTION_KINDS = [
  'QUESTION',
  'ANSWER',
  'SPEC_REVIEW',
  'PR_REVIEW',
  'BLOCKED',
  'FAILED',
] as const;
export type AttentionKind = (typeof ATTENTION_KINDS)[number];
export const ATTENTION_STATUSES = ['OPEN', 'RESOLVED'] as const;
export type AttentionStatus = (typeof ATTENTION_STATUSES)[number];
export const SPEC_REVIEW_STATUSES = ['PENDING', 'APPROVED', 'CHANGES_REQUESTED'] as const;
export type SpecReviewStatus = (typeof SPEC_REVIEW_STATUSES)[number];
export const QUESTION_STATUSES = ['PENDING', 'ANSWERED'] as const;
export type QuestionStatus = (typeof QUESTION_STATUSES)[number];

export interface RunDto {
  id: string;
  uid: string;
  factoryId: string;
  workItemId: string;
  parentRunId: string | null;
  agentId: string;
  title: string;
  prompt: string;
  stage: RunStage;
  status: RunStatus;
  source: RunSource;
  createdByUserId: string | null;
  harness: string;
  model: string | null;
  workerHost: string | null;
  branch: string | null;
  baseBranch: string | null;
  commitSha: string | null;
  pullRequestId: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  costCents: number | null;
  error: string | null;
  queuedAt: string;
  cancelRequested: boolean;
  timeoutAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}
export interface RunEventDto {
  id: string;
  runId: string;
  seq: number;
  type: string;
  title: string;
  detail: string;
  payload: Record<string, unknown>;
  createdAt: string;
}
export interface ArtifactDto {
  id: string;
  uid: string;
  runId: string | null;
  workItemId: string | null;
  kind: ArtifactKind;
  name: string;
  path: string | null;
  content: string | null;
  mime: string;
  sha256: string;
  createdAt: string;
}
export interface PullRequestDto {
  id: string;
  uid: string;
  factoryId: string;
  workItemId: string;
  runId: string | null;
  repositoryId: string;
  number: number;
  title: string;
  body: string;
  branch: string;
  baseBranch: string;
  status: PullRequestStatus;
  authorType: PullRequestAuthor;
  url: string | null;
  diff: string;
  additions: number;
  deletions: number;
  filesChanged: number;
  checks: unknown[];
  humanPushCount: number;
  createdAt: string;
  firstReviewAt: string | null;
  mergedAt: string | null;
  closedAt: string | null;
}

/** List shape: no `diff`, `body`, or `checks`, so a page stays small. */
export interface PullRequestListItem {
  id: string;
  uid: string;
  workItemId: string;
  repositoryId: string;
  number: number;
  title: string;
  branch: string;
  baseBranch: string;
  status: PullRequestStatus;
  authorType: PullRequestAuthor;
  url: string | null;
  additions: number;
  deletions: number;
  filesChanged: number;
  createdAt: string;
}
export interface AttentionDto {
  id: string;
  userId: string;
  workItemId: string;
  runId: string | null;
  kind: AttentionKind;
  status: AttentionStatus;
  metadata: Record<string, unknown>;
  createdAt: string;
  resolvedAt: string | null;
}
export type DomainEventType =
  | 'work_item.created'
  | 'work_item.updated'
  | 'conversation.message'
  | 'factory.updated'
  | 'config.changed'
  | 'run.created'
  | 'run.updated'
  | 'run.event'
  | 'attention.created'
  | 'attention.resolved'
  | 'pr.updated'
  | 'automation.updated'
  | 'webhook.delivery';
export interface DomainEvent {
  seq: number; type: DomainEventType; factoryId: string; factoryUid: string;
  at: string; workItemUid?: string; data?: Record<string, unknown>;
}

/** Lowercase provider tags: these are matched against §11.3 filter values. */
export const AUTOMATION_PROVIDERS = [
  'github','slack','linear','jira','gitlab','azure_devops','teams','webhook','schedule','factory',
] as const;
export type AutomationProvider = (typeof AUTOMATION_PROVIDERS)[number];
export const AUTOMATION_SOURCES = ['UI','DEFINITION','API'] as const;
export type AutomationSource = (typeof AUTOMATION_SOURCES)[number];
export const WEBHOOK_AUTH_MODES = ['token', 'url_token', 'signature'] as const;
export type WebhookAuthMode = (typeof WEBHOOK_AUTH_MODES)[number];
export const DELIVERY_OUTCOMES = [
  'ACCEPTED','UNAUTHORIZED','INVALID_JSON','NOT_FOUND','TOO_LARGE','RATE_LIMITED','DUPLICATE',
] as const;
export type DeliveryOutcome = (typeof DELIVERY_OUTCOMES)[number];
export const OUTBOX_STATUSES = ['SIMULATED','SENT','FAILED'] as const;
export type OutboxStatus = (typeof OUTBOX_STATUSES)[number];
export interface ScorerLabelDto {
  value: string;
  description: string;
  score: number;
}

export interface ScorerDto {
  id: string;
  uid: string;
  factoryId: string;
  name: string;
  description: string;
  agentNames: string[];
  labels: ScorerLabelDto[];
  passingScore: number;
  samplingRate: number;
  model: string | null;
  selfImprovement: boolean;
  instructions: string;
  enabled: boolean;
  sourcePath: string | null;
}

export interface ScorerResultDto {
  id: string;
  scorerId: string;
  runId: string;
  classification: string;
  score: number;
  passing: boolean;
  reasoning: string;
  createdAt: string;
}

export interface ScorerMetricsDto {
  scorerUid: string;
  total: number;
  passing: number;
  classifications: Record<string, number>;
  medianScore: number | null;
  latestAt: string | null;
}

export const BENCHMARK_RUN_STATUSES = [
  'QUEUED',
  'RUNNING',
  'SUCCEEDED',
  'FAILED',
  'CANCELLED',
] as const;
export type BenchmarkRunStatus = (typeof BENCHMARK_RUN_STATUSES)[number];
export const BENCHMARK_TRIAL_STATUSES = [
  'PENDING',
  'RUNNING',
  'SUCCEEDED',
  'FAILED',
  'CANCELLED',
] as const;
export type BenchmarkTrialStatus = (typeof BENCHMARK_TRIAL_STATUSES)[number];
export const PROPOSAL_STATUSES = ['OPEN', 'MERGED', 'CLOSED'] as const;
export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number];

export interface SelfImprovementProposalDto {
  id: string;
  uid: string;
  factoryId: string;
  status: ProposalStatus;
  summary: string;
  analysisModel: string | null;
  runId: string | null;
  pullRequestId: string | null;
  createdAt: string;
  groupKey: string;
  pullRequest: {
    uid: string;
    number: number;
    url: string | null;
    status: PullRequestStatus;
    branch: string;
    baseBranch: string;
  } | null;
}

/** One repeated scorer failure pattern, grouped by scorer, agent, and pattern. */
export interface FailureGroupDto {
  factoryId: string;
  groupKey: string;
  scorerId: string;
  scorerUid: string;
  scorerName: string;
  agentId: string | null;
  agentName: string | null;
  pattern: string;
  count: number;
  threshold: number;
  eligible: boolean;
  proposedUid: string | null;
  runUids: string[];
}

/** §11.2. The envelope every intake path produces before matching. */
export interface FactoryEvent {
  id: string;
  provider: AutomationProvider;
  event: string;
  payload: unknown;
  deliveryId?: string;
  receivedAt: string;
  factoryId?: string;
  headers?: Record<string, string>;
}

export interface AutomationDto {
  id: string; uid: string; factoryId: string; factoryUid: string; name: string;
  provider: AutomationProvider; event: string; filters: Record<string, unknown>;
  prompt: string; agentId: string | null; enabled: boolean; source: AutomationSource;
  createdAt: string; updatedAt: string;
}
export interface AutomationScheduleDto {
  id: string; uid: string; automationId: string; cron: string;
  nextRunAt: string; lastRunAt: string | null; paused: boolean;
  createdAt: string; updatedAt: string;
}
export interface WebhookEndpointDto {
  id: string; uid: string; factoryId: string; factoryUid: string; name: string;
  authMode: WebhookAuthMode;
  /** Present only for `signature` endpoints; tells the UI which scheme is used. */
  signatureScheme: string | null;
  enabled: boolean;
  createdAt: string; updatedAt: string;
}
export interface WebhookDeliveryDto {
  id: string; uid: string; endpointId: string; deliveryId: string;
  outcome: DeliveryOutcome; receivedAt: string;
  /** The work item this delivery started, when an automation matched it. */
  workItemUid: string | null;
}
export interface OutboxMessageDto {
  id: string; uid: string; workItemId: string; conversationId: string | null;
  provider: string; body: string; status: OutboxStatus;
  error: string | null; attemptedAt: string | null; createdAt: string;
}
