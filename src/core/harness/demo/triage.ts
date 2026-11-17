import type { HarnessContext, HarnessResult } from '../types';
import { estimateComplexity, listFiles, selectRelevantFiles } from './fixtures';

/**
 * §10.2 Triage: list the repo, find 2–4 relevant files, and write a FINDINGS
 * artifact with paths and a complexity estimate. Asks a question when the
 * prompt is a bare question with no acceptance criteria.
 */
export async function triage(ctx: HarnessContext): Promise<HarnessResult> {
  await ctx.emit({ type: 'step', title: 'Listing repository files' });
  const files = listFiles(ctx.workspace);
  const hits = selectRelevantFiles(ctx.workspace, ctx.workItem.prompt, files);
  const complexity = estimateComplexity(ctx.workItem.prompt, hits.length);

  const isBareQuestion = ctx.workItem.prompt.includes('?') && ctx.workItem.prompt.length < 120;

  const lines = [
    `# Triage findings for ${ctx.workItem.title}`,
    '',
    `Complexity: **${complexity}**`,
    '',
    '## Relevant files',
    ...hits.map((hit) => `- \`${hit.path}\``),
    '',
    '## Notes',
    isBareQuestion
      ? 'The request is phrased as a question with no explicit acceptance criteria.'
      : 'The request has an actionable goal.',
  ];

  await ctx.emit({
    type: 'findings',
    title: `Triage selected ${hits.length} files (${complexity})`,
    payload: { files: hits.map((hit) => hit.path), complexity },
  });

  return {
    summary: `Triaged ${hits.length} relevant files; complexity ${complexity}.`,
    artifacts: [
      {
        kind: 'FINDINGS',
        name: 'triage-findings.md',
        content: lines.join('\n'),
        mime: 'text/markdown',
      },
    ],
    status: 'SUCCEEDED',
  };
}
