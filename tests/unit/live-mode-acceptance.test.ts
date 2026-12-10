import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const path = 'docs/LIVE_MODE_ACCEPTANCE.md';
const record = existsSync(path) ? readFileSync(path, 'utf8') : '';

/** Committed repository roots the guard checks. */
const PATH_ROOTS = ['src', 'tests', 'docs', 'fixtures', 'schemas', 'sdk', 'scripts', '.github'];

const PATH_PATTERN = new RegExp(
  `(?<![/\\w])(?:${PATH_ROOTS.map((root) => root.replace('.', '\\.')).join('|')})/[A-Za-z0-9_./-]+`,
  'g',
);

const CREDENTIAL_PATTERNS = [
  /gh[pousr]_[A-Za-z0-9]{20,}/,
  /github_pat_[A-Za-z0-9_]{20,}/,
  /xox[baprs]-[A-Za-z0-9-]{10,}/,
  /sk-[A-Za-z0-9_-]{20,}/,
];

/** Repository-relative paths the record cites, in prose or in backticks. */
function citedPaths(markdown: string): string[] {
  return [...markdown.matchAll(PATH_PATTERN)].map((match) => match[0].replace(/[.,;:]+$/, ''));
}

describe('docs/LIVE_MODE_ACCEPTANCE.md', () => {
  it('exists', () => {
    expect(record).not.toBe('');
  });

  it('covers every claim the issue asks the record to settle', () => {
    for (const section of [
      '## Recorded runs per live harness',
      '## Judge',
      '## Outbound',
      '## Forge pull requests',
      '## Gates',
    ]) {
      expect(record, section).toContain(section);
    }
  });

  it('names every live harness and both outbox statuses', () => {
    for (const harness of ['openai', 'anthropic', 'openhands', 'claude-code', 'codex']) {
      expect(record, harness).toContain(`\`${harness}\``);
    }
    expect(record).toContain('`SENT`');
    expect(record).toContain('`FAILED`');
    expect(record).toContain('`OPENAI_API_KEY`');
  });

  it('keeps the measured outbox ids and the redacted failure', () => {
    const ids = [...record.matchAll(/obx_[0-9A-Z]{26}/g)].map((match) => match[0]);
    expect(ids).toContain('obx_01M9BA7VC9QJY085BZYWMGY7BC');
    expect(ids).toContain('obx_01M9BA7W7BFJC2J04RPRRJG89T');
    expect(record).toContain('GitHub rejected the comment with status 404: Not Found');
    expect(record).toContain('issuecomment-7524723889');
  });

  it('states every gate command it claims to have measured', () => {
    for (const command of [
      'npm run typecheck',
      'npm run lint',
      'npm test',
      'npm run build',
      'npm run test:e2e',
    ]) {
      expect(record, command).toContain(command);
    }
  });

  it('does not leave a placeholder where a measurement belongs', () => {
    expect(record.replaceAll('pm-pilot-todo', '')).not.toMatch(/\b(?:pending|tbd|todo)\b/i);
  });

  it('cites only repository paths that exist', () => {
    const paths = [...new Set(citedPaths(record))];
    expect(paths.length).toBeGreaterThan(0);
    for (const cited of paths) {
      expect(existsSync(cited), cited).toBe(true);
    }
  });

  it('contains no known provider credential format', () => {
    for (const pattern of CREDENTIAL_PATTERNS) {
      expect(record, String(pattern)).not.toMatch(pattern);
    }
  });

  it('recognises the credential formats the guard claims to reject', () => {
    for (const sample of [
      'sk-proj-abcdefghijklmnopqrstuvwxyz012345',
      'sk-ant-api03-abcdefghijklmnopqrstuvwxyz012345',
      'ghp_abcdefghijklmnopqrstuvwxyz012345',
      'xoxb-123456789012-abcdefghijkl',
    ]) {
      expect(
        CREDENTIAL_PATTERNS.some((pattern) => pattern.test(sample)),
        sample,
      ).toBe(true);
    }
  });
});
