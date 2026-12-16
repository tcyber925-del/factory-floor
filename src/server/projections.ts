import type {
  AgentDto, EnvironmentDto, IntegrationDto, McpServerDto, RepositoryDto,
  RouterDto, RunnerDto, SkillDto,
} from '../shared/types';
import {
  agents, environments, integrations, mcpServers, repositories, routers, runners, skills,
} from '../db/schema';
import { normalizeModelOrHarness } from '../core/defaults';
import { parseJson } from '../core/json';

export function toRepositoryDto(row: typeof repositories.$inferSelect): RepositoryDto {
  return { ...row, codeForge: row.codeForge as RepositoryDto['codeForge'] };
}
export function toRunnerDto(row: typeof runners.$inferSelect): RunnerDto {
  return {
    ...row,
    os: row.os as RunnerDto['os'],
    arch: row.arch as RunnerDto['arch'],
    setupCommands: parseJson<string[]>(row.setupCommands, []),
  };
}
export function toEnvironmentDto(row: typeof environments.$inferSelect): EnvironmentDto {
  return {
    ...row,
    repositories: parseJson<string[]>(row.repositories, []),
    setupCommands: parseJson<string[]>(row.setupCommands, []),
    envVars: parseJson<Record<string, string>>(row.envVars, {}),
  };
}
export function toAgentDto(
  row: typeof agents.$inferSelect,
  runnerName: string | null,
  environmentName: string | null,
): AgentDto {
  return {
    ...row,
    model: normalizeModelOrHarness(row.model),
    harness: normalizeModelOrHarness(row.harness),
    agentType: row.agentType as AgentDto['agentType'],
    runnerName,
    environmentName,
    settings: parseJson<Record<string, unknown>>(row.settings, {}),
    metadata: parseJson<Record<string, unknown>>(row.metadata, {}),
  };
}
export function toRouterDto(row: typeof routers.$inferSelect): RouterDto {
  return {
    ...row,
    type: row.type as RouterDto['type'],
    routing: parseJson<unknown>(row.routing, null),
  };
}
export function toSkillDto(row: typeof skills.$inferSelect): SkillDto {
  return row;
}
export function toMcpServerDto(row: typeof mcpServers.$inferSelect): McpServerDto {
  return {
    ...row,
    transport: row.transport as McpServerDto['transport'],
    args: parseJson<string[]>(row.args, []),
    env: parseJson<Record<string, string>>(row.env, {}),
    headers: parseJson<Record<string, string>>(row.headers, {}),
  };
}
export function toIntegrationDto(row: typeof integrations.$inferSelect): IntegrationDto {
  return {
    ...row,
    provider: row.provider as IntegrationDto['provider'],
    status: row.status as IntegrationDto['status'],
    config: parseJson<Record<string, unknown>>(row.config, {}),
    permissions: parseJson<Record<string, unknown>>(row.permissions, {}),
  };
}
