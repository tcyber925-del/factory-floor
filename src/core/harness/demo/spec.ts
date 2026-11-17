import { writeFileSync } from 'node:fs';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { commitAll } from '../../git';
import { branchNameFor } from '../../workspaces';
import type { HarnessContext, HarnessResult } from '../types';
import { listFiles, selectRelevantFiles } from './fixtures';

/** §10.2 Spec: write a spec document into the worktree and commit it. */
export async function spec(ctx: HarnessContext): Promise<HarnessResult> {
  const slug = ctx.workItem.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40);
  const branch = branchNameFor(ctx.workItem.uid, slug || 'spec');
  const baseBranch = ctx.repositories[0]?.defaultBranch ?? 'main';
  const relPath = `docs/factory/${ctx.workItem.uid.slice(0, 8)}-spec.md`;
  const hits = selectRelevantFiles(
    ctx.workspace,
    ctx.workItem.prompt,
    listFiles(ctx.workspace),
  );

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
    '- The configured test command passes.',
    '- The diff touches only the affected files.',
    '',
    '## Affected files',
    ...hits.map((hit) => `- \`${hit.path}\``),
    '',
  ].join('\n');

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
