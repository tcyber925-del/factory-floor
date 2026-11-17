# Warp Software Factory — Phase 3 Orchestrator Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the Phase 3 orchestrator: the run queue and lifecycle, the deterministic demo harness (foreman, triage, spec, implement, review, verify), real local Git worktrees with branches/commits/diffs/tests, local pull-request records, the human gates (spec approval, questions, PR review, merge), attention items, run artifacts and evidence, and the run/attention UI — so a work item can move from TRIAGE to COMPLETE end to end.

**Architecture:** Phase 3 extends the Phase 2 Fastify + SQLite + React SPA. A third migration adds `runs`, `run_events`, `artifacts`, `pull_requests`, `spec_reviews`, `questions`, and `attention_items`, and gives `conversations.run_id` a foreign key. A single in-process worker polls the `runs` table every 500 ms, claims the oldest eligible `QUEUED` run inside a `BEGIN IMMEDIATE` transaction, and executes it through a `Harness` interface. The demo harness is deterministic and produces **real** Git branches, commits, diffs, and test output inside a per-run `git worktree` under `data/workspaces/<run-id>`; it never fabricates a diff. Every stage advances the work item through `transitionWorkItem`, which is the single writer of `stage`/`status`/`checkpoint` and is the only place human gates are enforced. Run progress is persisted as `run_events` with a per-run monotonic `seq` and fanned out over the existing SSE bus. Human gates (spec approval, question answers, PR review, merge) are API actions gated by the already-written but currently-dead `rbac.canApproveSpec` / `canMerge` helpers, which reject agent identities server-side. Phase 3 does not do automations, webhooks, scorers, benchmarks, or the developer API surface; those are Phases 4–6.

**Tech Stack:** Node 24, TypeScript (strict), Fastify 5, better-sqlite3, Drizzle ORM, Zod, React 19, Vite, Tailwind v4, TanStack Query, React Router, Radix primitives, Lucide, `react-markdown`, Vitest, Playwright. New runtime dependency: `simple-git` (MIT) for Git operations. No other new dependencies.

**Spec:** `docs/superpowers/specs/2026-11-11-warp-software-factory-clone-design.md` (sections 7, 8, 9, 10, 13, 22). Read §8 (lifecycle), §9 (orchestration/queue), and §10 (harness/execution) before starting.

## Scope

This plan implements **Phase 3 (Orchestrator)** from spec §22. Phase 3 owns:

- Migration `0003` and Drizzle models for `runs`, `run_events`, `artifacts`, `pull_requests`, `spec_reviews`, `questions`, and `attention_items`; plus the `conversations.run_id` foreign key.
- The work-item transition core: `transitionWorkItem`, `advanceStage`, checkpoint setters, revision counting, and cancellation — the single writer of lifecycle state.
- The run queue: enqueue, atomic claim, global (3) and per-factory (2) concurrency, one active stage-advancing run per work item, and stale-`INPROGRESS` recovery on startup.
- The `Harness` interface and the deterministic **demo** harness (foreman heuristic, triage, spec, implement, review, verify).
- Local Git execution: per-run worktrees, branch naming, commits, diffs, and `pull_requests` records. Merge is a human action that runs a real `git merge`.
- Run artifacts and evidence: findings, spec, diff, test output, review report, PR body, verification screenshots.
- Run/attention API routes and new SSE event types.
- The human gates wired to `canApproveSpec` / `canMerge`: `approve-spec`, `request-spec-changes`, `answer`, `merge`, `cancel`.
- UI: run detail with a live timeline, attention inbox, and the work-item action bar; replace the "Phase 3" placeholder copy in `WorkItem.tsx`.
- The demo seed extended so the 8 seeded work items are backed by real runs, events, artifacts, and PR records.

Phase 3 explicitly does **not** own:

- `automations`, `automation_schedules`, `webhooks`, `webhook_deliveries`, `outbox_messages` (Phase 4).
- `scorers`, `scorer_results`, `benchmarks`, `benchmark_runs`, `metrics_daily`, `self_improvement_proposals` (Phase 5).
- Live harnesses (`openai`, `anthropic`, `claude-code`, `codex`) — the interface is defined and the demo harness is implemented; live harnesses are stubbed to report `isAvailable() = { available: false, reason: 'not implemented until Phase 6' }`. The agent `harness` column and health reporting already exist from Phase 2.
- The developer surface: `/api/v1/*`, OpenAPI, API keys for machines, MCP server tools, SDKs (Phase 6).
- Responsive/accessibility polish, screenshots, feature matrix, REA report (Phase 7).

## Global Constraints

- Node.js 24, TypeScript strict mode, ESM, one `tsconfig.json`. Keep `noUncheckedIndexedAccess` and `noImplicitOverride`. Every indexed access returns `T | undefined`.
- All API failures use `{ "error": { "code", "message", "details" } }` via `AppError`. Reuse existing codes; the orchestrator-specific ones already exist in the spec's code list (`environment_setup_failed`, `infrastructure_timeout`, `agent_process_failed`, `budget_exceeded`, `operation_not_supported`).
- Every mutation writes an `audit_log` row in the **same transaction** as the mutation. Audit detail never contains secret plaintext.
- All timestamps are ISO 8601 UTC strings; money is integer cents; tokens are integers. Internal IDs are prefixed ULIDs (`run_`, `rev_`, `art_`, `pr_`, `q_`, `att_`, `srev_`); Warp-compatible `uid` values are UUID v4 for runs, pull requests, and artifacts, matching the existing factory/work-item convention.
- **`transitionWorkItem` is the only writer of `work_items.stage`, `status`, and `checkpoint`.** No route, harness, or seed path may `UPDATE` those columns directly. It emits `work_item.updated` and records an audit row. This is the invariant that makes the lifecycle auditable.
- RBAC is enforced server-side on every route; the UI mirrors it. Factory role beats team role; no role means no access.
- **Agents can never merge or approve a spec.** `assertCanMerge` / `assertCanApproveSpec` (already in `src/core/rbac.ts`) reject any actor with `isAgent` or `actorType === 'AGENT'`. Phase 3 must call them on the `merge` and `approve-spec` routes; it must not weaken them. A test asserts an agent-authenticated request gets 403.
- Human gates are enforced by the orchestrator, not by prompt text: a run whose stage requires `SPEC_APPROVAL` does not proceed to `IMPLEMENT` until an approval row exists.
- Exactly one active **stage-advancing** run per work item. Foreman parent runs and verification child runs are exempt from that guard but still count toward concurrency.
- Concurrency: 3 runs globally, 2 per factory. A run occupies a slot until terminal. Claims happen in `BEGIN IMMEDIATE`; `UPDATE runs SET status='INPROGRESS' WHERE id=? AND status='QUEUED'` and check `changes === 1`.
- Stale `INPROGRESS` runs older than the timeout (15 min demo, 60 min live) are failed on startup with a recovery `run_event`.
- Git operations are confined to `data/repos/<...>` (the seeded local repos) and `data/workspaces/<run-id>` (per-run worktrees). Never operate on the app repository itself. Never force-push, never `git reset --hard` on a shared branch, never auto-resolve a merge conflict.
- Command execution is gated by `config.allowAgentCommands` (already parsed, currently unused). When `false`, the implement/review harness steps are read-only and report the limitation rather than silently skipping tests.
- Worktrees are cleaned up after a terminal run unless `config.keepWorkspaces` is true (already parsed, currently unused).
- Demo harness honesty: every run event, artifact, and UI label identifies the harness as `demo`, and the run summary states the change is a deterministic demonstration. Never present simulated behavior as a live model.
- Secrets: plaintext is decrypted only inside the worker to build the harness environment, is passed to the child process environment only when the agent references the secret, and is never written to `run_events`, `artifacts`, `conversations`, `audit_log`, or an SSE payload.
- SSE: reuse the existing `EventBus` and `/api/app/events` route. Add new event types to the `DomainEventType` union only; do not change the bus, the replay buffer, or the heartbeat.
- UI: no Warp assets, fonts, icons, prompts, or copy. Lucide icons and original labels. Read-only users see no mutating controls. All destructive actions confirm. Keyboard focus is visible.
- Do not break Phase 1 or Phase 2 behavior or tests. Where an existing E2E assertion targets copy that Phase 3 replaces (e.g. the "Approvals arrive with the orchestrator in Phase 3" banner in `WorkItem.tsx:39`), update the assertion in the same task.
- `data/` is gitignored. Tests use `:memory:` or a temp directory and a temp `dataDir`; never the real `data/factory.db` or real `data/repos`.

## Review Focus

These are the failure modes most likely to break Phase 3; each has an owning test.

1. **Agent bypasses a human gate.** A request authenticated as an agent (`actor_type=AGENT`) to `merge` or `approve-spec` returns 403 and mutates nothing. A work item at `SPEC_APPROVAL` does not advance to `IMPLEMENT` without an approval row.
2. **Lifecycle written outside the transition core.** No code path other than `transitionWorkItem` updates `stage`/`status`/`checkpoint`. A test greps for direct writes, and each transition writes exactly one audit row and one `work_item.updated` event.
3. **Queue races.** Two workers (or two claim calls) cannot claim the same run; global and per-factory caps are respected; a second stage-advancing run for one work item is rejected; a stale `INPROGRESS` run is recovered on startup.
4. **Fabricated evidence.** The implement harness produces a real commit in the worktree; the recorded `commit_sha` matches `git rev-parse HEAD`; the diff artifact equals `git diff <base>...HEAD`; the test-output artifact is the real captured stdout/stderr. A test mutates the worktree and asserts the diff artifact changes.
5. **Secret leakage.** No `run_event`, `artifact`, `conversation`, `audit_log` row, or SSE payload contains a secret plaintext. The child-process environment is scrubbed; only referenced secrets are injected.
6. **Worktree leakage.** After a terminal run, `data/workspaces/<run-id>` is gone unless `KEEP_WORKSPACES=true`. A failed run leaves no half-registered worktree (`git worktree list` is clean).
7. **Merge safety.** Merge is human-only; a merge conflict aborts the merge, leaves the PR open, and surfaces the conflict without force-pushing. A merged PR completes the work item only when every linked PR is merged or closed.
8. **SSE leakage/replay for runs.** Run events only reach callers who can see the factory; `Last-Event-ID` replays buffered run events; a run event for an invisible factory is dropped.
9. **Seed drift.** Running the extended seed twice leaves every run/artifact/PR count unchanged and does not duplicate events.
10. **Regression.** All Phase 1 and Phase 2 tests still pass; the E2E suite still passes with the updated work-item copy.

---

## File Structure

New and changed files, grouped by responsibility:

```
src/core/
  ids.ts                               # (exists) add runEvent/artifact/question/attention prefixes
  rbac.ts                              # (exists) call canApproveSpec/canMerge from routes
  work-items.ts                        # (exists) add transitionWorkItem + checkpoint setters
  runs.ts                              # run CRUD, queue enqueue/claim, concurrency, recovery
  run-events.ts                        # per-run monotonic event log
  artifacts.ts                         # artifact create/hash/list, small-in-DB vs large-on-disk
  attention.ts                         # attention item create/resolve/undo
  pull-requests.ts                     # local PR records, status transitions
  git.ts                               # worktree add/remove, branch, commit, diff, merge (simple-git)
  workspaces.ts                        # data/repos + data/workspaces path resolution, cleanup
  orchestrator/
    index.ts                           # public exports
    worker.ts                          # poll loop, claim, execute, finalize
    lifecycle.ts                       # stage->agent mapping, foreman decision dispatch
    gates.ts                           # spec approval / question / PR review / merge enforcement
  harness/
    types.ts                           # Harness, HarnessContext, HarnessResult, HarnessEvent
    registry.ts                        # id -> Harness; isAvailable()
    demo/
      index.ts                         # DemoHarness
      foreman.ts                       # deterministic decision heuristic (§8.5)
      triage.ts                        # repo scan, keyword search, findings artifact
      spec.ts                          # spec markdown + draft PR
      implement.ts                     # deterministic change plan + real commit
      review.ts                        # diff scan, tests, findings, blocking rule
      verify.ts                        # Playwright evidence or "verification unavailable"
      fixtures.ts                      # deterministic content builders
    live-stub.ts                       # openai/anthropic/claude-code/codex -> unavailable
  seed.ts                              # (exists) back seeded work items with runs/events/artifacts/PRs

src/db/
  schema.ts                            # Phase 3 tables appended
  migrations/0003_orchestrator.sql

src/server/
  app.ts                               # register run/attention routes; start the worker
  routes/
    runs.ts                            # run detail, events, cancel, followup, interrupt
    attention.ts                       # list, resolve, undo
    work-items.ts                      # (exists) add approve-spec, request-spec-changes, answer,
                                       # merge, cancel, run enqueue
  index.ts                             # start/stop the worker around app.listen

src/shared/
  types.ts                             # (exists) add Run/RunEvent/Artifact/PullRequest/Attention DTOs
                                       # and extend DomainEventType

src/web/
  lib/api.ts                           # (exists) add run/attention client calls
  lib/queries.ts                       # (exists) add run/attention query keys + invalidations
  components/
    RunTimeline.tsx                    # live run event stream
    RunStatusPill.tsx
    AttentionList.tsx                  # inbox widget + page section
    WorkItemActions.tsx                # approve / request changes / answer / merge / cancel
    ArtifactView.tsx                   # diff, test output, spec, screenshots
    QuestionForm.tsx
  routes/
    Run.tsx                            # /runs/:uid run detail
    WorkItem.tsx                       # (exists) add actions, run list, replace Phase 3 copy
    Home.tsx                           # (exists) add attention group
  App.tsx                              # (exists) register /runs/:uid

tests/unit/
  lifecycle.test.ts
  runs-queue.test.ts
  demo-harness.test.ts
  git-workspace.test.ts
  attention.test.ts
tests/api/
  runs.test.ts
  gates.test.ts                        # agent prohibition, spec approval, merge
  attention.test.ts
  events.test.ts                       # (exists) extend with run events
tests/e2e/
  run-lifecycle.spec.ts
  gates.spec.ts
```

---

## Task 1: Orchestrator migration, Drizzle models, and ID prefixes

**Files:**
- Create: `src/db/migrations/0003_orchestrator.sql`
- Modify: `src/db/schema.ts`, `src/core/ids.ts`, `src/shared/types.ts`
- Test: `tests/unit/orchestrator-schema.test.ts`

**Interfaces:**
- Consumes: the Phase 2 migration runner (`migrate`) and the existing `conversations` table.
- Produces: the seven orchestrator tables and their Drizzle models; new ID prefixes; new DTO enums.

- [ ] **Step 1: Write the failing migration test**

Create `tests/unit/orchestrator-schema.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { createDb } from '../../src/db/client';
import { migrate } from '../../src/db/migrate';

describe('orchestrator schema', () => {
  it('creates the run, event, artifact, PR, review, question, and attention tables', () => {
    const { sqlite } = createDb(':memory:');
    migrate(sqlite);
    const names = sqlite
      .prepare("select name from sqlite_master where type='table'")
      .all()
      .map((r) => (r as { name: string }).name);
    for (const t of ['runs', 'run_events', 'artifacts', 'pull_requests', 'spec_reviews', 'questions', 'attention_items']) {
      expect(names).toContain(t);
    }
  });

  it('gives conversations.run_id a foreign key to runs', () => {
    const { sqlite } = createDb(':memory:');
    migrate(sqlite);
    const sql = sqlite
      .prepare("select sql from sqlite_master where name='conversations'")
      .get() as { sql: string };
    expect(sql.sql).toContain('run_id');
    expect(sql.sql).toMatch(/run_id text references runs\(id\)/);
  });

  it('rejects an invalid run status', () => {
    const { sqlite } = createDb(':memory:');
    migrate(sqlite);
    expect(() =>
      sqlite
        .prepare(
          "insert into runs (id,uid,factory_id,work_item_id,agent_id,title,prompt,stage,status,source,queued_at,created_at,updated_at) values ('r1','u1','f','w','a','t','p','IMPLEMENT','BOGUS','MANUAL','now','now','now')",
        )
        .run(),
    ).toThrow();
  });
});
```

- [ ] **Step 2: Run the test and verify it fails**

Run: `npx vitest run tests/unit/orchestrator-schema.test.ts --reporter=dot`
Expected: FAIL — `no such table: runs`.

- [ ] **Step 3: Write the migration**

Create `src/db/migrations/0003_orchestrator.sql`. Columns mirror spec §7.1 exactly.

```sql
create table runs (
  id text primary key,
  uid text not null unique,
  factory_id text not null references factories(id) on delete cascade,
  work_item_id text not null references work_items(id) on delete cascade,
  parent_run_id text references runs(id) on delete set null,
  agent_id text not null references agents(id) on delete restrict,
  title text not null,
  prompt text not null,
  stage text not null check (stage in ('TRIAGE','SPEC','IMPLEMENT','REVIEW','VERIFY')),
  status text not null default 'QUEUED'
    check (status in ('QUEUED','INPROGRESS','SUCCEEDED','BLOCKED','FAILED','CANCELLED','INTERRUPTED')),
  source text not null default 'MANUAL' check (source in ('MANUAL','FOREMAN','FOLLOWUP','RETRY','VERIFY')),
  created_by_user_id text references users(id) on delete set null,
  harness text not null,
  model text,
  worker_host text,
  branch text,
  base_branch text,
  commit_sha text,
  pull_request_id text references pull_requests(id) on delete set null,
  input_tokens integer,
  output_tokens integer,
  cost_cents integer,
  error text,
  queued_at text not null,
  cancel_requested integer not null default 0,
  timeout_at text,
  started_at text,
  finished_at text,
  metadata text not null default '{}',
  created_at text not null,
  updated_at text not null
);
create index runs_work_item_idx on runs(work_item_id, created_at);
create index runs_queue_idx on runs(status, queued_at);
create index runs_factory_active_idx on runs(factory_id, status);

create table run_events (
  id text primary key,
  run_id text not null references runs(id) on delete cascade,
  seq integer not null,
  type text not null,
  title text not null,
  detail text not null default '',
  payload text not null default '{}',
  created_at text not null,
  unique (run_id, seq)
);

create table artifacts (
  id text primary key,
  uid text not null unique,
  run_id text references runs(id) on delete cascade,
  work_item_id text references work_items(id) on delete cascade,
  kind text not null check (kind in ('DIFF','TEST_OUTPUT','SCREENSHOT','SPEC','PR','LOG','REVIEW','FINDINGS')),
  name text not null,
  path text,
  content text,
  mime text not null default 'text/plain',
  sha256 text not null,
  created_at text not null
);
create index artifacts_run_idx on artifacts(run_id);
create index artifacts_work_item_idx on artifacts(work_item_id);

create table pull_requests (
  id text primary key,
  uid text not null unique,
  factory_id text not null references factories(id) on delete cascade,
  work_item_id text not null references work_items(id) on delete cascade,
  run_id text references runs(id) on delete set null,
  repository_id text not null references repositories(id) on delete cascade,
  number integer not null,
  title text not null,
  body text not null default '',
  branch text not null,
  base_branch text not null,
  status text not null default 'DRAFT'
    check (status in ('DRAFT','OPEN','CHANGES_REQUESTED','APPROVED','MERGED','CLOSED')),
  author_type text not null default 'AGENT' check (author_type in ('AGENT','HUMAN')),
  url text,
  diff text not null default '',
  additions integer not null default 0,
  deletions integer not null default 0,
  files_changed integer not null default 0,
  checks text not null default '[]',
  human_push_count integer not null default 0,
  created_at text not null,
  first_review_at text,
  merged_at text,
  closed_at text,
  unique (repository_id, number)
);

create table spec_reviews (
  id text primary key,
  work_item_id text not null references work_items(id) on delete cascade,
  run_id text references runs(id) on delete set null,
  artifact_id text references artifacts(id) on delete set null,
  status text not null default 'PENDING' check (status in ('PENDING','APPROVED','CHANGES_REQUESTED')),
  requested_by text references users(id) on delete set null,
  resolved_by text references users(id) on delete set null,
  comment text,
  created_at text not null,
  resolved_at text
);

create table questions (
  id text primary key,
  work_item_id text not null references work_items(id) on delete cascade,
  run_id text references runs(id) on delete set null,
  agent_id text references agents(id) on delete set null,
  question text not null,
  status text not null default 'PENDING' check (status in ('PENDING','ANSWERED')),
  answer text,
  answered_by text references users(id) on delete set null,
  created_at text not null,
  answered_at text
);

create table attention_items (
  id text primary key,
  user_id text not null references users(id) on delete cascade,
  work_item_id text not null references work_items(id) on delete cascade,
  run_id text references runs(id) on delete set null,
  kind text not null check (kind in ('QUESTION','ANSWER','SPEC_REVIEW','PR_REVIEW','BLOCKED','FAILED')),
  status text not null default 'OPEN' check (status in ('OPEN','RESOLVED')),
  metadata text not null default '{}',
  created_at text not null,
  resolved_at text
);
create index attention_user_status_idx on attention_items(user_id, status);
```

Then rebuild the `conversations` table to add the foreign key. SQLite cannot add a FK in place, so the migration recreates the table. `conversations.run_id` must reference `runs(id)`; the migration is applied before any run exists, so a straight table rebuild is safe.

```sql
alter table conversations rename to conversations_old;
create table conversations (
  id text primary key,
  work_item_id text not null references work_items(id) on delete cascade,
  run_id text references runs(id) on delete set null,
  agent_id text references agents(id) on delete set null,
  role text not null check (role in ('USER','FOREMAN','AGENT','SYSTEM')),
  content text not null,
  metadata text not null default '{}',
  created_at text not null
);
insert into conversations (id, work_item_id, run_id, agent_id, role, content, metadata, created_at)
  select id, work_item_id, run_id, agent_id, role, content, metadata, created_at from conversations_old;
drop table conversations_old;
create index conversations_work_item_idx on conversations(work_item_id, created_at);
```

Note on the `conversations` rebuild: `createDb` sets `pragma foreign_keys = ON` globally (`src/db/client.ts:8`), and `migrate` runs each file inside one `sqlite.transaction(...)` (`src/db/migrate.ts`). SQLite ignores `PRAGMA foreign_keys` changes made inside a transaction, so do **not** rely on toggling it in the migration. The rebuild is safe with FKs on anyway: no other table references `conversations`, so `alter table ... rename` rewrites nothing, and the copied rows only reference `work_items`/`agents`/`runs` rows that already exist. Add a migration test that inserts a conversation with a `run_id` and asserts the FK is enforced (an unknown `run_id` throws).

- [ ] **Step 4: Append Drizzle models and ID prefixes**

In `src/db/schema.ts`, add `runs`, `runEvents`, `artifacts`, `pullRequests`, `specReviews`, `questions`, `attentionItems` tables mirroring the SQL (types: text timestamps, integer booleans, `text('...')` for JSON columns). Update the `conversations` model to declare `runId` as a reference to `runs.id`.

In `src/core/ids.ts`, add to `newId`:

```ts
  runEvent: prefixed('rev_'),
  artifact: prefixed('art_'),
  question: prefixed('q_'),
  attention: prefixed('att_'),
  specReview: prefixed('srev_'),
```

(`newId.run` and `newId.pullRequest` already exist.)

In `src/shared/types.ts`, add the DTO enums and types: `RunStatus`, `RunStage` (`'TRIAGE'|'SPEC'|'IMPLEMENT'|'REVIEW'|'VERIFY'`), `RunSource`, `ArtifactKind`, `PullRequestStatus`, `AttentionKind`, `AttentionStatus`, `SpecReviewStatus`, `QuestionStatus`, and the `RunDto`, `RunEventDto`, `ArtifactDto`, `PullRequestDto`, `AttentionDto` interfaces. Extend `DomainEventType` with `'run.created' | 'run.updated' | 'run.event' | 'attention.created' | 'attention.resolved' | 'pr.updated'`.

- [ ] **Step 5: Verify and commit**

Run: `npx vitest run tests/unit/orchestrator-schema.test.ts --reporter=dot && npm run typecheck && npm run lint`
Expected: PASS, clean.
Commit: `feat: add the orchestrator schema and models`

---

## Task 2: Work-item transition core

**Files:**
- Modify: `src/core/work-items.ts`, `src/shared/types.ts`
- Test: `tests/unit/lifecycle.test.ts`

**Interfaces:**
- Consumes: `work_items` (Phase 2), `audit_log`, the `EventBus`.
- Produces: `transitionWorkItem(db, events, input): WorkItemSummary` — the single writer of `stage`/`status`/`checkpoint`.

- [ ] **Step 1: Write the failing test**

Create `tests/unit/lifecycle.test.ts` covering:
- A legal transition `TRIAGE/ACTIVE/NONE -> SPEC/WAITING_ON_HUMAN/SPEC_APPROVAL` updates all three columns and writes exactly one `work_item.transitioned` audit row and one `work_item.updated` event.
- An illegal transition (e.g. `COMPLETE -> TRIAGE`) throws `AppError('conflict', ..., 409)` and mutates nothing.
- Setting `checkpoint='SPEC_APPROVAL'` forces `status='WAITING_ON_HUMAN'`; clearing the checkpoint to `NONE` restores `ACTIVE` unless the stage is terminal.
- A `FAILED` status sets `status='FAILED'` and a `BLOCKED` work item keeps its stage.
- Terminal transitions (`COMPLETE`, `CANCELLED`) set `completed_at` / `cancelled_at` and are idempotent.
- `bumpRevision` increments `revision_count` and refuses past 3 with `AppError('conflict', 'Maximum revisions reached', 409)`.

Build the fixture with `createWorkItem` + a real `EventBus` subscribed to capture events.

- [ ] **Step 2: Run the test and verify it fails**

Run: `npx vitest run tests/unit/lifecycle.test.ts --reporter=dot`
Expected: FAIL — `transitionWorkItem` is not exported.

- [ ] **Step 3: Implement the transition core**

Add to `src/core/work-items.ts`:

```ts
export interface TransitionInput {
  workItemId: string;
  actorUserId: string | null;
  toStage?: Stage;
  toStatus?: Status;
  toCheckpoint?: Checkpoint;
  reason: string;          // audit detail; never contains secret plaintext
}

const TERMINAL_STAGES: Stage[] = ['COMPLETE', 'CANCELLED'];
const LEGAL_STAGE_EDGES: Record<Stage, Stage[]> = {
  TRIAGE: ['SPEC', 'IMPLEMENT', 'COMPLETE', 'CANCELLED'],
  SPEC: ['IMPLEMENT', 'COMPLETE', 'CANCELLED'],
  IMPLEMENT: ['REVIEW', 'SPEC', 'CANCELLED'],
  REVIEW: ['IMPLEMENT', 'COMPLETE', 'CANCELLED'],
  COMPLETE: [],
  CANCELLED: [],
};
```

`transitionWorkItem` runs in one transaction:
1. Load the work item by id; 404 if missing.
2. If `toStage` is set, assert the edge is legal (`LEGAL_STAGE_EDGES[from]` includes `to`), else throw `AppError('conflict', 'Illegal stage transition', 409)`.
3. Derive the status: an explicit `toStatus` wins; else a non-`NONE` `toCheckpoint` implies `WAITING_ON_HUMAN`; else a terminal stage implies `COMPLETE`/`CANCELLED`; else `ACTIVE`.
4. Set `completed_at`/`cancelled_at` on the first terminal transition only; subsequent identical terminal transitions are no-ops that still return the row (idempotent).
5. Update `stage`, `status`, `checkpoint`, `updated_at`.
6. Insert the `audit_log` row (`action: 'work_item.transitioned'`, detail = `{ from, to, reason }`).
7. After commit, publish `work_item.updated` via the injected `EventBus`.

Export `bumpRevision(db, workItemId, actorUserId)` that increments `revision_count` and throws at > 3.

Update `updateWorkItem` to reject `stage`/`status`/`checkpoint` keys (they are not in its patch body; add an explicit guard comment) so the invariant holds.

- [ ] **Step 4: Verify and commit**

Run: `npx vitest run tests/unit/lifecycle.test.ts --reporter=dot && npm run typecheck && npm run lint`
Expected: PASS, clean.
Commit: `feat: add the work-item transition core`

---

## Task 3: Run queue, concurrency, and recovery

**Files:**
- Create: `src/core/runs.ts`, `src/core/run-events.ts`
- Test: `tests/unit/runs-queue.test.ts`

**Interfaces:**
- Consumes: `runs`, `run_events`, `agents`, `work_items`, `transitionWorkItem`.
- Produces: `enqueueRun`, `claimNextRun`, `startRun`, `finishRun`, `recordRunEvent`, `recoverStaleRuns`.

- [ ] **Step 1: Write the failing test**

Create `tests/unit/runs-queue.test.ts` covering:
- `enqueueRun` inserts a `QUEUED` run with `queued_at` and refuses a second active stage-advancing run for the same work item (`AppError('conflict', ..., 409)`), while allowing a `VERIFY` child run alongside.
- `claimNextRun` returns the oldest eligible run and flips it to `INPROGRESS` with `started_at`; a second call returns the next one, never the same row.
- Global cap: with 3 `INPROGRESS` runs, `claimNextRun` returns `null`. Per-factory cap: with 2 `INPROGRESS` for one factory, its queued run is skipped but another factory's is claimed.
- `recordRunEvent` assigns monotonically increasing `seq` per run and rejects a duplicate `(run_id, seq)`.
- `recoverStaleRuns` fails an `INPROGRESS` run older than the timeout, sets `status='FAILED'`, writes a recovery `run_event`, and creates a `FAILED` attention item.

- [ ] **Step 2: Run the test and verify it fails**

Run: `npx vitest run tests/unit/runs-queue.test.ts --reporter=dot`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement the queue**

`src/core/runs.ts`:
- `enqueueRun(db, events, input): RunDto` — validates the agent belongs to the factory and its `agentType` matches the stage; enforces one active stage-advancing run per work item; inserts `runs` + a `run.created` audit row + a `run.created` event; publishes `run.created`.
- `claimNextRun(db, opts): { id } | null` — inside `db.transaction` (better-sqlite3 emits `BEGIN IMMEDIATE` when the transaction function is not `readonly`): count active runs globally and per factory, select the oldest `QUEUED` run that respects both caps and the per-work-item guard, then `UPDATE ... WHERE id=? AND status='QUEUED'`; if `changes !== 1`, return `null` (the caller retries next tick).
- `startRun`, `finishRun(db, runId, { status, result, error })` — set timestamps and terminal status; on success call `transitionWorkItem` to advance; on failure set `BLOCKED`/`FAILED` and create an attention item.
- `recoverStaleRuns(db, events, { timeoutMs })` — fail stale `INPROGRESS` runs at startup.

`src/core/run-events.ts`: `recordRunEvent(db, runId, event): RunEventDto` computing `seq = (max(seq)+1)` inside the same transaction, and `listRunEvents(db, runId, after?)`.

- [ ] **Step 4: Verify and commit**

Run: `npx vitest run tests/unit/runs-queue.test.ts --reporter=dot && npm run typecheck && npm run lint`
Expected: PASS, clean.
Commit: `feat: add the run queue, concurrency limits, and stale recovery`

---

## Task 4: Harness interface, registry, and demo harness

**Files:**
- Create: `src/core/harness/types.ts`, `src/core/harness/registry.ts`, `src/core/harness/demo/{index,foreman,triage,spec,implement,review,verify,fixtures}.ts`, `src/core/harness/live-stub.ts`
- Test: `tests/unit/demo-harness.test.ts`

**Interfaces:**
- Consumes: `HarnessContext` (work item, factory, agent, repositories, workspace, instructions, skills, secrets, signal, emit), the Git layer from Task 5.
- Produces: `Harness` and `getHarness(id)`.

- [ ] **Step 1: Write the failing test**

Create `tests/unit/demo-harness.test.ts` covering:
- `getHarness('demo')` returns a harness whose `isAvailable()` is `{ available: true }`.
- `getHarness('openai')` returns `{ available: false }` with a reason.
- The foreman heuristic (§8.5) classifies: a short explicit prompt with a file path → dispatch `IMPLEMENT`; a long architecture prompt → `SPEC`; a docs-only prompt with `specApproval=auto` → skip spec; review is never skipped.
- `triage` emits a findings artifact containing 2–4 file paths and a complexity estimate.
- `implement` returns a `HarnessResult` with a non-empty `commitSha` and `status: 'SUCCEEDED'` (using a temp repo from Task 5's helper).
- `review` produces blocking findings when the diff adds a test-less change that touches a source file (deterministic rule), and advisory findings otherwise.
- `verify` reports `BLOCKED` with `verification unavailable` when Playwright is absent, never a pass.

- [ ] **Step 2: Run the test and verify it fails**

Run: `npx vitest run tests/unit/demo-harness.test.ts --reporter=dot`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement the interface and demo harness**

`harness/types.ts`: the `Harness`, `HarnessContext`, `HarnessResult`, `HarnessEvent` types from spec §10.1 verbatim (adapt to the project's DTO names).

`harness/registry.ts`: `getHarness(id: string): Harness` mapping `demo` to the demo harness and `openai|anthropic|claude-code|codex` to the live stub.

`harness/live-stub.ts`: each returns `isAvailable() = { available: false, reason: 'Live harnesses arrive in Phase 6.' }` and `run()` throws `AppError('operation_not_supported', ..., 501)`.

`harness/demo/foreman.ts`: the deterministic decision function from §8.5. Input: work item prompt, factory settings (`specApproval`), and a small keyword set. Output: `{ stage: RunStage, plan: string }`. Document each rule with the spec section it implements.

`harness/demo/triage.ts`: lists the workspace, greps for prompt keywords, selects 2–4 files deterministically (stable sort), and writes a `FINDINGS` artifact.

`harness/demo/spec.ts`: writes `docs/factory/<work-item-short-id>-spec.md` into the worktree, commits it on the shared branch, and returns a draft PR input.

`harness/demo/implement.ts`: the deterministic change plan from §10.2 (docs prompt → edit named doc + changelog; bug prompt → modify the seeded bug location + regression test; feature prompt → add a small module + test; otherwise → add a note + test). Runs the repo's `factory.config.json` test command, captures stdout/stderr, commits with an imperative subject referencing the work item and run, and returns branch/commit/PR input.

`harness/demo/review.ts`: computes the diff, checks for tests, runs tests, scans for `TODO`/secrets/unsafe shell, and returns findings with file/line/severity. Blocking rule: a source-file change with no corresponding test change is blocking; everything else is advisory.

`harness/demo/verify.ts`: starts the changed app from the worktree if a start command is documented, drives the scenario with Playwright, and captures screenshots + console + failed requests. If Chromium is missing, returns `BLOCKED` with `verification unavailable` and the reason — never a pass.

`harness/demo/index.ts`: `DemoHarness` composes the stage functions, applies `config.demoSpeed` to step delays, honors `config.allowAgentCommands` (read-only when false), and labels every event `demo`.

- [ ] **Step 4: Verify and commit**

Run: `npx vitest run tests/unit/demo-harness.test.ts --reporter=dot && npm run typecheck && npm run lint`
Expected: PASS, clean.
Commit: `feat: add the harness interface and the deterministic demo harness`

---

## Task 5: Git worktrees, branches, commits, diffs, and local PR records

**Files:**
- Create: `src/core/git.ts`, `src/core/workspaces.ts`, `src/core/pull-requests.ts`
- Modify: `package.json` (add `simple-git`)
- Test: `tests/unit/git-workspace.test.ts`

**Interfaces:**
- Consumes: seeded local repos under `data/repos/<...>`, `config.keepWorkspaces`.
- Produces: `createWorktree`, `removeWorktree`, `commitAll`, `diffAgainstBase`, `mergeBranch`, and `pull-requests.ts` record helpers.

- [ ] **Step 1: Write the failing test**

Create `tests/unit/git-workspace.test.ts` using a temp dir with a real initialized repo (helper `makeTempRepo(dir)` that `git init`, commits a `factory.config.json` and a `README.md`):
- `createWorktree(repoDir, runId, branch, base)` creates `data/workspaces/<runId>` and the branch; a second call for the same run reuses it.
- `commitAll` produces a commit and `diffAgainstBase` returns a non-empty diff; mutating a file then re-diffing changes the output (proves the diff is real, not cached).
- `removeWorktree` deletes the worktree and leaves `git worktree list` clean; it is a no-op when `keepWorkspaces` is true.
- `mergeBranch` fast-forwards when possible and `--no-ff` otherwise; on conflict it aborts and returns `{ merged: false, conflict: true }` without leaving a half-merged tree.

- [ ] **Step 2: Run the test and verify it fails**

Run: `npx vitest run tests/unit/git-workspace.test.ts --reporter=dot`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement the Git layer**

Add `simple-git` to dependencies (`npm install simple-git@^3`). `src/core/git.ts` wraps it: `createWorktree`, `removeWorktree` (`git worktree remove --force`), `commitAll` (stage all, commit with the given message), `diffAgainstBase` (`git diff <base>...HEAD` + `--stat`), `currentSha` (`git rev-parse HEAD`), `mergeBranch` (`git merge --no-ff` or ff; on failure `git merge --abort`). All operations take an explicit absolute path and never touch the app repository.

`src/core/workspaces.ts`: `repoPathFor(repository)`, `workspacePathFor(runId)`, `branchNameFor(workItemUid, slug)` = `factory/<work-item-short-id>-<slug>`, and `cleanupWorkspace(runId, keep)`.

`src/core/pull-requests.ts`: `openLocalPr(db, events, input)` computes the next per-repository `number`, stores the diff and stat, sets `status='DRAFT'`, and publishes `pr.updated`. `updatePrStatus`, `recordHumanPush` (increments `human_push_count`), `listPrsForWorkItem`.

- [ ] **Step 4: Verify and commit**

Run: `npx vitest run tests/unit/git-workspace.test.ts --reporter=dot && npm run typecheck && npm run lint`
Expected: PASS, clean.
Commit: `feat: add local Git worktrees, commits, diffs, and PR records`

---

## Task 6: Orchestrator worker

**Files:**
- Create: `src/core/orchestrator/{index,worker,lifecycle,gates}.ts`, `src/core/attention.ts`, `src/core/artifacts.ts`
- Modify: `src/server/index.ts` (start/stop the worker)
- Test: `tests/unit/worker.test.ts`

**Interfaces:**
- Consumes: the queue (Task 3), the harness registry (Task 4), the Git layer (Task 5), `transitionWorkItem` (Task 2).
- Produces: `startWorker(deps)`, `stopWorker()`, `runOnce(deps)` (deterministic, for tests).

- [ ] **Step 1: Write the failing test**

Create `tests/unit/worker.test.ts` driving `runOnce` against a seeded in-memory DB + temp repos:
- A queued TRIAGE run executes, emits `run.started`/`run.event`/`run.finished`, and advances the work item to `SPEC` with `SPEC_APPROVAL` (when `specApproval=required`).
- A `SPEC_APPROVAL` work item with no approval does **not** advance to `IMPLEMENT` (the worker stops and creates a `SPEC_REVIEW` attention item).
- After an approval row exists, the next `runOnce` dispatches IMPLEMENT.
- An IMPLEMENT run creates a commit, a diff artifact, a test-output artifact, and a PR record.
- A harness that throws marks the run `FAILED`, sets the work item `FAILED`, and creates a `FAILED` attention item.
- `cancel_requested` set before `runOnce` yields `status='CANCELLED'` and no stage advance.

- [ ] **Step 2: Run the test and verify it fails**

Run: `npx vitest run tests/unit/worker.test.ts --reporter=dot`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement the worker and gates**

`orchestrator/worker.ts`: `runOnce(deps)` claims one run and executes it: load context, create the workspace (worktree for spec/implement/verify, read-only for triage/review), emit `run.started`, call the harness with an `emit` that writes `run_events` + publishes `run.event`, collect artifacts, finalize via `finishRun`, clean up the workspace. `startWorker` runs `runOnce` on a 500 ms interval guarded against overlap; `stopWorker` clears the interval and aborts in-flight runs.

`orchestrator/gates.ts`: the enforcement functions — `requireSpecApproval`, `resolveQuestion`, `requirePrReview`, `requireMerge`. These read `spec_reviews` / `questions` / `pull_requests` and decide whether the next dispatch is allowed.

`orchestrator/lifecycle.ts`: `nextDispatchFor(workItem, factory, agents)` returns the stage-advancing run to enqueue (or `null` at a human gate). It maps stage → agent by `agentType` (TRIAGE→TRIAGE, SPEC→SPEC, IMPLEMENT→IMPLEMENT, REVIEW→REVIEW) and picks the foreman for the initial decision.

`core/attention.ts`: `createAttention(db, events, input)`, `resolveAttention`, `undoAttention` (sets `RESOLVED`/`OPEN` and publishes `attention.created`/`attention.resolved`).

`core/artifacts.ts`: `createArtifact(db, input)` hashing content with SHA-256; small content (< 256 KB) in the DB, larger to `data/artifacts/<run-id>/` with a `path`.

Wire `startWorker`/`stopWorker` into `src/server/index.ts` around `app.listen` and the graceful shutdown handler, and call `recoverStaleRuns` before starting.

- [ ] **Step 4: Verify and commit**

Run: `npx vitest run tests/unit/worker.test.ts --reporter=dot && npm run typecheck && npm run lint`
Expected: PASS, clean.
Commit: `feat: add the orchestrator worker and human-gate enforcement`

---

## Task 7: Run, attention, and gate API routes

**Files:**
- Create: `src/server/routes/runs.ts`, `src/server/routes/attention.ts`
- Modify: `src/server/routes/work-items.ts`, `src/server/app.ts`
- Test: `tests/api/runs.test.ts`, `tests/api/gates.test.ts`, `tests/api/attention.test.ts`

**Interfaces:**
- Consumes: `authorizeFactory` / `requireFactoryAccess`, the run/attention cores.
- Produces: the `/api/app/runs/*`, `/api/app/attention*`, and the new work-item gate routes.

- [ ] **Step 1: Write the failing tests**

`tests/api/runs.test.ts`: create a work item → a run is enqueued → `GET /api/app/runs/:uid` returns the run with events; `GET /api/app/runs/:uid/events?after=` returns ordered events; `POST /api/app/runs/:uid/cancel` sets `cancel_requested`; RBAC: a Viewer gets 403 on cancel, a Factory user can cancel their own factory's run; a cross-factory run returns 404.

`tests/api/gates.test.ts`:
- **Agent prohibition:** an API key with `actor_type=AGENT` calling `POST /api/app/work-items/:uid/merge` or `/approve-spec` gets 403 and nothing mutates.
- **Spec approval:** a work item at `SPEC_APPROVAL`; `POST /approve-spec` by a Factory user records a `spec_reviews` row, clears the checkpoint, and advances to `IMPLEMENT`; `POST /request-spec-changes` returns it to `SPEC` and re-queues.
- **Question:** `POST /answer` records the answer, resolves the question, clears `QUESTION`, and resumes.
- **Merge:** a work item with an open PR; `POST /merge` runs a real merge in the temp repo, sets the PR `MERGED`, and completes the work item; a conflict leaves the PR open with `status='OPEN'` and returns 409.
- **Viewer:** cannot call any gate (403).

`tests/api/attention.test.ts`: list returns only the caller's items; `resolve` sets `RESOLVED`; `undo` reopens; RBAC scopes to visible factories.

- [ ] **Step 2: Run the tests and verify they fail**

Run: `npx vitest run tests/api/runs.test.ts tests/api/gates.test.ts tests/api/attention.test.ts --reporter=dot`
Expected: FAIL — 404 (routes not registered).

- [ ] **Step 3: Implement the routes**

`routes/runs.ts`: `GET /api/app/runs/:uid`, `GET /api/app/runs/:uid/events`, `POST /api/app/runs/:uid/cancel`, `POST /api/app/runs/:uid/followups`, `POST /api/app/runs/:uid/interrupt`. Reuse the Phase 2 route pattern (`createXxxRoutes({ db, events })`), Zod bodies, and `requireFactoryAccess`. Register in `app.ts` after the work-item routes.

`routes/attention.ts`: `GET /api/app/attention`, `POST /api/app/attention/:id/resolve`, `POST /api/app/attention/:id/undo`.

`routes/work-items.ts` additions: `POST /api/app/work-items/:uid/approve-spec` and `/request-spec-changes` (gate `FACTORY_USER`, call `assertCanApproveSpec`), `/answer` (gate `FACTORY_USER`), `/merge` (gate `FACTORY_USER`, call `assertCanMerge`), `/cancel` (gate `FACTORY_USER`). Each calls `transitionWorkItem` and, where relevant, enqueues the next run. `POST /api/app/factories/:uid/work-items` now also enqueues the initial foreman run.

Every mutation writes its audit row in the same transaction and publishes the matching event.

- [ ] **Step 4: Verify and commit**

Run: `npx vitest run tests/api/runs.test.ts tests/api/gates.test.ts tests/api/attention.test.ts --reporter=dot && npm run typecheck && npm run lint`
Expected: PASS, clean.
Commit: `feat: add run, attention, and human-gate API routes`

---

## Task 8: Extend SSE events for runs

**Files:**
- Modify: `src/shared/types.ts` (already extended in Task 1), `tests/api/events.test.ts`
- Test: `tests/api/events.test.ts`

**Interfaces:**
- Consumes: the existing `EventBus` and `/api/app/events` route.
- Produces: run/attention/PR events over SSE with replay.

- [ ] **Step 1: Write the failing test**

Extend `tests/api/events.test.ts`:
- A run lifecycle emits `run.created`, `run.event`, and `run.updated` in order over the SSE stream.
- `Last-Event-ID` replays buffered run events only.
- A run event for a factory the caller cannot see is not delivered.

- [ ] **Step 2: Run the test and verify it fails**

Run: `npx vitest run tests/api/events.test.ts --reporter=dot`
Expected: FAIL — run events not delivered.

- [ ] **Step 3: Implement**

No bus changes are needed beyond the Task 1 union extension; verify the SSE route's `visible()` predicate already filters by factory (it does). Ensure the worker and route cores publish with `factoryId`/`factoryUid` set. Add the heartbeat/`Last-Event-ID` assertions.

- [ ] **Step 4: Verify and commit**

Run: `npx vitest run tests/api/events.test.ts --reporter=dot && npm run typecheck && npm run lint`
Expected: PASS, clean.
Commit: `test: cover run and attention events over SSE`

---

## Task 9: Run and attention UI

**Files:**
- Create: `src/web/routes/Run.tsx`, `src/web/components/{RunTimeline,RunStatusPill,AttentionList,WorkItemActions,ArtifactView,QuestionForm}.tsx`
- Modify: `src/web/routes/WorkItem.tsx`, `src/web/routes/Home.tsx`, `src/web/App.tsx`, `src/web/lib/api.ts`, `src/web/lib/queries.ts`
- Test: `tests/e2e/run-lifecycle.spec.ts`, `tests/e2e/gates.spec.ts`

**Interfaces:**
- Consumes: the run/attention/gate APIs, `useFactoryEvents`.
- Produces: a live run view, an attention inbox, and the work-item action bar.

- [ ] **Step 1: Write the failing E2E specs**

`tests/e2e/run-lifecycle.spec.ts`: as Ada, create a work item, wait for the demo run to advance to `SPEC_APPROVAL`, open the run, and assert the timeline shows foreman/triage/spec events and a findings artifact; assert the run is labeled `demo`.

`tests/e2e/gates.spec.ts`: as Ada, approve the spec and assert the work item advances to `IMPLEMENT` and a PR appears; as Vic, assert no action buttons are visible; switch to an agent-authenticated client (via API) and assert 403.

Follow the Phase 2 E2E conventions: unique names per created resource, `data-testid` where text is ambiguous, and assertions on the existing seeded users (Ada/Lin/Vic).

- [ ] **Step 2: Run the specs and verify they fail**

Run: `npx playwright test tests/e2e/run-lifecycle.spec.ts tests/e2e/gates.spec.ts`
Expected: FAIL — `/runs/:uid` 404s and the action bar is absent.

- [ ] **Step 3: Implement the UI**

`routes/Run.tsx`: run header (status pill, harness label, stage, branch, commit, tokens/cost), `RunTimeline` fed by `useFactoryEvents` filtered to the run, and `ArtifactView` tabs for diff/test-output/spec/screenshots.

`components/WorkItemActions.tsx`: the approve / request-changes / answer / merge / cancel controls, each gated by role and only shown when the checkpoint matches. Replace the placeholder callout in `WorkItem.tsx:39` ("Approvals arrive with the orchestrator in Phase 3") with the live actions, and update the corresponding E2E assertion.

`components/AttentionList.tsx`: the caller's open attention items, with resolve/undo; add an attention group to `Home.tsx`.

Register `/runs/:uid` in `App.tsx`. Add query keys and `useFactoryEvents` invalidations for `run.*`, `attention.*`, `pr.updated` in `lib/queries.ts`.

- [ ] **Step 4: Verify and commit**

Run: `npx playwright test tests/e2e/run-lifecycle.spec.ts tests/e2e/gates.spec.ts && npm run typecheck && npm run lint`
Expected: PASS, clean.
Commit: `feat: add the run timeline, attention inbox, and work-item gates UI`

---

## Task 10: Extend the demo seed with runs, artifacts, and PRs

**Files:**
- Modify: `src/core/seed.ts`
- Test: `tests/unit/seed-domain.test.ts` (extend)

**Interfaces:**
- Consumes: the run/artifact/PR cores.
- Produces: the 8 seeded work items backed by real runs and records; idempotent.

- [ ] **Step 1: Write the failing test**

Extend `tests/unit/seed-domain.test.ts`:
- After `seed`, `wi_demo_1` has an `INPROGRESS`/`SUCCEEDED` REVIEW run and an open PR; `wi_demo_2` has a SPEC run and a pending `spec_reviews` row; `wi_demo_4` has a `QUESTION` and a pending `questions` row; `wi_demo_5` has a `FAILED` run and a `FAILED` attention item.
- Every work item's `stage`/`status`/`checkpoint` is unchanged from Phase 2 (the seed must not silently move the demo).
- Running `seed` twice leaves run/event/artifact/PR counts identical.

- [ ] **Step 2: Run the test and verify it fails**

Run: `npx vitest run tests/unit/seed-domain.test.ts --reporter=dot`
Expected: FAIL — no run rows.

- [ ] **Step 3: Extend the seed**

Back each demo work item with the runs its checkpoint implies, using the run/artifact/PR cores inside the seed transaction, and set `conversations.run_id` on the seeded messages that reference a run. Keep the seed idempotent (guard on existing `runs` for the demo work items). Do not run the worker during seeding; write terminal/`INPROGRESS` rows directly to match the Phase 2 checkpoint state, and attach the artifacts the UI renders (findings, diff, test output, spec, review report).

- [ ] **Step 4: Verify and commit**

Run: `npx vitest run tests/unit/seed-domain.test.ts --reporter=dot && npm test && npm run typecheck && npm run lint`
Expected: PASS, clean; no Phase 1/2 test regressions.
Commit: `feat: back the demo work items with runs, artifacts, and PRs`

---

## Task 11: Phase 3 acceptance record and full verification

**Files:**
- Modify: `README.md`, `HANDOFF.md`
- Create: `docs/PHASE_3_ACCEPTANCE.md`

**Interfaces:**
- Consumes: the completed Phase 3 API, worker, harness, and UI.
- Produces: a repeatable acceptance record and a clean full-suite run.

- [ ] **Step 1: Update the README**

Add a `Phase 3: Orchestrator` section: the run lifecycle, the demo harness, local Git worktrees, the human gates, and the run/attention routes. Note that live harnesses arrive in Phase 6 and that merging is a human action. Add the reset recipe for `data/workspaces` and `data/artifacts`.

- [ ] **Step 2: Write the acceptance record**

Create `docs/PHASE_3_ACCEPTANCE.md` with: scope delivered; the automated-check table (typecheck, lint, unit/API, build, E2E, production smoke); manual checks (run a work item end to end, approve a spec, answer a question, review and merge a PR, cancel a run, confirm a real commit/diff exists in the worktree); and known limits (live harnesses, Computer Use, remote runners, multi-repo PR fan-out beyond the seeded case).

- [ ] **Step 3: Run the full verification**

```bash
npm run typecheck
npm run lint
npm test
npm run build
npm run test:e2e
```

Expected: all exit 0. The suite includes the Phase 1 foundation tests, the Phase 2 domain tests, and the Phase 3 lifecycle, queue, harness, Git, worker, run, gate, and attention tests.

- [ ] **Step 4: Smoke the production server**

```bash
npm run build
PORT=3000 APP_URL=http://localhost:3000 npm start
```

Then `curl -fsS http://localhost:3000/api/health` (expect `{"status":"ok",...}`) and confirm the worker starts and `recoverStaleRuns` runs without error. Create a work item via the UI and confirm the run advances. Stop the server.

- [ ] **Step 5: Update HANDOFF.md and commit**

Set status to "Phase 3 complete", refresh the branch/HEAD and verification lines, and point "next work" at Phase 4 (Intake). Commit: `docs: record Phase 3 acceptance and verification`.

---

## Self-Review

Before handing the plan to an implementer:

- [ ] Every task has a failing test first and a command that proves it passes.
- [ ] `transitionWorkItem` is the only writer of `stage`/`status`/`checkpoint`; no route or harness updates those columns directly.
- [ ] `assertCanApproveSpec` and `assertCanMerge` are called on the gate routes and reject agent identities; a test proves the 403.
- [ ] The queue respects the global (3) and per-factory (2) caps and the one-active-stage-run-per-work-item guard; claims are atomic.
- [ ] Stale `INPROGRESS` runs are recovered on startup with an event and an attention item.
- [ ] The demo harness produces a real commit, a real diff, and real test output; a test mutates the worktree and sees the diff change.
- [ ] No secret plaintext reaches a run event, artifact, conversation, audit row, or SSE payload.
- [ ] Worktrees are removed after terminal runs unless `KEEP_WORKSPACES=true`; `git worktree list` is clean after a failed run.
- [ ] Merge is human-only and conflict-safe (abort, keep the PR open, surface the conflict, never force-push).
- [ ] The seed stays idempotent and does not move the demo work items off their Phase 2 checkpoints.
- [ ] Live harnesses report unavailable; nothing presents simulated behavior as a live model.
- [ ] Phase 1 and Phase 2 tests still pass; the E2E copy assertion for the replaced work-item callout is updated in the same task.
- [ ] The plan has no placeholders, TODOs, or unimplemented route links after Task 11.

---

## Execution Handoff

Two execution options:

1. **Subagent-driven development** — dispatch one implementer per task, review each task, fix issues, then move on. This is the Phase 1 and Phase 2 method and the recommended one.
2. **Inline execution** — implement the tasks in this session with checkpoints for review.

Create `feat/phase-3-orchestrator` from `main` after the Phase 2 PR merges.
