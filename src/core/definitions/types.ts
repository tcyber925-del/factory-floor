import type { AgentType } from '../../shared/types';
import type { SchemaDocument } from './schema';

export interface DefinitionFile { path: string; content: string }
export interface ValidationIssue {
  path: string;
  line?: number;
  column?: number;
  message: string;
  keyword?: string;
}

export interface ParsedRepository {
  owner: string;
  name: string;
  codeForge: 'GITHUB' | 'GITLAB' | 'AZURE_DEVOPS';
  defaultBranch?: string;
}
export interface ParsedAgent {
  name: string;
  displayName: string;
  agentType: AgentType;
  description: string;
  instructions: string;
  model?: string;
  harness?: { type: string; model?: string; [key: string]: unknown };
  runner?: string;
  environmentId?: string;
  secrets?: string[];
  mcpServers?: Record<string, Record<string, unknown>>;
  spawnableBy?: string[];
  settings: Record<string, unknown>;
}
export interface ParsedSkill {
  name: string;
  description: string;
  content: string;
  agentName: string | null;
  sourcePath: string;
}
export interface ParsedRunner {
  name: string;
  description: string;
  os: 'linux' | 'macos' | 'windows';
  arch: string;
  vcpus: number;
  memoryGb: number;
  dockerImage?: string;
  macosVersion?: string;
  setupCommands: string[];
}
export interface ParsedRouter {
  name: string;
  description: string;
  type: 'COMPLEXITY' | 'PROMPT';
  defaultModel: string;
  routing: unknown;
  sourcePath: string;
}
export interface ParsedPreserved {
  path: string;
  document: SchemaDocument | null;
  data: unknown;
  /** Markdown body after the frontmatter fence; the prompt for an automation. */
  body?: string;
}

export interface ParsedDefinition {
  factory: Record<string, unknown> & {
    schemaVersion: 'v1alpha1';
    name: string;
    description?: string;
    alias?: string;
    credentialStrategy?: 'CREATOR' | 'EXECUTOR';
    repositories: Array<{ owner: string; name: string; codeForge?: string }>;
    agentDefaults: Record<string, unknown>;
    secrets?: string[];
    mcpServers?: Record<string, Record<string, unknown>>;
    integrations?: Array<{ type: string }>;
  };
  repositories: ParsedRepository[];
  agents: ParsedAgent[];
  skills: ParsedSkill[];
  runners: ParsedRunner[];
  routers: ParsedRouter[];
  preserved: ParsedPreserved[];
  files: DefinitionFile[];
}
