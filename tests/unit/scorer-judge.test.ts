import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

function diffWithFiles(count: number): string {
  return Array.from(
    { length: count },
    (_, index) =>
      `diff --git a/src/f${index}.ts b/src/f${index}.ts\n+++ b/src/f${index}.ts\n@@ -1 +1 @@`,
  ).join('\n');
}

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

  it('counts a 10-file diff once per file and keeps the scoped band', () => {
    const verdict = judge(scorer(), { status: 'SUCCEEDED' }, [
      artifact('DIFF', 'ten.diff', diffWithFiles(10)),
    ]);
    expect(verdict.reasoning).toMatch(/diff is scoped to 10 files/i);
  });

  it('counts a 13-file diff once per file and does not apply the >25 penalty', () => {
    const verdict = judge(scorer(), { status: 'SUCCEEDED' }, [
      artifact('DIFF', 'thirteen.diff', diffWithFiles(13)),
    ]);
    expect(verdict.reasoning).toMatch(/diff spans 13 files/i);
    expect(verdict.reasoning).not.toMatch(/26/);
  });

  it('hydrates a disk-backed artifact above the inline threshold', () => {
    const dir = mkdtempSync(join(tmpdir(), 'scorer-judge-'));
    try {
      const file = join(dir, 'test-output.txt');
      writeFileSync(file, `$ npm test\nAll tests passed\n${'x'.repeat(300 * 1024)}`);
      const large: ArtifactDto = {
        ...artifact('TEST_OUTPUT', 'test-output.txt', ''),
        content: null,
        path: file,
      };
      const verdict = judge(scorer(), { status: 'SUCCEEDED' }, [large]);
      expect(verdict.reasoning).toMatch(/test output present and passing/i);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('treats noun-first zero counts as passing', () => {
    const output = artifact('TEST_OUTPUT', 'test-output.txt', '$ npm test\nErrors: 0\nFailures: 0');
    expect(judge(scorer(), { status: 'SUCCEEDED' }, [output]).reasoning).toMatch(
      /test output present and passing/i,
    );
  });

  it('treats noun-first nonzero counts as failing', () => {
    const output = artifact('TEST_OUTPUT', 'test-output.txt', '$ npm test\nErrors: 2\nFailures: 2');
    expect(judge(scorer(), { status: 'SUCCEEDED' }, [output]).reasoning).toMatch(
      /reports failures/i,
    );
  });

  it('sorts mixed-case artifact names independently of input order', () => {
    const upper = artifact('TEST_OUTPUT', 'Zeta.TXT', '$ npm test\nAll tests passed');
    const lower = artifact('DIFF', 'alpha.diff', diffWithFiles(1));
    expect(judge(scorer(), { status: 'SUCCEEDED' }, [upper, lower])).toEqual(
      judge(scorer(), { status: 'SUCCEEDED' }, [lower, upper]),
    );
  });
});
