import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

function read(path: string): string {
  return readFileSync(path, 'utf8');
}

const readme = read('README.md');
const handoff = read('HANDOFF.md');
const releaseMatrix = read('docs/PRIVATE_RELEASE_EVIDENCE.md');
const independentVerification = read('docs/INDEPENDENT_VERIFICATION.md');
const statusDoc = read('docs/agents/status.md');
const liveModeAcceptance = read('docs/LIVE_MODE_ACCEPTANCE.md');

/**
 * Totals the README must not duplicate from docs/FEATURE_MATRIX.md or status.md.
 * `49/14/5/8` is the issue's shorthand for the current per-status counts.
 */
const MATRIX_TOTALS = [
  '48 Implemented',
  '13 Partial',
  '7 Simulated',
  '8 Out of scope',
  '49 Implemented',
  '14 Partial',
  '5 Simulated',
  '49/14/5/8',
  '13 groups',
  '76 rows',
];

function normalize(markdown: string): string {
  return markdown.replace(/\s+/g, ' ').trim();
}

/** Blank-line-separated blocks, whitespace-normalized so a benign reflow keeps one paragraph. */
function paragraphs(markdown: string): string[] {
  return markdown
    .split(/\n{2,}/)
    .map(normalize)
    .filter((paragraph) => paragraph !== '');
}

function headingSlug(heading: string): string {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\w\s-]/g, '')
    .replace(/\s+/g, '-');
}

/** Relative link targets in markdown, excluding external URLs and anchors. */
function relativeLinks(markdown: string): string[] {
  return [...markdown.matchAll(/\]\(([^)]+)\)/g)]
    .map((match) => match[1] ?? '')
    .filter((target) => target !== '' && !/^(https?:|mailto:|#)/.test(target))
    .map((target) => target.split('#')[0] ?? '')
    .filter((target) => target !== '');
}

describe('README', () => {
  it('links current status and the feature matrix', () => {
    expect(readme).toContain('](docs/agents/status.md)');
    expect(readme).toContain('](docs/FEATURE_MATRIX.md)');
  });

  it('links only to local paths that exist', () => {
    for (const target of [...relativeLinks(readme), ...relativeLinks(handoff)]) {
      expect(existsSync(target), target).toBe(true);
    }
  });

  it('states the audit rule with its derived-projection carve-out', () => {
    const ruleParagraphs = paragraphs(readme).filter((paragraph) =>
      paragraph.includes('every mutation writes an audit row in the same transaction'),
    );
    expect(ruleParagraphs).toHaveLength(1);
    const paragraph = ruleParagraphs[0] ?? '';
    expect(paragraph).toMatch(/derived-projection carve-out/i);

    const link = paragraph.match(/\]\((docs\/agents\/domain-invariants\.md#[^)\s]+)\)/);
    expect(link, 'the audit paragraph must link the invariant doc').not.toBeNull();
    const [file = '', fragment = ''] = (link?.[1] ?? '').split('#');
    expect(fragment).not.toBe('');
    expect(existsSync(file), file).toBe(true);

    const anchors = read(file)
      .split('\n')
      .filter((line) => /^#{1,6}\s/.test(line))
      .map((line) => headingSlug(line.replace(/^#{1,6}\s+/, '')));
    expect(anchors).toContain(fragment);
  });

  it('does not duplicate the feature matrix totals', () => {
    for (const total of MATRIX_TOTALS) {
      expect(readme).not.toContain(total);
    }
  });

  it('has no Phase Status section', () => {
    expect(readme).not.toMatch(/^#{1,6}\s+Phase Status\s*$/im);
  });

  it('has no phase-by-phase status headings', () => {
    expect(readme).not.toMatch(/^#{1,6}\s+Phase\s+\d+/im);
  });
});

describe('HANDOFF', () => {
  it('opens with a historical banner that points at current status', () => {
    const opening = handoff.split('\n').slice(0, 12).join('\n');
    expect(opening).toMatch(/historical/i);
    expect(opening).toContain('docs/agents/status.md');
    expect(opening).toContain('9ad43f0');
  });
});

describe('private release evidence', () => {
  const matrix = normalize(releaseMatrix);
  const independent = normalize(independentVerification);
  const status = normalize(statusDoc);
  const acceptance = normalize(liveModeAcceptance);

  it('finds a Partial PR-02 row with the retained owner comment', () => {
    const ownerInspectionText = read('docs/evidence/live-186/pr21-owner-inspection.json');
    expect(
      () => JSON.parse(ownerInspectionText),
      'pr21-owner-inspection.json must be valid JSON',
    ).not.toThrow();
    const ownerInspection = JSON.parse(ownerInspectionText) as {
      comment_id: number;
      html_url: string;
      api_url: string;
      author_login: string;
      author_id: number;
      author_type: string;
      author_association: string;
      created_at: string;
      body: string;
      fetched_at: string;
      fetched_via: string;
    };
    const pr02Row = matrix.match(
      /PR-02 End-to-end OpenHands run\s*\|\s*\*\*([^*]+)\*\*/,
    );
    expect(pr02Row, 'PR-02 row must exist').not.toBeNull();
    expect(
      pr02Row?.[1],
      `PR-02 row must be Partial, found ${pr02Row?.[1] ?? 'no row'}`,
    ).toBe('Partial');
    expect(matrix).toContain('No criterion was Verified at F0.');
    expect(matrix).not.toContain('PR-02 is the first Verified criterion');
    expect(matrix).not.toContain('PR-02 is the one explicit exception');
    expect(matrix).not.toContain('PR-02 exception');
    expect(matrix).not.toContain('PR-02 is Verified');
    expect(matrix).toContain(
      'https://github.com/tcyber925-del/pm-pilot-todo/pull/21#issuecomment-7679793667',
    );
    expect(matrix).toContain('Inspected; acceptable as PR-02 evidence at target commit a9fe7733.');
    expect(matrix).toContain('pr21-owner-inspection.json');
    expect(matrix).toContain('not independently distinguishable');
    expect(matrix).toContain('A third-party or human-distinguishable check is the remaining gap');
    expect(matrix).not.toContain("coordinator's note");
    expect(matrix).not.toContain('no separate owner-authored comment on target PR #21 is retained');
    expect(matrix).toContain('## PR-02 evidence record');
    expect(matrix).toContain('2026-12-09 TEST_OUTPUT artifact is explicitly not evidence');
    expect(matrix).toContain('2026-12-13 TEST_OUTPUT is the run');
    expect(matrix).toContain('commit `a9fe7733`');

    expect(ownerInspection.comment_id).toBe(7679793667);
    expect(ownerInspection.html_url).toBe(
      'https://github.com/tcyber925-del/pm-pilot-todo/pull/21#issuecomment-7679793667',
    );
    expect(ownerInspection.api_url).toBe(
      'https://api.github.com/repos/tcyber925-del/pm-pilot-todo/issues/comments/7679793667',
    );
    expect(ownerInspection.author_login).toBe('tcyber925-del');
    expect(ownerInspection.author_id).toBe(267390670);
    expect(ownerInspection.author_type).toBe('User');
    expect(ownerInspection.author_association).toBe('OWNER');
    expect(ownerInspection.created_at).toBe('2026-12-13T20:28:57Z');
    expect(ownerInspection.body).toContain('a9fe7733');
    expect(ownerInspection.fetched_via).toBe('GitHub REST API');
  });

  it('removes the old no-criterion and PR-02-gap contradictions', () => {
    for (const doc of [matrix, independent, status, acceptance]) {
      expect(doc).not.toContain('No criterion was Verified at F0 or is Verified now');
      expect(doc).not.toMatch(/no criterion[^.]*is Verified now/i);
      expect(doc).not.toMatch(/PR-02['’]s gap/i);
      expect(doc).not.toContain('pending independent inspection');
      expect(doc).not.toContain(
        "No live-harness runtime verification is claimed; that is PR-02's gap.",
      );
      expect(doc).not.toContain("Live-harness runtime evidence remains PR-02's gap.");
      expect(doc).not.toContain('live-harness runtime evidence stays with PR-02');
      expect(doc).not.toContain(
        'PR-03 does not claim live-harness runtime verification; that stays with PR-02.',
      );
      expect(doc).not.toMatch(/no live-harness runtime verification was exercised/i);
    }
    expect(matrix).toContain(
      '`openhands` live runtime is now recorded under PR-02; the other four harnesses and the judge remain unproven.',
    );
    expect(independent).toContain(
      '`openhands` live runtime is now recorded under PR-02; the other four harnesses and the judge remain unproven.',
    );
  });

  it('keeps the current-status doc in step with the recorded PR-02 run', () => {
    for (const doc of [status, acceptance, matrix]) {
      expect(doc).not.toContain('has one recorded live run');
      expect(doc).not.toContain('one recorded live run (2026-12-09)');
      expect(doc).not.toContain('row is recorded (2026-12-09)');
    }
    expect(status).toContain('OpenHands harness runs recorded 2026-12-09 and 2026-12-13');
    expect(status).toContain('two recorded live runs');
    expect(status).toContain('2026-12-13');
    expect(status).toContain('PR-02 is Partial');
    expect(status).not.toContain('PR-02 is Verified');
    expect(status).not.toContain('pending independent inspection');
    expect(status).not.toContain('under its explicit exception');
    expect(status).toContain('other four harnesses and the model-backed judge remain unrecorded');
    expect(status).toContain(
      'https://github.com/tcyber925-del/pm-pilot-todo/pull/21#issuecomment-7679793667',
    );
    expect(status).toContain('docs/evidence/live-186/pr21-owner-inspection.json');
    expect(status).toContain('not independently distinguishable');
    expect(acceptance).toContain('PR-02 remains Partial');
    expect(acceptance).toContain('repository owner `tcyber925-del` posted an inspection');
    expect(acceptance).toContain(
      'https://github.com/tcyber925-del/pm-pilot-todo/pull/21#issuecomment-7679793667',
    );
    expect(acceptance).toContain('pr21-owner-inspection.json');
    expect(acceptance).toContain('not independently distinguishable');
    expect(independent).toContain('pr21-owner-inspection.json');
    expect(independent).toContain('PR-02 remains Partial');
    expect(independent).toContain('not independently distinguishable');
  });

  it('records the 2026-12-13 run in the live-mode acceptance doc', () => {
    expect(acceptance).toContain('OpenHands release-candidate run (2026-12-13, F1 PR-02)');
    expect(acceptance).toContain('recorded runs on 2026-12-09 and 2026-12-13');
    expect(acceptance).toContain('produced pull request #21');
    expect(acceptance).toContain('PR-02 evidence');
    expect(acceptance).toContain('the new behavior is unverified');
    expect(acceptance).toContain('foreman decision, not a human approval');
    expect(acceptance).toContain('usr_01M9QTDD09CXR8M09HDNRT8QJW');
    expect(acceptance).toContain('runs.json');
    expect(acceptance).toContain('spec-review.json');
    expect(acceptance).toContain('review-artifacts.json');
    expect(acceptance).toContain('review-tests.txt');
    expect(acceptance).toContain('No test command configured.');
    expect(acceptance).toContain('demo review harness reported no findings');
    expect(acceptance).toContain('REVIEW label is a workflow stage, not verification');
    expect(acceptance).toContain('An audit-only view still sees the operator user as the actor');
    expect(acceptance).toContain('2026-12-13 primary:');
    expect(acceptance).toContain('run_01M9QTG3NDRMEAJAJQMM6SXF4W');
    expect(acceptance).not.toContain('The 2026-12-09 OpenHands run did open a pull request');
    expect(acceptance).not.toContain('The `openhands` row is recorded (2026-12-09);');
  });

  it('keeps the evidence manifest and run/artifact ids consistent', () => {
    const dir = 'docs/evidence/live-186';
    const manifest = JSON.parse(read(`${dir}/review-evidence-manifest.json`)) as {
      files: { path: string; sha256: string; bytes: number }[];
    };
    for (const file of manifest.files) {
      const bytes = readFileSync(`${dir}/${file.path}`);
      expect(bytes.length, `${file.path} byte length`).toBe(file.bytes);
      expect(
        createHash('sha256').update(bytes).digest('hex'),
        `${file.path} sha256`,
      ).toBe(file.sha256);
    }

    const runs = JSON.parse(read(`${dir}/runs.json`)) as {
      id: string;
      uid: string;
      stage: string;
    }[];
    const implement = runs.find((run) => run.stage === 'IMPLEMENT');
    const review = runs.find((run) => run.stage === 'REVIEW');
    if (!implement || !review) throw new Error('runs.json must contain IMPLEMENT and REVIEW');
    expect(implement.id).toBe('run_01M9QTG3NDRMEAJAJQMM6SXF4W');
    expect(implement.uid).toBe('1f64430a-20d8-47f5-bd4e-eb3e314246e7');
    expect(review.id).toBe('run_01M9QTKAWSTWDE2DMRWPM58J8V');

    const audit = JSON.parse(read(`${dir}/audit-rows.json`)) as {
      action: string;
      subject_id: string;
      detail: string;
    }[];
    const auditRows = (action: string) => audit.filter((row) => row.action === action);
    for (const run of runs) {
      const created = auditRows('run.created').find((row) => row.subject_id === run.id);
      if (!created) throw new Error(`run.created missing for ${run.id}`);
      expect(JSON.parse(created.detail)).toMatchObject({
        uid: run.uid,
        stage: run.stage,
      });
    }

    const events = JSON.parse(read(`${dir}/run-events.json`)) as { runId: string }[];
    expect(events.length).toBeGreaterThan(0);
    for (const event of events) {
      expect(event.runId).toBe(implement.id);
    }

    const implementArtifacts = JSON.parse(
      read(`${dir}/implement-artifacts.json`),
    ) as { id: string }[];
    type ReviewArtifact = {
      id: string;
      name: string;
      sha256: string;
      content_length: number;
    };
    const reviewArtifacts = JSON.parse(
      read(`${dir}/review-artifacts.json`),
    ) as ReviewArtifact[];
    const artifactGroups: { runId: string; artifacts: { id: string }[] }[] = [
      { runId: implement.id, artifacts: implementArtifacts },
      { runId: review.id, artifacts: reviewArtifacts },
    ];
    for (const group of artifactGroups) {
      for (const artifact of group.artifacts) {
        const row = auditRows('artifact.created').find(
          (candidate) => candidate.subject_id === artifact.id,
        );
        if (!row) throw new Error(`artifact.created missing for ${artifact.id}`);
        expect(JSON.parse(row.detail).runId).toBe(group.runId);
      }
    }

    const reviewFiles: Record<string, string> = {
      'review.md': 'review.md',
      'review-tests.txt': 'review-tests.txt',
      'diff.patch': 'review-diff.patch',
    };
    for (const artifact of reviewArtifacts) {
      const file = reviewFiles[artifact.name];
      if (!file) throw new Error(`no committed file for ${artifact.name}`);
      const bytes = readFileSync(`${dir}/${file}`);
      expect(bytes.length, `${artifact.name} byte length`).toBe(artifact.content_length);
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(artifact.sha256);
    }
  });
});
