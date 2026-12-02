# Phase 7 Wave 1 — Proof Artifacts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Produce the three artifacts that make this project checkable by a stranger — the feature matrix, the screenshots, and the reverse-engineering report — without touching application code.

**Architecture:** Two new markdown documents and one new Playwright config. Each artifact is guarded by a Vitest test that parses it, so the documents cannot silently drift into the wrong shape. The screenshot run reuses the E2E web servers through a separate Playwright config and is excluded from `npm run test:e2e` by its own `testDir`.

**Tech Stack:** TypeScript, Vitest, Playwright 1.65, Node 24.

**Spec:** `docs/superpowers/specs/2026-12-02-phase-7-polish-and-proof-design.md` — read §7.1, §7.2, §7.5, §7.7, §9, §10.

## Global Constraints

- Gate before every commit: `npm run typecheck && npm run lint && npm test && npm run build`, all exit 0.
- No new runtime dependency. No new dev dependency in this wave.
- No change to any file under `src/`. If a task seems to need one, stop and report.
- `main` is never modified. Work on `issue/<n>-*`.
- Matrix statuses are exactly: `Implemented`, `Partial`, `Simulated`, `Out of scope`.
- Screenshots are 1440×900, full page, demo seed, committed under `docs/evidence/screenshots/`.
- Byte-identical screenshots are not required; seeded timestamps differ per run.

## Review Focus

1. **A `Where` path that does not exist.** A reader follows the citation and finds nothing, which is worse than no citation. Task 1 asserts every `Where` resolves to a real file.
2. **Screenshots silently capturing an error page.** A blank PNG passes any "file exists" check. Task 4 asserts no visible error text before each capture and a minimum file size.
3. **The screenshot spec leaking into CI.** Every CI run would rewrite eight binaries. Task 4 asserts `npm run test:e2e --list` does not include it.
4. **An REA report implying evidence it does not have.** Task 5 requires an explicit provenance line, asserted by test.
5. **A flattering matrix.** Marking a Partial feature Implemented is not mechanically detectable; it is the first thing the reviewer should check.

---

### Task 1: Matrix checker and the first four groups

**Files:**
- Create: `docs/FEATURE_MATRIX.md`
- Test: `tests/unit/feature-matrix.test.ts`

**Interfaces:**
- Produces: the table format every later matrix task appends to — `| Feature | Status | Where | Limitation |`, group headings as `## <title>`, and `REQUIRED_GROUPS` in the test, which Tasks 2 and 3 extend.

- [ ] **Step 1: Write the failing test**

```ts
import { readFileSync, existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const REQUIRED_GROUPS = [
  'Lifecycle and work items',
  'Agents, models, and harnesses',
  'Factory skills',
  'Automations and intake',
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
    expect(rows?.length ?? 0).toBeGreaterThan(0);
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/unit/feature-matrix.test.ts`
Expected: FAIL — `exists` fails because the file is missing.

- [ ] **Step 3: Create `docs/FEATURE_MATRIX.md`**

Header: a paragraph saying this maps §25 of the master design to what this repository actually does, and the four status definitions copied from §25 verbatim:

- **Implemented** — working in the app, with tests.
- **Partial** — modeled/visible but simplified, with the limitation stated.
- **Simulated** — behavior present with local/mock transport; real credentials optional.
- **Out of scope** — intentionally excluded, with rationale.

Then the four group headings from `REQUIRED_GROUPS`, each with a table. Cover at minimum, one row each:

| Group | Rows to include |
|---|---|
| Lifecycle and work items | work item stages and transitions, foreman policy, human gates, checkpoints, handoff, completion, inbox/attention |
| Agents, models, and harnesses | default agents, custom agents, model routers, demo harness, live harnesses (Partial — no live run executed), agent authentication |
| Factory skills | factory-wide skills, agent-scoped skills |
| Automations and intake | automations, event filters, schedules, custom webhooks, follow-up routing, provider adapters (Simulated) |

Every `Where` cell is a real path in this repository, optionally with `:line` — e.g. `src/core/lifecycle.ts:42`. Verify each one exists before committing; the test does this too.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/unit/feature-matrix.test.ts`
Expected: PASS.

- [ ] **Step 5: Run the gate and commit**

```bash
npm run typecheck && npm run lint && npm test && npm run build
git add docs/FEATURE_MATRIX.md tests/unit/feature-matrix.test.ts
git commit -m "docs: feature matrix, first four groups, with a shape test"
```

---

### Task 2: Matrix groups five to nine

**Files:**
- Modify: `docs/FEATURE_MATRIX.md`
- Modify: `tests/unit/feature-matrix.test.ts` (`REQUIRED_GROUPS` only)

**Interfaces:**
- Consumes: the table format and `REQUIRED_GROUPS` from Task 1.

- [ ] **Step 1: Extend `REQUIRED_GROUPS` in the test**

Add, in this order:

```ts
  'Definitions as code',
  'Permissions',
  'Infrastructure, MCP, and secrets',
  'Code forges',
  'Integrations',
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/unit/feature-matrix.test.ts`
Expected: FAIL — five missing groups.

- [ ] **Step 3: Add the five groups to `docs/FEATURE_MATRIX.md`**

| Group | Rows to include |
|---|---|
| Definitions as code | validate, import, export, schema validation against `v1alpha1`, modes (Partial — no v1 routes), PR checks |
| Permissions | the three roles, factory access overrides, RBAC precedence, `join_team` (Partial — no invite flow) |
| Infrastructure, MCP, and secrets | runners, environments, MCP servers (Partial — stateless HTTP), secrets encryption, network policies (Out of scope) |
| Code forges | GitHub (Simulated), GitLab/Azure DevOps/other (Out of scope) |
| Integrations | Slack, Teams, Linear, Jira (Simulated), integration permissions |

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/unit/feature-matrix.test.ts`
Expected: PASS.

- [ ] **Step 5: Run the gate and commit**

```bash
npm run typecheck && npm run lint && npm test && npm run build
git add docs/FEATURE_MATRIX.md tests/unit/feature-matrix.test.ts
git commit -m "docs: feature matrix, definitions through integrations"
```

---

### Task 3: Matrix groups ten to thirteen, plus the out-of-scope rows

**Files:**
- Modify: `docs/FEATURE_MATRIX.md`
- Modify: `tests/unit/feature-matrix.test.ts` (`REQUIRED_GROUPS` only)

**Interfaces:**
- Consumes: as Task 2.

- [ ] **Step 1: Extend `REQUIRED_GROUPS` to its final thirteen entries**

Add:

```ts
  'Measurement',
  'Verification',
  'Developer surface',
  'UI pages',
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/unit/feature-matrix.test.ts`
Expected: FAIL — four missing groups.

- [ ] **Step 3: Add the four groups and the §26 out-of-scope group**

| Group | Rows to include |
|---|---|
| Measurement | dashboard metrics, scorers, benchmarks (Partial — `/api/app` only, no v1 route), self-improvement proposals, cycles |
| Verification | `VERIFY` agents, local verification evidence, Computer Use (Out of scope) |
| Developer surface | REST API, OpenAPI document, API keys, Factory MCP (Partial — stateless), CLI, TypeScript SDK, Python SDK, webhooks |
| UI pages | home, inbox, dashboard, work items, runs, factory definition, settings, automations, benchmarks |
| Out of scope (design §26) | networking policies, cloud-provider federation, managed self-hosted workers, managed Computer Use, egress ranges, identities, artifact download endpoints — each with the reason from §26 |

The final `REQUIRED_GROUPS` has thirteen entries and `Out of scope (design §26)` is a fourteenth heading in the document; add it to `REQUIRED_GROUPS` too so its rows are checked.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/unit/feature-matrix.test.ts`
Expected: PASS, and the matrix now has at least one row for every §25 group plus the seven §26 items.

- [ ] **Step 5: Run the gate and commit**

```bash
npm run typecheck && npm run lint && npm test && npm run build
git add docs/FEATURE_MATRIX.md tests/unit/feature-matrix.test.ts
git commit -m "docs: feature matrix complete, with the design's out-of-scope rows"
```

---

### Task 4: Screenshot capture

**Files:**
- Create: `playwright.screenshots.config.ts`
- Create: `tests/screenshots/capture.spec.ts`
- Create: `docs/evidence/screenshots/*.png` (eight, generated)
- Modify: `package.json` (one script)

**Interfaces:**
- Produces: `npm run screenshots`, which writes the eight PNGs the phase record cites.

- [ ] **Step 1: Create the config**

```ts
import { defineConfig } from '@playwright/test';
import base from './playwright.config';

export default defineConfig({
  ...base,
  testDir: 'tests/screenshots',
  outputDir: 'test-results/screenshots',
  reporter: [['list']],
});
```

`base.testDir` is `tests/e2e`, so `npm run test:e2e` does not pick these up. Do not add them to `tests/e2e`.

- [ ] **Step 2: Write the capture spec**

One test, one browser context, eight captures. Log in with the demo account button (`page.getByRole('button', { name: /Ada Lovelace/ })`), then for each of:

| File | Route |
|---|---|
| `login.png` | `/login` (captured before logging in) |
| `home.png` | `/` |
| `dashboard.png` | `/factories/demo-payments` |
| `agents.png` | `/factories/demo-payments/agents` |
| `work-item.png` | `/work-items/wi_demo_1` |
| `runs.png` | `/runs/<runUid>` |
| `automations.png` | `/factories/demo-payments/automations` |
| `benchmarks.png` | `/factories/demo-payments/benchmarks` |

`runUid` is not stable across seeds — seeded runs get a random `uuid()`. Read it at capture time:

```ts
const detail = await page.request.get('/api/app/work-items/wi_demo_1');
const { runs } = await detail.json();
const runUid: string = runs[0].uid;
```

Before each capture, assert the page is not an error state, then screenshot to
`docs/evidence/screenshots/<name>.png` with `fullPage: true` at a 1440×900 viewport, and assert the
written file is larger than 20 000 bytes.

- [ ] **Step 3: Add the script**

```json
"screenshots": "playwright test --config=playwright.screenshots.config.ts"
```

- [ ] **Step 4: Run it**

Run: `npm run screenshots`
Expected: `8 passed`. Confirm `ls -l docs/evidence/screenshots/*.png` lists eight files, each over 20 KB, and that `git status` shows them as untracked rather than ignored (if `.gitignore` covers `docs/evidence`, narrow the rule — do not force-add).

- [ ] **Step 5: Prove they are excluded from E2E**

Run: `npx playwright test --config=playwright.screenshots.config.ts --list | grep -c capture` and `npm run test:e2e -- --list | grep -c capture`
Expected: `8` from the first, `0` from the second.

- [ ] **Step 6: Run the gate and commit**

```bash
npm run typecheck && npm run lint && npm test && npm run build
git add playwright.screenshots.config.ts tests/screenshots/capture.spec.ts package.json docs/evidence/screenshots
git commit -m "docs: capture the eight delivery screenshots from a scripted run"
```

---

### Task 5: The reverse-engineering report

**Files:**
- Create: `docs/REA_ANALYSIS.md`
- Create: `docs/evidence/rea/*.json` (only if a capture actually runs)
- Test: `tests/unit/rea-report.test.ts`

**Interfaces:**
- Consumes: nothing from earlier tasks.
- Produces: the report `docs/PHASE_7_ACCEPTANCE.md` will cite.

- [ ] **Step 1: Write the failing test**

```ts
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/unit/rea-report.test.ts`
Expected: FAIL — file missing.

- [ ] **Step 3: Attempt a bounded capture**

Install REA (`npm i -g rea-agents`) and capture the factory-related pages of `docs.warp.dev`, running the analyzers named in the master design §2.2. Save each analyzer's JSON under `docs/evidence/rea/`.

If the install or a capture fails, do **not** fabricate output and do **not** invent file names. Skip to Step 4 and write the fallback report.

- [ ] **Step 4: Write the report**

Sections: Method (what was run and how), Captures (a table or list with Target, Command, Evidence, Findings, Limitations per capture), Findings (what the design took from the analysis), Limitations (what the analysis could not establish).

The first blockquote is the provenance line, exactly one of:

```
> Provenance: fresh capture on 2026-12-02, evidence under docs/evidence/rea/.
```
```
> Provenance: written from the design document without fresh capture; the original evidence was lost.
```

The second form is not a failure — it is the honest form. It must be used if no capture ran.

- [ ] **Step 5: Run test to verify it passes**

Run: `npx vitest run tests/unit/rea-report.test.ts`
Expected: PASS.

- [ ] **Step 6: Run the gate and commit**

```bash
npm run typecheck && npm run lint && npm test && npm run build
git add docs/REA_ANALYSIS.md docs/evidence/rea tests/unit/rea-report.test.ts
git commit -m "docs: reverse-engineering report with per-capture provenance"
```

---

## Wave 1 done when

- `docs/FEATURE_MATRIX.md` passes its test with thirteen groups plus the §26 rows.
- Eight PNGs exist under `docs/evidence/screenshots/` and `npm run screenshots` recreates them.
- `docs/REA_ANALYSIS.md` passes its test with an explicit provenance line.
- Gate green: typecheck, lint, tests, build, E2E.
- One PR against `main`, no merge.
