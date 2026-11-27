import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseDefinitionTree, type DefinitionFile } from '../../src/core/definitions';
import { validateDocument } from '../../src/core/definitions/schema';

const factoryYaml = `schemaVersion: v1alpha1
name: payments
description: Payments factory
alias: Acme
credentialStrategy: EXECUTOR
repositories:
  - owner: acme
    name: payments-api
agentDefaults:
  model: auto
`;

const agent = (type: string, extra = '') => `---
description: ${type} agent
agentType: ${type}
model: auto
${extra}---
# Prompt

Do the ${type} work.
`;

function tree(overrides: Record<string, string> = {}, omit: string[] = []): DefinitionFile[] {
  const files: DefinitionFile[] = [
    { path: 'factory.yaml', content: factoryYaml },
    { path: 'agents/foreman/agent.md', content: agent('FOREMAN') },
    { path: 'agents/implementer/agent.md', content: agent('IMPLEMENT') },
    { path: 'agents/implementer/skills/test-first/SKILL.md', content: '---\nname: test-first\ndescription: Write tests first.\n---\n\n# Test first\n' },
    { path: 'skills/conventions/SKILL.md', content: '---\nname: conventions\ndescription: Shared conventions.\n---\n\n# Conventions\n' },
    { path: 'skills/style/SKILL.md', content: '---\nname: style\ndescription: Shared style.\n---\n\n# Style\n' },
    { path: 'runners/linux-standard.yaml', content: 'description: Linux\nsetupCommands:\n  - npm ci\ninstanceShape:\n  vcpus: 4\n  memoryGb: 8\nplatform:\n  os: linux\n  arch: x86_64\n  linux:\n    dockerImage: ubuntu:24.04\n' },
    { path: 'routers/by-task.yaml', content: 'type: complexity\ndefault: gpt-5\nrouting:\n  easy: gpt-5-mini\n  medium: gpt-5\n  hard: claude-4.5-sonnet\n' },
    { path: 'automations/labeled-issue/automation.md', content: '---\ntriggers:\n  - provider: github\n    event: issue_labeled\n---\n\nHandle it.\n' },
  ];
  for (const path of omit) {
    const index = files.findIndex((file) => file.path === path);
    if (index >= 0) files.splice(index, 1);
  }
  return files.map((file) => (overrides[file.path] ? { ...file, content: overrides[file.path]! } : file));
}

describe('parseDefinitionTree', () => {
  it('parses a valid tree and preserves later-phase documents', () => {
    const result = parseDefinitionTree(tree());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.definition.factory.name).toBe('payments');
    expect(result.definition.repositories).toEqual([
      { owner: 'acme', name: 'payments-api', codeForge: 'GITHUB' },
    ]);
    expect(result.definition.agents.map((entry) => entry.agentType).sort()).toEqual([
      'FOREMAN',
      'IMPLEMENT',
    ]);
    expect(
      result.definition.agents.map((entry) => `${entry.name}:${entry.displayName}`).sort(),
    ).toEqual(['foreman:foreman', 'implementer:implementer']);
    expect(result.definition.skills).toHaveLength(3);
    expect(result.definition.routers[0]?.name).toBe('by-task');
    expect(result.definition.preserved.map((entry) => entry.path)).toContain(
      'automations/labeled-issue/automation.md',
    );
  });

  it('normalizes the MAIN alias to FOREMAN', () => {
    const result = parseDefinitionTree(
      tree({ 'agents/foreman/agent.md': agent('MAIN') }),
    );
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.definition.agents[0]?.agentType).toBe('FOREMAN');
  });

  it('rejects a missing foreman', () => {
    const result = parseDefinitionTree(tree({}, ['agents/foreman/agent.md']));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues[0]?.message).toMatch(/exactly one FOREMAN/i);
  });

  it('rejects two foremen', () => {
    const result = parseDefinitionTree(
      tree({ 'agents/implementer/agent.md': agent('FOREMAN') }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues.some((issue) => /exactly one FOREMAN/i.test(issue.message))).toBe(true);
  });

  it('rejects model and harness together', () => {
    const result = parseDefinitionTree(
      tree({
        'agents/implementer/agent.md': `---\ndescription: bad\nagentType: IMPLEMENT\nmodel: auto\nharness:\n  type: oz\n---\n\nPrompt\n`,
      }),
    );
    expect(result.ok).toBe(false);
  });

  it('rejects a router target that names auto or another router', () => {
    const auto = parseDefinitionTree(
      tree({ 'routers/by-task.yaml': 'type: complexity\ndefault: auto\nrouting:\n  easy: gpt-5-mini\n' }),
    );
    expect(auto.ok).toBe(false);
    expect(auto.ok ? [] : auto.issues.map((issue) => issue.message).join(' ')).toMatch(/concrete model|auto/);

    const nested = parseDefinitionTree(
      tree({ 'routers/by-task.yaml': 'type: complexity\ndefault: gpt-5\nrouting:\n  easy: by-task\n' }),
    );
    expect(nested.ok).toBe(false);
  });

  it('accepts null router targets and a null routing block', () => {
    const nullTargets = parseDefinitionTree(
      tree({
        'routers/by-task.yaml':
          'type: complexity\ndefault: gpt-5\nrouting:\n  easy: null\n  medium: gpt-5\n  hard: null\n',
      }),
    );
    expect(nullTargets.ok).toBe(true);

    const nullRouting = parseDefinitionTree(
      tree({ 'routers/by-task.yaml': 'type: complexity\ndefault: gpt-5\nrouting: null\n' }),
    );
    expect(nullRouting.ok).toBe(true);
  });

  it('still rejects an auto or router-name target and an empty target', () => {
    const autoTarget = parseDefinitionTree(
      tree({ 'routers/by-task.yaml': 'type: complexity\ndefault: gpt-5\nrouting:\n  easy: auto\n' }),
    );
    expect(autoTarget.ok).toBe(false);

    const routerTarget = parseDefinitionTree(
      tree({ 'routers/by-task.yaml': 'type: complexity\ndefault: gpt-5\nrouting:\n  easy: by-task\n' }),
    );
    expect(routerTarget.ok).toBe(false);

    const emptyTarget = parseDefinitionTree(
      tree({ 'routers/by-task.yaml': 'type: complexity\ndefault: gpt-5\nrouting:\n  easy: "  "\n' }),
    );
    expect(emptyTarget.ok).toBe(false);
  });

  it('rejects an unsupported harness in agentDefaults and accepts a supported one', () => {
    const withDefaults = (block: string) =>
      factoryYaml.replace('agentDefaults:\n  model: auto\n', `agentDefaults:\n${block}`);

    const gemini = parseDefinitionTree(
      tree({
        'factory.yaml': withDefaults('  harness:\n    type: gemini\n    model: gemini-2.5-pro\n'),
      }),
    );
    expect(gemini.ok).toBe(false);
    expect(gemini.ok ? [] : gemini.issues.map((issue) => issue.message).join(' ')).toMatch(/gemini/);

    const oz = parseDefinitionTree(
      tree({ 'factory.yaml': withDefaults('  harness:\n    type: oz\n    model: gpt-5\n') }),
    );
    expect(oz.ok).toBe(true);
  });

  it('preserves a benchmark suite task file', () => {
    const result = parseDefinitionTree([
      ...tree(),
      {
        path: 'benchmarks/perf/tasks/fix-bug.yaml',
        content: 'title: Fix bug\nprompt: Do it\nsuccessCriteria: It passes\n',
      },
    ]);
    expect(result.ok).toBe(true);
    expect(result.ok ? result.definition.preserved.map((entry) => entry.path) : []).toContain(
      'benchmarks/perf/tasks/fix-bug.yaml',
    );
  });

  it('rejects an unknown runner reference', () => {
    const result = parseDefinitionTree(
      tree({
        'agents/implementer/agent.md': `---\ndescription: agent\nagentType: IMPLEMENT\nmodel: auto\nrunner: missing-runner\n---\n\nPrompt\n`,
      }),
    );
    expect(result.ok).toBe(false);
    expect(result.ok ? [] : result.issues.map((issue) => issue.message).join(' ')).toMatch(/missing-runner/);
  });

  it('reports YAML line numbers', () => {
    const result = parseDefinitionTree(
      tree({ 'runners/linux-standard.yaml': 'description: [unclosed\n' }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues[0]?.path).toBe('runners/linux-standard.yaml');
      expect(result.issues[0]?.line).toBeGreaterThan(0);
    }
  });

  it('rejects path traversal and unknown definition files', () => {
    const traversal = parseDefinitionTree([
      { path: '../factory.yaml', content: factoryYaml },
    ]);
    expect(traversal.ok).toBe(false);

    const unknown = parseDefinitionTree([
      ...tree(),
      { path: 'agents/foreman/unknown.yaml', content: 'x: 1\n' },
    ]);
    expect(unknown.ok).toBe(false);
  });

  it('rejects a duplicate skill name in the same scope', () => {
    const result = parseDefinitionTree(
      tree({
        'skills/style/SKILL.md': '---\nname: conventions\ndescription: Duplicate.\n---\n\n# Duplicate\n',
      }),
    );
    expect(result.ok).toBe(false);
  });

  it('rejects an empty factories tree', () => {
    const result = parseDefinitionTree([]);
    expect(result.ok).toBe(false);
    expect(result.ok ? [] : result.issues[0]?.message).toMatch(/factory\.yaml/);
  });
});

describe('the vendored webhook schema stays generated', () => {
  // `npm run schemas:fetch` overwrites this file, so an addition made here would
  // vanish and definitions using it would stop validating.
  it('does not carry our provider signature schemes', () => {
    const document = JSON.parse(
      readFileSync(join(process.cwd(), 'schemas/warp/v1alpha1/webhook.schema.json'), 'utf8'),
    ) as { properties: { signatureScheme: { enum: string[] } } };
    expect(document.properties.signatureScheme.enum).toEqual([
      'github',
      'pagerduty',
      'sentry',
      'standard_webhooks',
      'stripe',
      'vercel',
    ]);
  });

  it('accepts the schemes this clone adds, as an overlay at load time', () => {
    for (const scheme of ['slack', 'linear', 'gitlab', 'teams', 'jira', 'azure_devops']) {
      // The document carries no name or version: the file path supplies both.
      const issues = validateDocument('webhook.schema.json', {
        authMode: 'signature',
        signatureScheme: scheme,
        secretName: 'shared-secret',
      });
      expect(issues, scheme).toEqual([]);
    }
  });
});
