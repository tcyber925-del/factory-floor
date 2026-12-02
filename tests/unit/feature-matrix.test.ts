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

const STATUSES = ['Implemented', 'Partial', 'Simulated', 'Out of scope'];

function parseMatrix(markdown: string) {
  const groups = new Map<string, string[][]>();
  let current: string | null = null;
  for (const line of markdown.split('\n')) {
    const heading = /^## (.+)$/.exec(line);
    if (heading?.[1]) {
      current = heading[1].trim();
      groups.set(current, []);
      continue;
    }
    if (!current || !line.startsWith('|')) continue;
    const cells = line.split('|').slice(1, -1).map((c) => c.trim());
    if (cells.length !== 4) continue;
    if (cells[0] === 'Feature' || /^-+$/.test(cells[0] ?? '')) continue;
    groups.get(current)?.push(cells);
  }
  return groups;
}

describe('docs/FEATURE_MATRIX.md', () => {
  const markdown = existsSync('docs/FEATURE_MATRIX.md')
    ? readFileSync('docs/FEATURE_MATRIX.md', 'utf8')
    : '';
  const groups = parseMatrix(markdown);

  it('exists', () => {
    expect(markdown).not.toBe('');
  });

  it.each(REQUIRED_GROUPS)('has a "%s" group with at least one row', (title) => {
    const rows = groups.get(title);
    expect(rows, `missing group: ${title}`).toBeDefined();
    expect(rows?.length ?? 0, `group has no data rows: ${title}`).toBeGreaterThan(0);
  });

  it('uses only the four defined statuses', () => {
    for (const [title, rows] of groups) {
      for (const [feature, status] of rows) {
        expect(STATUSES, `${title} / ${feature}`).toContain(status);
      }
    }
  });

  it('gives every non-Implemented row a limitation', () => {
    for (const [title, rows] of groups) {
      for (const [feature, status, , limitation] of rows) {
        if (status !== 'Implemented') {
          expect(limitation, `${title} / ${feature}`).toBeTruthy();
        }
      }
    }
  });

  it('cites a file that exists for every row', () => {
    for (const [title, rows] of groups) {
      for (const [feature, , where] of rows) {
        const path = (where ?? '').replace(/`/g, '').replace(/:\d+(-\d+)?$/, '');
        expect(path, `${title} / ${feature}`).toMatch(/^[A-Za-z0-9_./-]+$/);
        expect(existsSync(path), `${title} / ${feature} -> ${path}`).toBe(true);
      }
    }
  });
});
