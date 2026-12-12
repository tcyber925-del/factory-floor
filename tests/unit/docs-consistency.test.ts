import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

function read(path: string): string {
  return readFileSync(path, 'utf8');
}

const readme = read('README.md');
const handoff = read('HANDOFF.md');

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

function paragraphContaining(markdown: string, needle: string): string {
  return markdown.split(/\n{2,}/).find((paragraph) => paragraph.includes(needle)) ?? '';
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
    const paragraph = paragraphContaining(readme, 'audit row in the same transaction');
    expect(paragraph).not.toBe('');
    expect(paragraph).toContain('every mutation writes an audit row in the same transaction');
    expect(paragraph).toMatch(/derived-projection carve-out/i);
    expect(paragraph).toContain('](docs/agents/domain-invariants.md');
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
