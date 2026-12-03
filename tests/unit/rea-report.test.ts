import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const report = existsSync('docs/REA_ANALYSIS.md') ? readFileSync('docs/REA_ANALYSIS.md', 'utf8') : '';
const evidenceDir = 'docs/evidence/rea';
const captureBlocks = report.split(/^### Capture\b/m).slice(1);
const evidenceFiles = existsSync(evidenceDir)
  ? readdirSync(evidenceDir).filter((file) => file.endsWith('.json'))
  : [];

type CaptureSummary = {
  evidence_id: string;
  provider: { id: string };
  predicate_type: string;
  capture: {
    url: string;
    raw_bundle: { sha256: string };
    dom: {
      sha256: string;
      element_count: number;
      heading_count: number;
      script_element_count: number;
      svg_count: number;
      anchor_count: number;
    };
    anchor_hrefs: string[];
    link_targets: string[];
  };
};

function collectStrings(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') {
    out.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out);
  } else if (value && typeof value === 'object') {
    for (const item of Object.values(value)) collectStrings(item, out);
  }
  return out;
}

describe('docs/REA_ANALYSIS.md', () => {
  it('exists', () => {
    expect(report).not.toBe('');
  });

  it('declares its provenance as the first blockquote', () => {
    const firstQuote = report.split('\n').find((line) => line.trimStart().startsWith('>'));
    expect(firstQuote, 'the first blockquote in the report').toBe(
      '> Provenance: fresh capture on 2026-12-02, evidence under docs/evidence/rea/.',
    );
    expect(report).not.toMatch(/written from the design document/);
  });

  it('records all five fields in every capture block', () => {
    expect(captureBlocks.length).toBeGreaterThanOrEqual(10);
    for (const [index, block] of captureBlocks.entries()) {
      for (const field of ['Target', 'Command', 'Evidence', 'Findings', 'Limitations']) {
        expect(block, `capture ${index + 1} is missing **${field}:**`).toContain(`**${field}:**`);
      }
    }
  });

  it('cites at least one existing evidence file in every capture block', () => {
    for (const [index, block] of captureBlocks.entries()) {
      const evidenceLine = block.split('\n').find((line) => line.includes('**Evidence:**')) ?? '';
      const paths = [...evidenceLine.matchAll(/docs\/evidence\/rea\/[A-Za-z0-9_.-]+/g)].map(
        (match) => match[0],
      );
      expect(paths.length, `capture ${index + 1} has no evidence path`).toBeGreaterThan(0);
      for (const path of paths) {
        expect(existsSync(path), `${path} cited by capture ${index + 1}`).toBe(true);
      }
    }
  });

  it('cites every committed evidence file', () => {
    expect(evidenceFiles.length).toBeGreaterThan(0);
    for (const file of evidenceFiles) {
      expect(report, `${file} is not cited`).toContain(`docs/evidence/rea/${file}`);
    }
  });

  it('keeps analyzer identity and structural facts in every capture summary', () => {
    const captureFiles = evidenceFiles.filter((file) => /^capture-.*\.json$/.test(file));
    expect(captureFiles.length).toBeGreaterThanOrEqual(4);
    for (const file of captureFiles) {
      const summary = JSON.parse(readFileSync(`${evidenceDir}/${file}`, 'utf8')) as CaptureSummary;
      expect(summary.evidence_id, file).toMatch(/^ev_[a-f0-9]+$/);
      expect(summary.provider.id, file).toBeTruthy();
      expect(summary.predicate_type, file).toBeTruthy();
      expect(summary.capture.url, file).toMatch(/^https:\/\/docs\.warp\.dev\//);
      expect(summary.capture.raw_bundle.sha256, file).toMatch(/^[a-f0-9]{64}$/);
      expect(summary.capture.dom.sha256, file).toMatch(/^[a-f0-9]{64}$/);
      for (const key of [
        'element_count',
        'heading_count',
        'script_element_count',
        'svg_count',
        'anchor_count',
      ] as const) {
        expect(typeof summary.capture.dom[key], `${file} ${key}`).toBe('number');
      }
      expect(Array.isArray(summary.capture.anchor_hrefs), file).toBe(true);
      expect(Array.isArray(summary.capture.link_targets), file).toBe(true);
    }
  });

  it('matches the factory-as-code heading count to the report', () => {
    const summary = JSON.parse(
      readFileSync(`${evidenceDir}/capture-factory-as-code.json`, 'utf8'),
    ) as CaptureSummary;
    expect(summary.capture.dom.heading_count).toBe(78);
    expect(report).toContain('78 `h1`–`h6`');
    expect(report).not.toContain('64 headings');
  });

  it('keeps raw page payloads out of the evidence files', () => {
    const forbidden = [
      /<svg\b/i,
      /<html\b/i,
      /<body\b/i,
      /<script\b/i,
      /<style\b/i,
      /@font-face/i,
      /font-family/i,
      /\.woff2?\b/i,
      /\.ttf\b/i,
      /\.otf\b/i,
      /data:image/i,
      /base64/i,
    ];
    for (const file of evidenceFiles) {
      const text = readFileSync(`${evidenceDir}/${file}`, 'utf8');
      for (const pattern of forbidden) {
        expect(text, `${file} contains ${pattern}`).not.toMatch(pattern);
      }
      for (const value of collectStrings(JSON.parse(text) as unknown)) {
        expect(value.length, `${file} contains a long raw string`).toBeLessThan(2000);
      }
    }
  });
});
