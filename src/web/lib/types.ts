export type {
  AccessMemberDto as AccessMember,
  AgentDto as Agent,
  AgentType,
  ArtifactDto as Artifact,
  AttentionDto as Attention,
  AttentionKind,
  AttentionStatus,
  Checkpoint,
  ConfigCheckDto as ConfigCheck,
  ConversationRole,
  EnvironmentDto as Environment,
  IntegrationDto as Integration,
  McpServerDto as McpServer,
  MessageDto as Message,
  Priority,
  Provider,
  PullRequestDto as PullRequest,
  PullRequestStatus,
  RepositoryDto as Repository,
  Role,
  RouterDto as RouterConfig,
  RunDto as Run,
  RunEventDto as RunEvent,
  RunStage,
  RunStatus,
  RunnerDto as Runner,
  SecretSummaryDto as SecretSummary,
  SkillDto as Skill,
  WorkItemDto as WorkItem,
  WorkItemStage,
  WorkItemStatus,
} from '../../shared/types';

import type { Factory } from './api';

export interface FactoryDetail extends Factory {
  definitionRepo: string | null;
  definitionBranch: string | null;
  definitionPath: string | null;
  credentialStrategy: string;
  analysisModel: string | null;
  settings: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface SearchResult {
  type: 'factory' | 'work_item' | 'agent';
  id: string;
  uid: string;
  title: string;
  subtitle: string;
  href: string;
}

export interface DefinitionFile { path: string; content: string }
export interface ValidationIssue {
  path: string;
  line?: number;
  column?: number;
  message: string;
  keyword?: string;
}

/** Intake projections. They mirror the API DTOs in `src/shared/types.ts`. */
export type AutomationProvider =
  | 'github' | 'slack' | 'linear' | 'jira' | 'gitlab'
  | 'azure_devops' | 'teams' | 'webhook' | 'schedule' | 'factory';

export interface AutomationSummary {
  id: string;
  uid: string;
  factoryId: string;
  factoryUid: string;
  name: string;
  provider: AutomationProvider;
  event: string;
  filters: Record<string, unknown>;
  prompt: string;
  agentId: string | null;
  enabled: boolean;
  source: 'UI' | 'DEFINITION' | 'API';
  createdAt: string;
  updatedAt: string;
}

export interface AutomationScheduleSummary {
  id: string;
  uid: string;
  automationId: string;
  cron: string;
  nextRunAt: string;
  lastRunAt: string | null;
  paused: boolean;
  createdAt: string;
  updatedAt: string;
}

export type WebhookAuthMode = 'BEARER' | 'URL_TOKEN' | 'GITHUB_SIGNATURE' | 'SLACK_SIGNATURE' | 'NONE';

export interface WebhookEndpointSummary {
  id: string;
  uid: string;
  factoryId: string;
  factoryUid: string;
  name: string;
  authMode: WebhookAuthMode;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export type DeliveryOutcome =
  | 'ACCEPTED' | 'UNAUTHORIZED' | 'INVALID_JSON' | 'NOT_FOUND'
  | 'TOO_LARGE' | 'RATE_LIMITED' | 'DUPLICATE';

export interface WebhookDeliverySummary {
  id: string;
  uid: string;
  endpointId: string;
  deliveryId: string;
  outcome: DeliveryOutcome;
  receivedAt: string;
  workItemUid: string | null;
}
