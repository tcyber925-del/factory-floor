import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const dir = 'docs/evidence/f2-security';
const read = (name: string): string =>
  existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8') : '';

const record = read('README.md');
const suites = read('focused-suites.txt');
const scan = read('persisted-secret-scan.txt');
const manifestText = read('persisted-secret-scan.json');
const manifest = manifestText ? JSON.parse(manifestText) : {};

const evidenceFiles = ['README.md', 'focused-suites.txt', 'persisted-secret-scan.txt', 'persisted-secret-scan.json'];

describe('docs/evidence/f2-security', () => {
  it('exists with a record, the captured suite output, and the scan', () => {
    for (const file of evidenceFiles) {
      expect(existsSync(join(dir, file)), `${dir}/${file}`).toBe(true);
    }
    expect(record.length).toBeGreaterThan(1000);
  });

  it('covers every required F2 evidence area', () => {
    for (const area of [
      'Human-only spec approval',
      'Human-only PR merge',
      'Workspace and path boundaries',
      'Command boundaries',
      'Hostile repository content',
      'Secret redaction in process',
      'Secret redaction in persisted outputs',
      'Failure consistency',
      'Restart consistency',
      'Webhook verification and deduplication',
      'Outbound allowlist',
    ]) {
      expect(record, `missing area: ${area}`).toContain(`| ${area} |`);
    }
  });

  it('records the tested SHA, the procedure, the result, and the limits for each area', () => {
    expect(record).toMatch(/\| Factory Floor \| `[0-9a-f]{40}`/);
    for (const field of [
      '| Invariant checked | Procedure | Observed result | Evidence | What it does not prove |',
      '## Isolation limits stated precisely',
      '## Exit-gate assessment',
      '## Reviewer',
    ]) {
      expect(record, `missing: ${field}`).toContain(field);
    }
    expect(record).toMatch(/`bwrap` is not installed/);
  });

  it('cites only links that resolve', () => {
    const links = [...record.matchAll(/\]\(([^)\s]+)\)/g)].map((match) => match[1]!);
    expect(links.length).toBeGreaterThan(0);
    const relative = links.filter((target) => !/^https?:/.test(target));
    expect(relative.length).toBeGreaterThanOrEqual(3);
    for (const target of relative) {
      const pathPart = target.split('#')[0]!;
      expect(pathPart, `empty link target: ${target}`).not.toBe('');
      expect(existsSync(resolve(dir, pathPart)), `cited but missing: ${target}`).toBe(true);
    }
  });

  it('captures five passing focused-suite runs', () => {
    expect(suites.match(/^=== npx vitest run /gm) ?? []).toHaveLength(5);
    const totals = suites.match(/^ {6}Tests {2}.+$/gm) ?? [];
    expect(totals).toHaveLength(5);
    for (const line of totals) expect(line).toMatch(/passed \(\d+\)$/);
    expect(suites).not.toMatch(/\bFAIL\b|failed \(\d+\)/);
  });

  it('records a clean persisted-output scan and keeps the sentinel out of the repository', () => {
    expect(manifest.kind).toBe('f2-persisted-output-secret-scan');
    expect(manifest.factory_floor_sha).toMatch(/^[0-9a-f]{40}$/);
    expect(manifest.sentinel.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(manifest.persisted_files_enumerated).toBeGreaterThan(0);
    expect(manifest.started_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    expect(manifest.completed_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    expect(manifest.stored_secret_row.ciphertext_base64_chars).toBe(40);
    expect(manifest.stored_secret_row.ciphertext_bytes).toBe(29);
    expect(manifest.sentinel_matches_in_persisted_outputs).toBe(0);
    expect(manifest.sentinel_matches_in_tracked_files).toBe(0);
    expect(manifest.sqlite_integrity_check).toBe('ok');
    expect(scan).toContain('--- sentinel occurrences in persisted files ---');
    expect(scan).toMatch(/--- sentinel occurrences in persisted files ---\nnone/);
    // The sentinel shape is recorded, but never an instance of it.
    expect(`${record}${suites}${scan}${manifestText}`).not.toMatch(/f2sentinel\d+donotleak/);
  });

  it('agrees on the tested SHA and the file count across every artifact', () => {
    const sha = manifest.factory_floor_sha as string;
    for (const [name, text] of [
      ['README.md', record],
      ['focused-suites.txt', suites],
      ['persisted-secret-scan.txt', scan],
    ] as const) {
      expect(text, `${name} does not name the tested SHA`).toContain(sha);
    }
    const listed = (scan.match(/^<scan>\//gm) ?? []).length;
    expect(listed).toBe(manifest.persisted_files_enumerated);
  });

  it('discloses the plan step 3 scope gap and the independent-review gap', () => {
    expect(record).toContain('does not test the other two');
    expect(record).toContain('inspection result, not a fixture');
    expect(record).toMatch(/review persisted test outputs\s+and audit records independently[\s\S]*not met/);
  });

  it('keeps the transcript and the manifest in agreement', () => {
    const sha = /sentinel sha256: ([0-9a-f]{64})/.exec(scan)?.[1];
    const started = /started at: (\S+)/.exec(scan)?.[1];
    const completed = /completed at: (\S+)/.exec(scan)?.[1];
    expect(sha).toBe(manifest.sentinel.sha256);
    expect(started).toBe(manifest.started_at);
    expect(completed).toBe(manifest.completed_at);
    expect(scan).toContain('ciphertext_base64_chars: 40');
    expect(scan).toContain('ciphertext_bytes: 29');
    for (const section of [
      '--- sentinel occurrences in persisted files ---',
      '--- sentinel occurrences in server.log ---',
      '--- sentinel occurrences in tracked files (git grep over the checkout) ---',
    ]) {
      expect(scan, `missing clean section: ${section}`).toContain(`${section}\nnone`);
    }
    expect(scan).toContain('--- sqlite integrity ---\nok');
  });

  it('leaves the criteria statuses and the reviewer honest', () => {
    for (const criterion of ['PR-04', 'PR-05', 'PR-06', 'PR-07', 'PR-08']) {
      expect(record, `missing criterion: ${criterion}`).toContain(criterion);
    }
    expect(record).toContain('PR-04 stays **Partial**');
    expect(record).toContain('Unassigned');
    expect(record).not.toMatch(/PR-0[4-8][^\n]*\*\*Verified\*\*/);
  });

  it('is linked from the release evidence matrix', () => {
    const matrix = readFileSync('docs/PRIVATE_RELEASE_EVIDENCE.md', 'utf8');
    expect(matrix).toContain('evidence/f2-security/README.md');
    expect(matrix).toContain('## F2 — Security, authorization, and failure behavior');
    for (const file of ['focused-suites.txt', 'persisted-secret-scan.txt', 'persisted-secret-scan.json']) {
      expect(existsSync(join('docs', 'evidence', 'f2-security', file))).toBe(true);
      expect(matrix).toContain(`evidence/f2-security/${file}`);
    }
  });
});
