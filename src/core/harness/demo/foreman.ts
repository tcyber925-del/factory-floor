import type { ForemanDecision, SpecApproval } from '../types';

export type Complexity = 'low' | 'medium' | 'high';

export interface ForemanInput {
  prompt: string;
  specApproval: SpecApproval;
  hasVerifyAgent: boolean;
  /** Triage complexity estimate (§8.5: medium/high forces spec). */
  complexity?: Complexity;
}

const ARCHITECTURE_KEYWORDS = [
  'architecture',
  'design',
  'migration',
  'migrate',
  'refactor',
  'schema',
  'multiple repos',
  'multi-repo',
  'platform',
];

const DOCS_KEYWORDS = ['readme', 'docs', 'documentation', 'changelog', 'typo'];
const UI_KEYWORDS = ['ui', 'screen', 'button', 'layout', 'css', 'page', 'visual'];
const FILE_PATH_PATTERN = /(?:^|\s)[\w./-]+\.(?:ts|tsx|js|jsx|md|json|css|sql)(?:\s|$|[,.;:])/;

const SHORT_PROMPT_WORDS = 12;
const LONG_PROMPT_WORDS = 40;

function wordCount(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

function mentions(prompt: string, keywords: string[]): boolean {
  const lower = prompt.toLowerCase();
  return keywords.some((keyword) => lower.includes(keyword));
}

/**
 * The deterministic foreman policy from spec §8.5. The policy also lives in the
 * foreman's instructions; live harnesses receive those instructions and may
 * choose differently, but the demo harness always follows this function.
 */
export function decideForeman(input: ForemanInput): ForemanDecision {
  const words = wordCount(input.prompt);
  const hasFilePath = FILE_PATH_PATTERN.test(input.prompt);
  const isDocs = mentions(input.prompt, DOCS_KEYWORDS);
  const isArchitecture = mentions(input.prompt, ARCHITECTURE_KEYWORDS);
  const touchesUi = mentions(input.prompt, UI_KEYWORDS);

  // §8.5: skip spec for docs-only, typo, or single-file changes when the factory
  // allows automatic spec approval.
  const canSkipSpec =
    input.specApproval === 'auto' && (isDocs || (words <= SHORT_PROMPT_WORDS && hasFilePath));

  // §8.5: triage complexity medium/high forces spec.
  const complexityForcesSpec = input.complexity === 'medium' || input.complexity === 'high';

  // §8.5: run spec when the prompt is long, architecture-flavoured, or triage
  // marks the change as medium/high complexity.
  const needsSpec =
    input.specApproval !== 'never' &&
    !canSkipSpec &&
    (isArchitecture || words > LONG_PROMPT_WORDS || complexityForcesSpec);

  // §8.5: a short, explicit request with a file path goes straight to implement.
  const explicitSmallChange = words <= SHORT_PROMPT_WORDS && hasFilePath && !isArchitecture;

  // §8.5/§10.6: dispatch a VERIFY child run when the factory defines a verifier
  // and the request touches a web UI or names visual acceptance criteria.
  const wantsVerify = input.hasVerifyAgent && touchesUi;

  // §8.5: `specApproval: 'never'` forces IMPLEMENT; VERIFY only applies once
  // implementation and review have produced a diff.
  const stage =
    input.specApproval === 'never'
      ? 'IMPLEMENT'
      : needsSpec
        ? 'SPEC'
        : wantsVerify && !explicitSmallChange
          ? 'VERIFY'
          : explicitSmallChange || canSkipSpec
            ? 'IMPLEMENT'
            : 'SPEC';

  const notes: string[] = [];
  notes.push(`prompt is ${words} words`);
  if (hasFilePath) notes.push('names a file path');
  if (isDocs) notes.push('docs-only');
  if (isArchitecture) notes.push('architecture-scale');
  if (input.complexity) notes.push(`complexity ${input.complexity}`);
  if (touchesUi) notes.push('touches UI');
  if (canSkipSpec) notes.push('spec skipped (specApproval=auto)');
  if (input.specApproval === 'never') notes.push('spec disabled (specApproval=never)');
  // §8.5: never skip review; §10.6: a verifier is dispatched as a child run.
  notes.push('review always runs');
  if (wantsVerify) notes.push('verification child run');

  return {
    stage,
    plan: `Dispatch ${stage}. ${notes.join('; ')}.`,
    specSkipped: canSkipSpec,
  };
}
