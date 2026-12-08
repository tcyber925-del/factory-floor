import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const REQUIRED_GROUPS = [
  'Lifecycle and work items',
  'Agents, models, and harnesses',
  'Factory skills',
  'Automations and intake',
  'Definitions as code',
  'Permissions',
  'Infrastructure, MCP, and secrets',
  'Code forges',
  'Integrations',
  'Measurement',
  'Verification',
  'Developer surface',
  'UI pages',
  'Out of scope (design §26)',
];

const OUT_OF_SCOPE_GROUP = 'Out of scope (design §26)';

/** The seven items §26 documents as out of scope, by their matrix row name. */
const REQUIRED_OUT_OF_SCOPE_ROWS = [
  'Networking policies',
  'Cloud-provider federation',
  'Managed self-hosted workers',
  'Managed Computer Use',
  'Egress ranges',
  'Identities',
  'Artifact download endpoints',
];

const STATUSES = ['Implemented', 'Partial', 'Simulated', 'Out of scope'];

/** Values that look like a limitation but say nothing. */
const PLACEHOLDER_LIMITATIONS = new Set(['', '-', '—', 'n/a']);

/**
 * Stubs report a capability as unavailable. Citing one as the implementation of
 * an Implemented row would claim a feature the tree does not have.
 */
const STUB_PATHS = new Set(['src/core/harness/live-stub.ts']);

interface MatrixRow {
  feature: string;
  status: string;
  where: string;
  limitation: string;
  line: number;
}

interface ParsedMatrix {
  groups: Map<string, MatrixRow[]>;
  headingCounts: Map<string, number>;
  malformedRows: string[];
  rowsBeforeHeading: number[];
}

function parseMatrix(markdown: string): ParsedMatrix {
  const groups = new Map<string, MatrixRow[]>();
  const headingCounts = new Map<string, number>();
  const malformedRows: string[] = [];
  const rowsBeforeHeading: number[] = [];
  let current: string | null = null;
  let inFence = false;

  markdown.split('\n').forEach((line, index) => {
    const lineNumber = index + 1;
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      return;
    }
    if (inFence) return;

    const heading = /^## (.+)$/.exec(line);
    if (heading?.[1]) {
      current = heading[1].trim();
      headingCounts.set(current, (headingCounts.get(current) ?? 0) + 1);
      if (!groups.has(current)) groups.set(current, []);
      return;
    }

    if (!line.startsWith('|')) return;
    if (current === null) {
      rowsBeforeHeading.push(lineNumber);
      return;
    }

    const cells = line.split('|').slice(1, -1).map((cell) => cell.trim());
    if (cells.length !== 4) {
      malformedRows.push(`line ${lineNumber}: expected 4 cells, found ${cells.length}: ${line}`);
      return;
    }
    if (cells[0] === 'Feature' || /^-+$/.test(cells[0] ?? '')) return;

    groups.get(current)!.push({
      feature: cells[0]!,
      status: cells[1]!,
      where: cells[2]!,
      limitation: cells[3]!,
      line: lineNumber,
    });
  });

  return { groups, headingCounts, malformedRows, rowsBeforeHeading };
}

describe('docs/FEATURE_MATRIX.md', () => {
  const markdown = existsSync('docs/FEATURE_MATRIX.md')
    ? readFileSync('docs/FEATURE_MATRIX.md', 'utf8')
    : '';
  const { groups, headingCounts, malformedRows, rowsBeforeHeading } = parseMatrix(markdown);

  it('exists', () => {
    expect(markdown).not.toBe('');
  });

  it('parses cleanly: no malformed rows and no rows before the first heading', () => {
    expect(malformedRows, malformedRows.join('\n')).toEqual([]);
    expect(
      rowsBeforeHeading,
      `rows before the first heading: lines ${rowsBeforeHeading.join(', ')}`,
    ).toEqual([]);
  });

  it.each(REQUIRED_GROUPS)('has exactly one "%s" group with at least one row', (title) => {
    expect(headingCounts.get(title), `heading "${title}" must appear exactly once`).toBe(1);
    const rows = groups.get(title);
    expect(rows, `missing group: ${title}`).toBeDefined();
    expect(rows?.length ?? 0, `group has no data rows: ${title}`).toBeGreaterThan(0);
  });

  it('uses only the four defined statuses', () => {
    for (const [title, rows] of groups) {
      for (const { feature, status } of rows) {
        expect(STATUSES, `${title} / ${feature}`).toContain(status);
      }
    }
  });

  it('gives every non-Implemented row a real limitation', () => {
    for (const [title, rows] of groups) {
      for (const { feature, status, limitation } of rows) {
        if (status !== 'Implemented') {
          expect(limitation, `${title} / ${feature}`).not.toBe('');
          expect(
            PLACEHOLDER_LIMITATIONS.has(limitation.toLowerCase()),
            `${title} / ${feature} has a placeholder limitation: "${limitation}"`,
          ).toBe(false);
        }
      }
    }
  });

  it('leaves every Implemented row without a limitation', () => {
    for (const [title, rows] of groups) {
      for (const { feature, status, limitation } of rows) {
        if (status === 'Implemented') {
          expect(
            limitation,
            `${title} / ${feature}: a row with a limitation is Partial, not Implemented`,
          ).toBe('');
        }
      }
    }
  });

  it('never cites a stub as an Implemented implementation', () => {
    for (const [title, rows] of groups) {
      for (const { feature, status, where } of rows) {
        if (status !== 'Implemented') continue;
        const path = (where ?? '').replace(/`/g, '').replace(/^\.\//, '');
        expect(
          STUB_PATHS.has(path),
          `${title} / ${feature} cites the stub ${path} as implemented`,
        ).toBe(false);
      }
    }
  });

  it('cites an existing path for every row, without a line suffix', () => {
    for (const [title, rows] of groups) {
      for (const { feature, where } of rows) {
        const path = (where ?? '').replace(/`/g, '');
        expect(path, `${title} / ${feature}: cite a path without a line suffix`).toMatch(
          /^[A-Za-z0-9_./-]+$/,
        );
        expect(existsSync(path), `${title} / ${feature} -> ${path}`).toBe(true);
      }
    }
  });

  it('lists every §26 out-of-scope item', () => {
    const rows = groups.get(OUT_OF_SCOPE_GROUP) ?? [];
    const features = rows.map((row) => row.feature);
    for (const required of REQUIRED_OUT_OF_SCOPE_ROWS) {
      expect(features, `missing §26 row: ${required}`).toContain(required);
    }
  });
});
