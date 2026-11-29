import { describe, expect, it } from 'vitest';
import { judge } from '../../src/core/scorer-judge';
import type { ArtifactDto, ArtifactKind, ScorerDto } from '../../src/shared/types';

function scorer(overrides: Partial<ScorerDto> = {}): ScorerDto {
  return {
    id: 'sc_quality',
    uid: 'scorer-uid',
    factoryId: 'fac_1',
    name: 'Quality',
    description: '',
    agentNames: ['implementer'],
    labels: [
      { value: 'poor', description: '', score: 0 },
      { value: 'weak', description: '', score: 0.25 },
      { value: 'fair', description: '', score: 0.5 },
      { value: 'good', description: '', score: 0.75 },
      { value: 'excellent', description: '', score: 1 },
    ],
    passingScore: 0.5,
    samplingRate: 100,
    model: null,
    selfImprovement: false,
    instructions: '',
    enabled: true,
    sourcePath: null,
    ...overrides,
  };
}

function artifact(kind: ArtifactKind, name: string, content: string): ArtifactDto {
  return {
    id: `art_${kind}_${name}`,
    uid: `uid-${kind}-${name}`,
    runId: 'run_1',
    workItemId: 'wi_1',
    kind,
    name,
    path: null,
    content,
    mime: 'text/plain',
    sha256: '0'.repeat(64),
    createdAt: '2026-01-01T00:00:00.000Z',
  };
}

const passedTests = artifact(
  'TEST_OUTPUT',
  'test-output.txt',
  '$ npm test\nTests: 12 passed, 0 failed',
);
const scopedDiff = artifact(
  'DIFF',
  'change.diff',
  'diff --git a/src/a.ts b/src/a.ts\n+++ b/src/a.ts\ndiff --git a/tests/a.test.ts b/tests/a.test.ts\n+++ b/tests/a.test.ts',
);
const actionableReview = artifact(
  'REVIEW',
  'review.md',
  '# Review\n\n## Findings\n- [advisory] `src/a.ts:42` — handle the empty case.',
);
const cleanReview = artifact('REVIEW', 'review.md', '# Review\n\n## Findings\n- None.');

describe('demo judge', () => {
  it('is a pure function of the scorer, run, and artifacts', () => {
    const input = { scorer: scorer(), run: { status: 'SUCCEEDED' as const }, artifacts: [passedTests, scopedDiff, actionableReview] };
    expect(judge(input.scorer, input.run, input.artifacts)).toEqual(
      judge(input.scorer, input.run, input.artifacts),
    );
  });

  it('scores a run with a passing test artifact higher than one without any artifact', () => {
    const withEvidence = judge(scorer(), { status: 'SUCCEEDED' }, [
      passedTests,
      scopedDiff,
      actionableReview,
    ]);
    const withoutEvidence = judge(scorer(), { status: 'SUCCEEDED' }, []);
    expect(withEvidence.score).toBeGreaterThan(withoutEvidence.score);
  });

  it('maps the verdict onto the scorer label set and its passing score', () => {
    const labels = scorer().labels;
    const verdict = judge(scorer(), { status: 'SUCCEEDED' }, [
      passedTests,
      scopedDiff,
      actionableReview,
    ]);
    const label = labels.find((candidate) => candidate.value === verdict.classification);
    expect(label).toBeDefined();
    expect(verdict.score).toBe(label?.score);
    expect(verdict.passing).toBe(verdict.score >= scorer().passingScore);
  });

  it('returns the lowest label with clear reasoning when there are no artifacts', () => {
    const verdict = judge(scorer(), { status: 'SUCCEEDED' }, []);
    expect(verdict.classification).toBe('poor');
    expect(verdict.score).toBe(0);
    expect(verdict.passing).toBe(false);
    expect(verdict.reasoning).toMatch(/no artifacts/i);
  });

  it('scores a failing test artifact lower than a passing one', () => {
    const failing = artifact('TEST_OUTPUT', 'test-output.txt', '$ npm test\n2 failed, 10 passed');
    expect(judge(scorer(), { status: 'SUCCEEDED' }, [failing]).score).toBeLessThan(
      judge(scorer(), { status: 'SUCCEEDED' }, [passedTests]).score,
    );
  });

  it('credits a review whose findings cite a file and line', () => {
    const cited = judge(scorer(), { status: 'SUCCEEDED' }, [actionableReview]);
    const vague = judge(scorer(), { status: 'SUCCEEDED' }, [cleanReview]);
    expect(cited.score).toBeGreaterThanOrEqual(vague.score);
    expect(cited.reasoning).toMatch(/cite a file and line/i);
  });

  it('does not depend on wall-clock time', () => {
    const first = judge(scorer(), { status: 'SUCCEEDED' }, [passedTests]);
    const second = judge(scorer(), { status: 'SUCCEEDED' }, [passedTests]);
    expect(first).toEqual(second);
  });
});
