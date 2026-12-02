import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const report = existsSync('docs/REA_ANALYSIS.md') ? readFileSync('docs/REA_ANALYSIS.md', 'utf8') : '';

describe('docs/REA_ANALYSIS.md', () => {
  it('exists', () => {
    expect(report).not.toBe('');
  });

  it('declares its provenance', () => {
    const line = report.split('\n').find((l) => l.startsWith('> Provenance:'));
    expect(line, 'a line beginning "> Provenance:"').toBeDefined();
    expect(line).toMatch(/fresh capture|written from the design document/);
  });

  it('records the five fields for every capture', () => {
    const section = report.split('## Captures')[1] ?? '';
    for (const field of ['Target', 'Command', 'Evidence', 'Findings', 'Limitations']) {
      expect(section).toContain(field);
    }
  });

  it('cites only evidence files that exist', () => {
    for (const match of report.matchAll(/docs\/evidence\/rea\/[A-Za-z0-9_.-]+/g)) {
      expect(existsSync(match[0]), match[0]).toBe(true);
    }
  });
});
