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
