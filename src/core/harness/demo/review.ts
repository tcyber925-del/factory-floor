import { execFileSync } from 'node:child_process';
import { diffAgainstBase } from '../../git';
import { parseFactoryConfig, type FactoryConfig } from '../factory-config';
import type { Finding, HarnessContext, HarnessResult } from '../types';
import { runCommand } from './fixtures';

const TEST_PATTERN = /(^|\/)(tests?|__tests__)\//;
const TEST_FILE_PATTERN = /\.(test|spec)\.(ts|tsx|js|jsx)$/;
const PYTHON_TEST_FILE_PATTERN = /(^|\/)(test_[^/]*|[^/]*_test)\.py$/;
const SOURCE_PATTERN = /\.(ts|tsx|js|jsx|py)$/;
const SECRET_PATTERN = /(api[_-]?key|secret|password|token)\s*[:=]\s*['"][^'"]{8,}['"]/i;
const UNSAFE_SHELL_PATTERN = /child_process\.(exec|execSync)\s*\(/;

const JS_RUNNER_CONFIGS = [
  'vitest.config.ts',
  'vitest.config.js',
  'vitest.config.mts',
  'vitest.config.mjs',
  'jest.config.ts',
  'jest.config.js',
  'jest.config.mjs',
  'jest.config.cjs',
  'jest.config.json',
  'playwright.config.ts',
];
const PYTHON_TEST_CONFIGS = ['pytest.ini', 'pyproject.toml', 'tox.ini', 'setup.cfg', 'conftest.py'];
const MAKE_CONFIGS = ['Makefile', 'makefile', 'GNUmakefile'];

function isTestFile(path: string): boolean {
  return (
    TEST_PATTERN.test(path) || TEST_FILE_PATTERN.test(path) || PYTHON_TEST_FILE_PATTERN.test(path)
  );
}

/**
 * Files that define how the configured test command runs. Changes to these on
 * the branch can weaken verification even when `factory.config.json` is
 * untouched, so they are blocking. Test files themselves are intentionally not
 * listed: a change is expected to touch them.
 */
function testEntrypointFiles(command: string): string[] {
  const lower = command.toLowerCase();
  const paths = new Set<string>();
  if (/\b(?:npm|pnpm|yarn|bun)\b/.test(lower)) {
    paths.add('package.json');
    for (const path of JS_RUNNER_CONFIGS) paths.add(path);
  }
  if (/\b(?:vitest|jest)\b/.test(lower)) {
    for (const path of JS_RUNNER_CONFIGS) paths.add(path);
  }
  if (/\b(?:make|gmake)\b/.test(lower)) {
    for (const path of MAKE_CONFIGS) paths.add(path);
  }
  if (/\b(?:pytest|tox)\b/.test(lower) || /\bpython3?\s+-m\s+pytest\b/.test(lower)) {
    for (const path of PYTHON_TEST_CONFIGS) paths.add(path);
  }
  if (/\bcargo\b/.test(lower)) paths.add('Cargo.toml');
  if (/\b(?:mvn|mvnw)\b/.test(lower)) paths.add('pom.xml');
  if (/\b(?:gradle|gradlew)\b/.test(lower)) {
    paths.add('build.gradle');
    paths.add('build.gradle.kts');
  }
  return [...paths];
}

/**
 * The review config comes from the base ref, never the branch under review:
 * otherwise the change could add or edit `testCommand` to weaken verification.
 */
function readBaseFactoryConfig(root: string, base: string): FactoryConfig {
  try {
    const raw = execFileSync('git', ['show', `${base}:factory.config.json`], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return parseFactoryConfig(raw);
  } catch {
    return {};
  }
}

interface AddedLine {
  text: string;
  /** 1-based line number in the new file (from the `@@ ... +c,d @@` header). */
  line: number;
}

function changedFiles(diff: string): { path: string; added: AddedLine[] }[] {
  const files: { path: string; added: AddedLine[] }[] = [];
  let current: { path: string; added: AddedLine[] } | null = null;
  // New-file line cursor, advanced by hunk headers and by context/added lines.
  let newLine = 0;
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) {
      const match = line.match(/ b\/(.+)$/);
      current = { path: match ? match[1]! : 'unknown', added: [] };
      files.push(current);
    } else if (line.startsWith('@@')) {
      const match = line.match(/\+(\d+)/);
      newLine = match ? Number(match[1]) : 0;
    } else if (current && line.startsWith('+') && !line.startsWith('+++')) {
      current.added.push({ text: line.slice(1), line: newLine });
      newLine += 1;
    } else if (current && line.startsWith(' ')) {
      // A context line advances the new-file cursor too.
      newLine += 1;
    }
  }
  return files;
}

/**
 * §10.2 Review: compute the diff, check for tests, run tests, and scan for
 * TODOs, secrets, and unsafe shell. A source-file change with no test change is
 * blocking; everything else is advisory.
 */
export async function review(ctx: HarnessContext): Promise<HarnessResult> {
  const base = ctx.run.baseBranch ?? ctx.repositories[0]?.defaultBranch ?? 'main';
  const { diff, filesChanged } = diffAgainstBase(ctx.workspace, base);
  const files = changedFiles(diff);
  const findings: Finding[] = [];

  const sourceChanges = files.filter((file) => SOURCE_PATTERN.test(file.path) && !isTestFile(file.path));
  const testChanges = files.filter((file) => isTestFile(file.path));
  if (sourceChanges.length > 0 && testChanges.length === 0) {
    for (const file of sourceChanges) {
      findings.push({
        path: file.path,
        line: null,
        severity: 'blocking',
        message: 'Source file changed without a corresponding test change.',
      });
    }
  }

  for (const file of files) {
    for (const added of file.added) {
      const line = added.text;
      if (line.includes('TODO') || line.includes('FIXME')) {
        findings.push({
          path: file.path,
          line: added.line,
          severity: 'advisory',
          message: `Unresolved marker: ${line.trim()}`,
        });
      }
      if (SECRET_PATTERN.test(line)) {
        findings.push({
          path: file.path,
          line: added.line,
          severity: 'blocking',
          message: 'Possible hardcoded secret.',
        });
      }
      if (UNSAFE_SHELL_PATTERN.test(line)) {
        findings.push({
          path: file.path,
          line: added.line,
          severity: 'advisory',
          message: 'Shell execution in application code; confirm it is intended.',
        });
      }
    }
  }

  const config = readBaseFactoryConfig(ctx.workspace, base);
  const testCommand = config.testCommand?.trim() ?? '';
  const changedPaths = new Set(files.map((file) => file.path));
  for (const path of testEntrypointFiles(testCommand)) {
    if (!changedPaths.has(path)) continue;
    findings.push({
      path,
      line: null,
      severity: 'blocking',
      message: 'The configured test entrypoint configuration changed; verification cannot be trusted.',
    });
  }
  let testOutput: string;
  let verification: string;
  if (!testCommand) {
    testOutput = 'No test command configured.';
    verification = 'Not run — no test command is configured, so verification was not possible.';
    findings.push({
      path: '(tests)',
      line: null,
      severity: 'blocking',
      message: 'Verification was not possible: no test command is configured.',
    });
  } else if (!ctx.allowCommands) {
    testOutput = `$ ${testCommand}\nVerification not run: command execution is disabled.`;
    verification = `Not run — command execution is disabled (\`${testCommand}\`).`;
    findings.push({
      path: '(tests)',
      line: null,
      severity: 'blocking',
      message: 'Verification was not run: command execution is disabled.',
    });
  } else {
    const result = runCommand(ctx.workspace, testCommand);
    testOutput = `$ ${testCommand}\n${result.output}`;
    if (result.ok) {
      verification = `Passed \`${testCommand}\`.`;
    } else {
      verification = `Failed \`${testCommand}\`.`;
      findings.push({
        path: '(tests)',
        line: null,
        severity: 'blocking',
        message: 'The configured test command failed.',
      });
    }
  }

  const blocking = findings.filter((finding) => finding.severity === 'blocking');
  const report = [
    `# Review for ${ctx.workItem.title}`,
    '',
    `Changed files: ${filesChanged}`,
    '',
    '## Verification',
    verification,
    '',
    '## Findings',
    ...(findings.length
      ? findings.map(
          (finding) =>
            `- [${finding.severity}] \`${finding.path}\`${finding.line ? `:${finding.line}` : ''} — ${finding.message}`,
        )
      : ['- None.']),
  ].join('\n');

  await ctx.emit({
    type: 'review',
    title: blocking.length ? `${blocking.length} blocking findings` : 'Review clean',
    payload: { findings },
  });

  return {
    summary: blocking.length
      ? `Review found ${blocking.length} blocking issue(s); sending back to implement.`
      : `Review passed with ${findings.length} advisory finding(s).`,
    artifacts: [
      { kind: 'REVIEW', name: 'review.md', content: report, mime: 'text/markdown' },
      { kind: 'TEST_OUTPUT', name: 'review-tests.txt', content: testOutput, mime: 'text/plain' },
    ],
    status: blocking.length ? 'BLOCKED' : 'SUCCEEDED',
    error: blocking.length ? 'blocking review findings' : undefined,
  };
}
