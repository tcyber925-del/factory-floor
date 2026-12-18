import { readFileSync, writeFileSync } from 'node:fs';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { commitAll } from '../../git';
import { branchNameFor } from '../../workspaces';
import { readFactoryConfig } from '../factory-config';
import type { HarnessContext, HarnessResult } from '../types';
import { listFiles } from './fixtures';

const SPEC_CODE_EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py'];
const CLI_PROMPT_PATTERN =
  /\b(?:cli|command|commands|subcommand|argv|argparse|terminal|console)\b|--[a-z][\w-]*/i;
const CLI_PATH_PATTERN =
  /(^|\/)(?:test_)?(?:cli|commands?|main|__main__)(?:[._-][^/]*)?\.(?:py|ts|tsx|js|jsx|mjs|cjs)$/i;
const CLI_CONTENT_PATTERN =
  /\b(?:argparse|sys\.argv|process\.argv|commander|yargs|click|typer|console_scripts|subcommand)\b/;
const PROMPT_PATH_PATTERN =
  /(?:^|[\s`'"(])((?:[\w.-]+\/)*[\w.-]+\.(?:py|ts|tsx|js|jsx|mjs|cjs|md|mdx|json|toml|ya?ml|cfg|ini|txt))/g;
const MAX_AFFECTED_FILES = 8;

export interface SpecValidation {
  testCommand: string;
  affectedFiles: string[];
  errors: string[];
  specPullRequest: boolean;
}

function isCodeFile(path: string): boolean {
  return SPEC_CODE_EXTENSIONS.some((ext) => path.endsWith(ext));
}

function fileContains(root: string, path: string, pattern: RegExp): boolean {
  try {
    return pattern.test(readFileSync(join(root, path), 'utf8'));
  } catch {
    return false;
  }
}

/** A CLI source or test file, judged by its path or by what it imports and reads. */
function isCliFile(root: string, path: string): boolean {
  return CLI_PATH_PATTERN.test(path) || fileContains(root, path, CLI_CONTENT_PATTERN);
}

function promptPaths(prompt: string): string[] {
  return [...prompt.matchAll(PROMPT_PATH_PATTERN)].map((match) =>
    (match[1] ?? '').replace(/^\.\//, ''),
  );
}

/**
 * Validates a spec against the workspace it was written for: the configured
 * test command, files that exist, and a CLI prompt that names no CLI file.
 * Anything it cannot establish is an error, so the spec is BLOCKED instead of
 * being offered for human approval.
 */
export function validateSpec(root: string, prompt: string): SpecValidation {
  const files = listFiles(root);
  const config = readFactoryConfig(root);
  const testCommand = (config.testCommand ?? '').trim();
  const errors: string[] = [];
  const affectedFiles: string[] = [];

  const addFile = (path: string) => {
    if (!affectedFiles.includes(path)) affectedFiles.push(path);
  };

  for (const named of promptPaths(prompt)) {
    if (files.includes(named)) addFile(named);
    else errors.push(`The prompt names \`${named}\`, which does not exist in the workspace.`);
  }

  const terms = prompt
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length >= 4);
  const scored: { path: string; score: number }[] = [];
  for (const path of files) {
    if (!isCodeFile(path)) continue;
    let score = 0;
    const lowerPath = path.toLowerCase();
    for (const term of terms) if (lowerPath.includes(term)) score += 3;
    try {
      const content = readFileSync(join(root, path), 'utf8').toLowerCase();
      for (const term of terms) if (content.includes(term)) score += 1;
    } catch {
      // Unreadable file; the path score still counts.
    }
    if (score > 0) scored.push({ path, score });
  }
  scored.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));

  const cliPrompt = CLI_PROMPT_PATTERN.test(prompt);
  if (cliPrompt) {
    for (const path of files) {
      if (affectedFiles.length >= MAX_AFFECTED_FILES) break;
      if (isCodeFile(path) && isCliFile(root, path)) addFile(path);
    }
  }
  for (const hit of scored) {
    if (affectedFiles.length >= MAX_AFFECTED_FILES) break;
    addFile(hit.path);
  }

  if (testCommand === '') {
    errors.push('No test command is configured in `factory.config.json`.');
  }
  if (affectedFiles.length === 0) {
    errors.push('No matching code files were found in the workspace.');
  }
  if (cliPrompt && !affectedFiles.some((path) => isCliFile(root, path))) {
    errors.push(
      'This is a CLI/command change, but no CLI source or test file was found; why this cannot be determined: the prompt names no CLI file and no workspace file looks like a CLI source or test.',
    );
  }

  return { testCommand, affectedFiles, errors, specPullRequest: config.specPullRequest === true };
}

/** §10.2 Spec: produce a spec artifact; commit and open a PR only when configured. */
export async function spec(ctx: HarnessContext): Promise<HarnessResult> {
  const slug = ctx.workItem.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40);
  const branch = branchNameFor(ctx.workItem.uid, slug || 'spec');
  const baseBranch = ctx.repositories[0]?.defaultBranch ?? 'main';
  const relPath = `docs/factory/${ctx.workItem.uid.slice(0, 8)}-spec.md`;
  const validation = validateSpec(ctx.workspace, ctx.workItem.prompt);

  const validationCriteria = [
    validation.testCommand === ''
      ? '- No test command is configured (`factory.config.json` has no `testCommand`); a test pass cannot be claimed.'
      : `- \`${validation.testCommand}\` passes.`,
    '- The diff touches only the affected files.',
    ...(validation.errors.length > 0
      ? ['- This spec is incomplete and is not eligible for human approval.']
      : []),
  ];
  const affectedSection =
    validation.affectedFiles.length > 0
      ? validation.affectedFiles.map((path) => `- \`${path}\``)
      : ['- None — no matching code file exists in the workspace.'];

  const content = [
    `# Spec: ${ctx.workItem.title}`,
    '',
    '## Desired behavior',
    ctx.workItem.prompt,
    '',
    '## Non-goals',
    '- No changes outside the named files without review.',
    '',
    '## Validation criteria',
    ...validationCriteria,
    '',
    '## Affected files',
    ...affectedSection,
    '',
    ...(validation.errors.length > 0
      ? ['## Incomplete', ...validation.errors.map((error) => `- ${error}`), '']
      : []),
  ].join('\n');

  if (validation.errors.length > 0) {
    const error = `Spec incomplete: ${validation.errors.join(' ')}`;
    return {
      summary: error,
      artifacts: [{ kind: 'SPEC', name: 'spec.md', content, mime: 'text/markdown' }],
      branch,
      baseBranch,
      status: 'BLOCKED',
      error,
    };
  }

  if (!validation.specPullRequest) {
    return {
      summary: `Produced spec artifact for ${ctx.workItem.uid} without committing or opening a pull request in the target repository.`,
      artifacts: [{ kind: 'SPEC', name: 'spec.md', content, mime: 'text/markdown' }],
      branch,
      baseBranch,
      status: 'SUCCEEDED',
    };
  }

  await ctx.emit({ type: 'step', title: `Writing ${relPath}` });
  mkdirSync(dirname(join(ctx.workspace, relPath)), { recursive: true });
  writeFileSync(join(ctx.workspace, relPath), content);
  const commitSha = commitAll(
    ctx.workspace,
    `docs: add spec for ${ctx.workItem.title}\n\nWork item ${ctx.workItem.uid}, run ${ctx.run.uid}.`,
  );

  return {
    summary: `Wrote ${relPath} and committed the spec.`,
    artifacts: [{ kind: 'SPEC', name: relPath, content, mime: 'text/markdown', path: relPath }],
    branch,
    baseBranch,
    commitSha,
    pullRequest: {
      title: `Spec: ${ctx.workItem.title}`,
      body: `Draft spec for work item ${ctx.workItem.uid}.`,
      branch,
      baseBranch,
    },
    status: 'SUCCEEDED',
  };
}
