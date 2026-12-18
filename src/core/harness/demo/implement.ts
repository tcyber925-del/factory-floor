import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { commitAll } from '../../git';
import { branchNameFor } from '../../workspaces';
import { readFactoryConfig } from '../factory-config';
import type { HarnessContext, HarnessResult } from '../types';
import { listFiles, runCommand, selectRelevantFiles } from './fixtures';

const DOCS_KEYWORDS = ['readme', 'docs', 'documentation', 'changelog', 'typo'];
const BUG_KEYWORDS = ['bug', 'fix', 'broken', 'error', 'crash', 'fail', 'regression'];
const FEATURE_KEYWORDS = ['add', 'feature', 'implement', 'support', 'endpoint', 'module'];
const CODE_PATTERN = /\.(ts|tsx|js|jsx|mjs|cjs)$/;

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
 * Picks the code file a bug prompt should touch. Triage may rank a doc or a
 * config file first; appending a code comment there would corrupt it, so the
 * target is restricted to real code (.ts/.tsx/.js/.jsx/.mjs/.cjs) outside tests.
 */
function bugTarget(ctx: HarnessContext): string {
  const hits = selectRelevantFiles(ctx.workspace, ctx.workItem.prompt, listFiles(ctx.workspace));
  const ranked = hits.find((hit) => CODE_PATTERN.test(hit.path) && !hit.path.startsWith('tests/'));
  if (ranked) return ranked.path;
  const fallback = listFiles(ctx.workspace)
    .filter((path) => CODE_PATTERN.test(path) && !path.startsWith('tests/'))
    .sort()[0];
  return fallback ?? `src/${ctx.workItem.uid.slice(0, 8)}-regression.ts`;
}

/** A vitest import specifier from `tests/` to `target`, e.g. `../src/x.ts`. */
function importSpecifierFromTests(target: string): string {
  const spec = relative('tests', target).split('\\').join('/');
  return spec.startsWith('.') ? spec : `./${spec}`;
}

/**
 * The generated regression test has to match the repository's own test runner:
 * a `node --test` repo cannot resolve `vitest`, and a vitest repo cannot run
 * `node:test` through its own config. The configured test command decides.
 */
type TestFlavor = 'node' | 'vitest';

function testFlavor(testCommand: string | null | undefined): TestFlavor {
  return /\bnode\s+--test\b/.test(testCommand ?? '') ? 'node' : 'vitest';
}

/** A regression test that asserts real behavior: the guard is on disk. */
function regressionTest(shortId: string, target: string, flavor: TestFlavor): string {
  const specifier = importSpecifierFromTests(target);
  const guard = `Regression guard for ${shortId}`;
  if (flavor === 'node') {
    return [
      "import { readFileSync } from 'node:fs';",
      "import assert from 'node:assert/strict';",
      "import { test } from 'node:test';",
      '',
      `test('${shortId} keeps the regression guard on the touched source file', () => {`,
      `  const source = readFileSync(new URL('${specifier}', import.meta.url), 'utf8');`,
      `  assert.ok(source.includes(${JSON.stringify(guard)}), ${JSON.stringify(`missing ${guard}`)});`,
      '});',
      '',
    ].join('\n');
  }
  return [
    "import { readFileSync } from 'node:fs';",
    "import { describe, expect, it } from 'vitest';",
    '',
    `describe('${shortId} regression', () => {`,
    "  it('keeps the regression guard on the touched source file', () => {",
    `    const source = readFileSync(new URL('${specifier}', import.meta.url), 'utf8');`,
    `    expect(source).toContain(${JSON.stringify(guard)});`,
    '  });',
    '});',
    '',
  ].join('\n');
}

/** Feature-plan test, in the repository's own runner flavor. */
function featureTest(shortId: string, title: string, flavor: TestFlavor): string {
  const fn = `feature${shortId.replace(/[^a-z0-9]/gi, '')}`;
  if (flavor === 'node') {
    return [
      "import assert from 'node:assert/strict';",
      "import { test } from 'node:test';",
      `import { ${fn} } from '../src/demo/${shortId}.ts';`,
      '',
      `test('${shortId} feature returns the work item title', () => {`,
      `  assert.equal(${fn}(), ${JSON.stringify(title)});`,
      '});',
      '',
    ].join('\n');
  }
  return [
    "import { describe, expect, it } from 'vitest';",
    `import { ${fn} } from '../src/demo/${shortId}';`,
    '',
    `describe('${shortId} feature', () => {`,
    "  it('returns the work item title', () => {",
    `    expect(${fn}()).toBe(${JSON.stringify(title)});`,
    '  });',
    '});',
    '',
  ].join('\n');
}

/** Note-plan test, in the repository's own runner flavor. */
function noteTest(
  shortId: string,
  relPath: string,
  prompt: string,
  flavor: TestFlavor,
): string {
  const specifier = importSpecifierFromTests(relPath);
  if (flavor === 'node') {
    return [
      "import { readFileSync } from 'node:fs';",
      "import assert from 'node:assert/strict';",
      "import { test } from 'node:test';",
      '',
      `test('${shortId} documents the requested behavior', () => {`,
      `  const doc = readFileSync(new URL('${specifier}', import.meta.url), 'utf8');`,
      `  assert.ok(doc.includes(${JSON.stringify(prompt)}));`,
      '});',
      '',
    ].join('\n');
  }
  return [
    "import { readFileSync } from 'node:fs';",
    "import { describe, expect, it } from 'vitest';",
    '',
    `describe('${shortId} note', () => {`,
    "  it('documents the requested behavior', () => {",
    `    const doc = readFileSync(new URL('${specifier}', import.meta.url), 'utf8');`,
    `    expect(doc).toContain(${JSON.stringify(prompt)});`,
    '  });',
    '});',
    '',
  ].join('\n');
}

/**
 * §10.2 Implement: a deterministic change plan, a real test run, and a commit.
 * The change is a demonstration, not a general-purpose coding agent. When
 * commands are disabled the harness is read-only: it writes nothing, commits
 * nothing, and reports the limitation.
 */
export async function implement(ctx: HarnessContext): Promise<HarnessResult> {
  const plan = choosePlan(ctx.workItem.prompt);
  const slug = ctx.workItem.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40);
  const branch = branchNameFor(ctx.workItem.uid, slug || 'implement');
  const baseBranch = ctx.repositories[0]?.defaultBranch ?? 'main';
  const shortId = ctx.workItem.uid.slice(0, 8);
  const artifacts: HarnessResult['artifacts'] = [];
  const config = readFactoryConfig(ctx.workspace);
  const testCommand = config.testCommand;
  const flavor = testFlavor(testCommand);

  await ctx.emit({ type: 'step', title: `Implementing (${plan} plan)` });

  if (!ctx.allowCommands) {
    const limitation =
      'Read-only run: ALLOW_AGENT_COMMANDS is disabled, so the demo harness will not write files or commit.';
    await ctx.emit({ type: 'step', title: 'Implement skipped (read-only)', detail: limitation });
    artifacts.push({
      kind: 'LOG',
      name: 'implement.log',
      content: `${limitation}\nPlan that would run: ${plan}.\n`,
      mime: 'text/plain',
    });
    return {
      summary: limitation,
      artifacts,
      branch,
      baseBranch,
      status: 'BLOCKED',
      error: 'commands disabled; implement is read-only',
    };
  }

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
    const target = bugTarget(ctx);
    const abs = join(ctx.workspace, target);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, `\n// Regression guard for ${shortId}\n`, { flag: 'a' });
    mkdirSync(join(ctx.workspace, 'tests'), { recursive: true });
    writeFileSync(
      join(ctx.workspace, `tests/demo-${shortId}.test.ts`),
      regressionTest(shortId, target, flavor),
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
      featureTest(shortId, ctx.workItem.title, flavor),
      { flag: 'w' },
    );
  } else {
    const relPath = `docs/factory/${shortId}.md`;
    const abs = join(ctx.workspace, relPath);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, `# ${ctx.workItem.title}\n\n${ctx.workItem.prompt}\n`);
    mkdirSync(join(ctx.workspace, 'tests'), { recursive: true });
    writeFileSync(
      join(ctx.workspace, `tests/demo-${shortId}.test.ts`),
      noteTest(shortId, relPath, ctx.workItem.prompt, flavor),
      { flag: 'w' },
    );
  }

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
      draft: false,
    },
    status: 'SUCCEEDED',
  };
}
