# Phase 7 — Polish and Proof

Design for the final delivery phase. Written 2026-12-02 against `main` at `b740a14`, revised after a
builder check.

## 1. Intent

Phases 1–6 built the factory. Phase 7 makes it **checkable by someone who was not here**: a stranger
can read a matrix that maps every documented Warp feature to what this project actually does, look
at screenshots of the running app, read the evidence behind the design decisions, and use the
product at more than one window size.

The master design already defines this phase — §22.7 "Polish + proof", §24's acceptance checklist,
§25 Appendix A — so this document does not re-invent scope. It narrows that scope into something
plannable, records the decisions the master design left open, and states what is deliberately not
being done.

**Phase 7 adds no product features.** Anything that would add a route, a page, or a behaviour is out.
Fixing the defect in §7.6 is a repair, not a feature.

## 2. Goals

1. `docs/FEATURE_MATRIX.md` exists and covers every feature group in §25, each row carrying a status,
   a place in the code, and — for anything not Implemented — a stated reason.
2. The reverse-engineering evidence owed since Phase 0 exists as `docs/REA_ANALYSIS.md`, recording
   per capture the target, the command, the evidence file, the findings, and the limitations (§2.2).
3. Eight screenshots of the running app exist, and one documented command regenerates them.
4. The core loop is usable at 390 px wide, and reports no serious accessibility violations under
   automated testing, with the rule set stated.
5. Every demo factory shows a comparable series in the window the dashboard actually requests, on a
   fresh clone — today `demo-web` shows one run where `demo-payments` shows 24 (§7.6).
6. `README.md` describes the delivered product, links the matrix and the screenshots, and no longer
   reads as a phase-by-phase build log.
7. `docs/PHASE_7_ACCEPTANCE.md` ticks §24's checklist with measured evidence for every line.

## 3. Non-goals

- Closing the Partial items. They are **documented**, not fixed — see §5.
- Full-app WCAG 2.1 AA conformance. The core loop only, with the rest listed as known gaps.
- Any new route, page, endpoint, or harness.
- macOS or Windows execution; the master design rules these out.
- Re-running the Phase 6 gate as a research exercise. It is run once at the end of each wave.

## 4. Anti-goals

Each of these would make the phase a failure even if every checkbox ticked:

- **A matrix that flatters.** If every row says Implemented, the document is worthless. Rows that
  are Partial must say what is missing in a sentence a user would recognise.
- **Screenshots that need a human.** If the only way to refresh them is by hand, they will be stale
  within a month.
- **An accessibility pass that changes the design.** Fixing contrast by re-theming the app is out of
  scope; fixing contrast by changing a token value is in.
- **A responsive pass that only shrinks.** Hiding content at 390 px is not a pass. Either the
  content is reachable or it is documented as unreachable.

## 5. The decision this phase turns on

The feature matrix must mark real things Partial, because they are:

| Item | State | Why it stays |
|---|---|---|
| Benchmarks | Partial | Launch and results work; no `/api/v1` route, only `/api/app` |
| Definitions | Partial | Validate/import/export work via `/api/app`; no v1 routes |
| Factory MCP | Partial | All 20 tools; HTTP transport is stateless, no session affinity |
| `join_team` | Partial | Any authenticated caller joins any team as VIEWER; no invite flow |
| Live harnesses | Partial | Configured and selectable; no live run has been executed |

**They are documented, not closed.** §25 asks for a matrix with reasons; a row reading "Benchmarks:
Partial — launch and results work through `/api/app`; no v1 route" is the artifact the master design
asked for. Fixing them is Phase 8 material, if there is one. This decision was taken on 2026-12-02
and is the reason this phase is proof-and-polish rather than a feature phase.

§26 also names rows that must appear as **Out of scope** with their reason: networking policies,
cloud-provider federation, managed self-hosted workers, managed Computer Use, egress ranges,
identities, and artifact download endpoints. These are required rows, not optional ones — a matrix
without them is the flattering matrix §4 forbids.

## 6. Approaches considered

**A. One phase, one PR.** All deliverables in a single branch. Rejected: the diff spans documentation,
CI-adjacent test code, CSS, and eight binary files. Nothing in it could be reviewed with attention,
and a single failure would block the lot.

**B. Three waves ordered by risk.** *(chosen)*

| Wave | Contents | Risk |
|---|---|---|
| W1 | Feature matrix, REA report, screenshots, the script that produces them | Documentation and a new script; cannot break the app |
| W2 | Responsive pass and accessibility pass on the core loop | The only wave that touches UI code and CSS |
| W3 | Seed history and the empty-chart repair, README, `docs/PHASE_7_ACCEPTANCE.md`, checklist ticked | Small, mechanical, but touches the seed |

W1 first is deliberate: it produces the evidence that W2 and W3 will be judged against, and it
cannot regress the product while doing so. W2 is isolated because it is the only wave that can break
something a user sees.

**C. One PR per deliverable.** Rejected: eight PRs, each too small to review on its own, with
constant rebasing as they touch the same docs.

## 7. Decisions taken

Stated as my calls, with the reason, so they can be overruled cheaply.

**7.1 Screenshots are committed, not generated on demand.** Eight PNGs under
`docs/evidence/screenshots/`, 1440×900, against the E2E database, captured by `npm run screenshots`.
Committed because a reader on GitHub should see them without running anything, and because
"regenerate to view" is not evidence. Cost: a few MB in history, once.

The eight, with their routes: `login` `/login`, `home` `/`, `dashboard` `/factories/:uid` (there is
no `/dashboard` route), `agents` `/factories/:uid/agents`, `work-item` `/work-items/:uid`, `runs`
`/runs/:uid`, `automations` `/factories/:uid/automations`, `benchmarks` `/factories/:uid/benchmarks`.

**7.2 The screenshot run is a Playwright config of its own, not a new runner.** `webServer` belongs
to the test runner, so a standalone script cannot reuse it. `playwright.screenshots.config.ts` will
reuse the E2E server setup, point `testDir` at `tests/screenshots`, and be excluded from
`npm run test:e2e` — otherwise every CI run rewrites eight binaries. Regeneration is checked by
running it and confirming eight files of non-trivial size exist; byte-identical output is **not**
required, because seeded timestamps differ between runs.

**7.3 Accessibility is scoped to the core loop, and the rule set is named.** Five pages — login,
home, work item, run, dashboard — must report **zero serious or critical** violations from
`@axe-core/playwright` running with tags `wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa` (best-practice
rules are excluded; they are advisory and would make the gate churn). The rest of the app is audited
and the gaps listed in `docs/PHASE_7_ACCEPTANCE.md`; it is not fixed. "Make it accessible" is
unreviewable; "zero serious/critical axe violations on five named pages under those four tags" is a
test.

**7.4 Responsive targets three widths, and the audit comes before the fix.** 1440, 834, 390. The
shell already has a mobile drawer and `lg:` breakpoints, but the header keeps the title, search, the
primary action and the user menu visible at 390 px with no `sm:` hiding on the primary action
(`src/web/components/AppShell.tsx:77-118`), so expect structural change, not token tweaks. The plan
begins with a written audit of what actually breaks at 390 px, because guessing which tables
overflow is how a responsive pass fixes the wrong three pages.

**7.5 The matrix has four statuses, not three.** §25 defines Implemented, Partial, **Simulated**, and
Out of scope. Simulated matters: webhooks, integrations, and live harnesses run on local transport
with real credentials optional, and calling them "Partial" would understate what works.

**7.6 The uneven-chart defect, found while writing this document.** The metrics route defaults to a
trailing 30 days (`src/server/routes/metrics.ts:24`) and the dashboard passes no range
(`src/web/routes/Factory.tsx:116-119`). The seed spreads its run history across six sequential
15-day blocks, one work item each (`src/core/seed.ts:901-943`), so each factory's share of the
default window depends on where its block happens to fall.

Measured on a fresh seed against the default window (2026-11-03 → 2026-12-02): **demo-payments 24
runs, demo-docs 15, demo-web 1.** `demo-web`'s block starts at day 45 and ends at day 30
(`:925-930`), so almost none of its history lands inside the window the dashboard asks for, and its
charts are a single point next to the other two factories' full series. The existing seed test only
checks payments over 90 days (`tests/unit/seed.test.ts:388-391`), which is why this passed.

The work is not "add more history". It is: every demo factory has runs inside the window the UI
requests, aggregate history still spans 90 days, and a test asserts per-factory coverage rather than
one factory's total. §19.5's enumerated seed contents — scored runs, the benchmark suite with two
completed runs and three configurations, the open self-improvement PR, the `by-task` router, the
local-verification run with screenshots — stay as they are and are re-verified, not replaced.

**7.7 The REA report is a bounded re-capture, with a stated fallback.** Network access to
`docs.warp.dev` works from this environment (verified 2026-12-02, HTTP 200) and REA installs from
npm, but REA is not currently installed and the original evidence is gone — the analyzer JSONs died
in `/tmp`, and the archived session transcript that recorded them is no longer on this host.
So: install REA, capture the factory-related documentation pages only, run the analyzers, store the
JSON under `docs/evidence/rea/`, and write `docs/REA_ANALYSIS.md` recording per capture the target,
command, evidence file, findings, and limitations. If REA cannot be installed, the report is written
from §2 of the master design and **says so in its first paragraph**. It must never imply fresh
evidence it does not have.

## 8. Constraints

- The gate is unchanged: `typecheck`, `lint`, `npm test`, `build`, plus E2E and the Python suite.
  Every wave ends with all six green.
- `main` is never modified by an agent; work happens on `issue/<n>-*` or `fix/*` branches, one PR per
  wave.
- No new runtime dependency. `@axe-core/playwright` is a dev dependency and is the only addition.
- The binary screenshots are the only non-text files added to the repository in this phase.
- `docs/PHASE_7_ACCEPTANCE.md` is the phase record, in the style of phases 1–6.

## 9. Left to the builder

- The exact row list for the matrix. §25's thirteen groups are the spine; how far to split each is a
  judgement call, with the constraint that a reader can find each row's code.
- Which specific CSS and components need the responsive fix, after the audit.
- The screenshot script's login and navigation steps.
- Whether the REA capture runs in one pass or a few, and which pages fall inside "factory-related".
- How the matrix's own shape is enforced — a script over a table, or a checklist in review.

## 10. Acceptance criteria

Phase 7 is done when all of these are true, measured, not asserted:

1. `docs/FEATURE_MATRIX.md` has at least one row for each of §25's thirteen groups, plus every §26
   out-of-scope item; every row has a status, a code location of the form `path:line` or `path`, and
   — unless the status is Implemented — a non-empty limitation sentence.
2. `docs/REA_ANALYSIS.md` records target, command, evidence file, findings, and limitations for each
   capture; every evidence path it cites exists under `docs/evidence/rea/`; or its first paragraph
   states it was written from the design document without fresh capture.
3. Eight PNGs exist under `docs/evidence/screenshots/`, named for the eight routes in §7.1, and
   `npm run screenshots` recreates all eight.
4. `@axe-core/playwright` with tags `wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa` reports zero serious
   and critical violations on the five core pages.
5. No horizontal scrolling at 390 px on the five core pages, and the navigation is reachable there.
6. For each demo factory, the metrics response the dashboard requests (no explicit range) returns a
   run count within the same order of magnitude as its siblings — asserted per factory by a test,
   not by a single factory's 90-day total.
7. `README.md` links the matrix, the screenshots, and `docs/PHASE_7_ACCEPTANCE.md`.
8. Every line of §24's checklist is ticked in `docs/PHASE_7_ACCEPTANCE.md` with the evidence that
   supports it, or marked not-done with the reason.
9. Gate green on the final `main`: typecheck, lint, tests, build, E2E, Python.
