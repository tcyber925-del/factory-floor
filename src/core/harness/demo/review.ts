import { diffAgainstBase } from '../../git';
import type { Finding, HarnessContext, HarnessResult } from '../types';
import { readFactoryConfig, runCommand } from './fixtures';

const TEST_PATTERN = /(^|\/)(tests?|__tests__)\//;
const TEST_FILE_PATTERN = /\.(test|spec)\.(ts|tsx|js|jsx)$/;
const SOURCE_PATTERN = /\.(ts|tsx|js|jsx)$/;
const SECRET_PATTERN = /(api[_-]?key|secret|password|token)\s*[:=]\s*['"][^'"]{8,}['"]/i;
const UNSAFE_SHELL_PATTERN = /child_process\.(exec|execSync)\s*\(/;

function isTestFile(path: string): boolean {
  return TEST_PATTERN.test(path) || TEST_FILE_PATTERN.test(path);
}

function changedFiles(diff: string): { path: string; added: string[] }[] {
  const files: { path: string; added: string[] }[] = [];
  let current: { path: string; added: string[] } | null = null;
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) {
      const match = line.match(/ b\/(.+)$/);
      current = { path: match ? match[1]! : 'unknown', added: [] };
      files.push(current);
    } else if (current && line.startsWith('+') && !line.startsWith('+++')) {
      current.added.push(line.slice(1));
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
    file.added.forEach((line, index) => {
      if (line.includes('TODO') || line.includes('FIXME')) {
        findings.push({
          path: file.path,
          line: index + 1,
          severity: 'advisory',
          message: `Unresolved marker: ${line.trim()}`,
        });
      }
      if (SECRET_PATTERN.test(line)) {
        findings.push({
          path: file.path,
          line: index + 1,
          severity: 'blocking',
          message: 'Possible hardcoded secret.',
        });
      }
      if (UNSAFE_SHELL_PATTERN.test(line)) {
        findings.push({
          path: file.path,
          line: index + 1,
          severity: 'advisory',
          message: 'Shell execution in application code; confirm it is intended.',
        });
      }
    });
  }

  const config = readFactoryConfig(ctx.workspace);
  let testOutput = 'No test command configured.';
  if (config.testCommand && ctx.allowCommands) {
    const result = runCommand(ctx.workspace, config.testCommand);
    testOutput = `$ ${config.testCommand}\n${result.output}`;
    if (!result.ok) {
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
