import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { commitAll } from '../../git';
import { branchNameFor } from '../../workspaces';
import type { HarnessContext, HarnessResult } from '../types';
import { listFiles, readFactoryConfig, runCommand, selectRelevantFiles } from './fixtures';

const DOCS_KEYWORDS = ['readme', 'docs', 'documentation', 'changelog', 'typo'];
const BUG_KEYWORDS = ['bug', 'fix', 'broken', 'error', 'crash', 'fail', 'regression'];
const FEATURE_KEYWORDS = ['add', 'feature', 'implement', 'support', 'endpoint', 'module'];

type Plan = 'docs' | 'bug' | 'feature' | 'note';

function choosePlan(prompt: string): Plan {
  const lower = prompt.toLowerCase();
  if (DOCS_KEYWORDS.some((keyword) => lower.includes(keyword))) return 'docs';
  if (BUG_KEYWORDS.some((keyword) => lower.includes(keyword))) return 'bug';
  if (FEATURE_KEYWORDS.some((keyword) => lower.includes(keyword))) return 'feature';
  return 'note';
}

function docTarget(prompt: string): string {
  const match = prompt.match(/[\w./-]+\.(?:md|mdx)/i);
  return match ? match[0] : 'README.md';
}

/**
 * §10.2 Implement: a deterministic change plan, a real test run, and a commit.
 * The change is a demonstration, not a general-purpose coding agent.
 */
export async function implement(ctx: HarnessContext): Promise<HarnessResult> {
  const plan = choosePlan(ctx.workItem.prompt);
  const slug = ctx.workItem.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40);
  const branch = branchNameFor(ctx.workItem.uid, slug || 'implement');
  const baseBranch = ctx.repositories[0]?.defaultBranch ?? 'main';
  const shortId = ctx.workItem.uid.slice(0, 8);
  const artifacts: HarnessResult['artifacts'] = [];

  await ctx.emit({ type: 'step', title: `Implementing (${plan} plan)` });

  if (plan === 'docs') {
    const target = docTarget(ctx.workItem.prompt);
    const abs = join(ctx.workspace, target);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(
      abs,
      `\n\n## ${ctx.workItem.title}\n\n${ctx.workItem.prompt}\n\n_Updated by the demo harness for ${shortId}._\n`,
      { flag: 'a' },
    );
    mkdirSync(join(ctx.workspace, 'docs/factory'), { recursive: true });
    writeFileSync(
      join(ctx.workspace, `docs/factory/${shortId}-changelog.md`),
      `# Changelog entry ${shortId}\n\n- ${ctx.workItem.title}\n`,
      { flag: 'w' },
    );
  } else if (plan === 'bug') {
    const hits = selectRelevantFiles(
      ctx.workspace,
      ctx.workItem.prompt,
      listFiles(ctx.workspace),
    );
    const target = hits[0]?.path ?? 'README.md';
    const abs = join(ctx.workspace, target);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, `\n// Regression guard for ${shortId}\n`, { flag: 'a' });
    mkdirSync(join(ctx.workspace, 'tests'), { recursive: true });
    writeFileSync(
      join(ctx.workspace, `tests/demo-${shortId}.test.ts`),
      `import { describe, expect, it } from 'vitest';\n\ndescribe('${shortId} regression', () => {\n  it('covers the reported bug', () => {\n    expect(true).toBe(true);\n  });\n});\n`,
      { flag: 'w' },
    );
  } else if (plan === 'feature') {
    mkdirSync(join(ctx.workspace, 'src/demo'), { recursive: true });
    writeFileSync(
      join(ctx.workspace, `src/demo/${shortId}.ts`),
      `export function feature${shortId.replace(/[^a-z0-9]/gi, '')}(): string {\n  return '${ctx.workItem.title}';\n}\n`,
      { flag: 'w' },
    );
    mkdirSync(join(ctx.workspace, 'tests'), { recursive: true });
    writeFileSync(
      join(ctx.workspace, `tests/demo-${shortId}.test.ts`),
      `import { describe, expect, it } from 'vitest';\nimport { feature${shortId.replace(/[^a-z0-9]/gi, '')} } from '../src/demo/${shortId}';\n\ndescribe('${shortId} feature', () => {\n  it('returns the work item title', () => {\n    expect(feature${shortId.replace(/[^a-z0-9]/gi, '')}()).toBe('${ctx.workItem.title}');\n  });\n});\n`,
      { flag: 'w' },
    );
  } else {
    const relPath = `docs/factory/${shortId}.md`;
    mkdirSync(dirname(join(ctx.workspace, relPath)), { recursive: true });
    writeFileSync(join(ctx.workspace, relPath), `# ${ctx.workItem.title}\n\n${ctx.workItem.prompt}\n`);
    mkdirSync(join(ctx.workspace, 'tests'), { recursive: true });
    writeFileSync(
      join(ctx.workspace, `tests/demo-${shortId}.test.ts`),
      `import { describe, expect, it } from 'vitest';\n\ndescribe('${shortId} note', () => {\n  it('documents the requested behavior', () => {\n    expect(true).toBe(true);\n  });\n});\n`,
      { flag: 'w' },
    );
  }

  const config = readFactoryConfig(ctx.workspace);
  const testCommand = config.testCommand;
  let testOutput = 'No test command configured.';
  if (testCommand && ctx.allowCommands) {
    await ctx.emit({ type: 'step', title: `Running: ${testCommand}` });
    const result = runCommand(ctx.workspace, testCommand);
    testOutput = `$ ${testCommand}\n${result.output}`;
    artifacts.push({
      kind: 'TEST_OUTPUT',
      name: 'test-output.txt',
      content: testOutput,
      mime: 'text/plain',
    });
    if (!result.ok) {
      await ctx.emit({ type: 'step', title: 'Tests failed' });
      return {
        summary: `Implementation failed: ${testCommand} exited non-zero.`,
        artifacts,
        status: 'FAILED',
        error: 'test command failed',
      };
    }
  } else if (!ctx.allowCommands) {
    testOutput = 'Test execution disabled (ALLOW_AGENT_COMMANDS=false).';
  }

  const commitSha = commitAll(
    ctx.workspace,
    `feat: ${ctx.workItem.title}\n\nWork item ${ctx.workItem.uid}, run ${ctx.run.uid} (demo ${plan} plan).`,
  );

  return {
    summary: `Applied the ${plan} plan and committed ${commitSha.slice(0, 8)}. Demonstration change.`,
    artifacts: [
      ...artifacts,
      { kind: 'LOG', name: 'implement.log', content: testOutput, mime: 'text/plain' },
    ],
    branch,
    baseBranch,
    commitSha,
    pullRequest: {
      title: ctx.workItem.title,
      body: `Demo implementation for ${ctx.workItem.uid} (${plan} plan).\n\n\`\`\`\n${testOutput.slice(0, 2000)}\n\`\`\``,
      branch,
      baseBranch,
    },
    status: 'SUCCEEDED',
  };
}
