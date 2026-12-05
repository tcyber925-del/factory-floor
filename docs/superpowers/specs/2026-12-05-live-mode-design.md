# Live Mode — Design

Phase 7 closed the numbered phases of spec §22. Live mode is the post-spec work that §10.3 and
§11.6 already describe but the code has never implemented: real model harnesses, a real judge, and
real outbound calls. This document turns those two spec sections into decisions the plan can carry
task by task.

## What exists today

Everything in this table is verified in the current tree. Each row is a seam, not a bug: the demo
behaviour is deliberate and must survive live mode unchanged.

| Seam | Current state | What live mode must supply |
|---|---|---|
| `Harness` contract, `src/core/harness/types.ts:82-87` | `id` union of five literals, `isAvailable()`, `run(ctx)` returning `HarnessResult` | One implementation per live id, returning the same result shape |
| `getHarness`, `src/core/harness/registry.ts:17-23` | `demo` real; four ids return `createLiveStub` | Real objects for `openai`, `anthropic`, `claude-code`, `codex` |
| `isHarnessAvailable`, `registry.ts:31-33` | hardcoded `id === 'demo'` | Credential and CLI probing |
| Availability gate, `src/core/orchestrator/worker.ts:310-318` | unavailable harness fails the run with an `error` event | Unchanged — the gate is already correct |
| `judge()`, `src/core/scorer-judge.ts:139-234` | pure deterministic heuristic; ignores `scorer.model` and `scorer.instructions` | A model-backed judge returning `ScorerVerdict` |
| `recordOutbound()`, `src/core/outbox.ts:30-82` | `SIMULATED` unless both `token` and `send` are given; **zero production callers** | Call sites plus one `send` per provider |
| `openLocalPr()`, `src/core/pull-requests.ts:135-241` | writes DB rows only; no forge call | A forge client behind the same function |
| Config, `src/shared/config.ts:40-58` | every provider env var parsed into `RuntimeConfig` | Nothing — plumbing exists |
| `health.ts:22-28` | `configured` / `unavailable` / hardcoded `unknown` | A real probe |

No provider SDK is installed and none is needed: Node 24 has global `fetch`, and spec §10.3 requires
only chat completions, Messages API, and two CLI spawns.

## Decisions

**D1 — Live mode is opt-in and off by default.** One switch, `LIVE_MODE=false`, gates all three
capabilities. With it false, every code path behaves exactly as today and the test suite needs no
network. This is not a convenience: an unset switch that silently spends money is a defect.

**D2 — No silent fallback to demo.** When a live harness, judge, or send fails, the run records
`FAILED` with the provider's reason. It never quietly re-runs on the demo path. A fallback would
manufacture evidence that looks real, which is the one failure mode the feature matrix exists to
prevent.

**D3 — One HTTP module.** `src/core/live/http.ts` wraps `fetch` with a timeout, a JSON
encode/decode helper, and a redactor. Every live caller uses it, so retry policy, timeouts, and
secret redaction live in one place rather than four.

**D4 — Bounded tool loop.** Spec §10.3 fixes the limits: 40 steps and 15 minutes for the
OpenAI-compatible and Anthropic harnesses. `run_command` respects `ALLOW_AGENT_COMMANDS`, is jailed
to the workspace, and inherits a scrubbed environment. A harness that exceeds either limit returns
`FAILED` with a reason naming the limit, not a truncated success.

**D5 — Secrets never reach an artifact.** Provider keys are read from config, never from
`agent.secrets`, except for `claude-code` and `codex`, which §10.3 routes through
`agents.auth_secret_id`. Every error string, log line, and artifact passes through the redactor in
D3 before it is persisted, because `run_events` and `artifacts` are readable in the UI.

**D6 — Live runs produce the same evidence as demo runs.** `DIFF`, `TEST_OUTPUT`, and `LOG`
artifacts are mandatory, so the judge, the run page, and the matrix read the same shapes regardless
of who did the work.

## Waves

Each wave leaves `main` green and usable. A later wave never has to be reverted to ship an earlier
one.

| Wave | Scope | Why this order |
|---|---|---|
| 1 | HTTP module, credential probe, honest `health.ts` | Everything else depends on it, and it changes no behaviour |
| 2 | Live judge | Smallest real model path; one function, one schema that already exists |
| 3 | Outbound sends and forge PRs | The outbox already models `SENT`/`FAILED`; only the senders are missing |
| 4 | OpenAI-compatible harness with the tool loop | The largest piece; reuses D3 and D4 |
| 5 | Anthropic harness, then the two CLI harnesses | Shares the tool loop, adds a second protocol, then process spawning |
| 6 | Matrix, status, and an acceptance record | Claims move only after the code proves them |

## Risks

| Risk | Mitigation |
|---|---|
| A live run is indistinguishable from a demo run in the UI | `HarnessEvent.payload.harness` already carries the id; the run page and judge must read it, and the acceptance record must show one run of each |
| Cost surprise | `LIVE_MODE` off by default; per-run token and cost fields already exist in `HarnessResult` and are persisted |
| Prompt injection from repository content | Tools are jailed to the workspace; `run_command` honours `ALLOW_AGENT_COMMANDS`; the intake envelope already marks external payloads untrusted |
| The judge drifts from the demo judge's contract | `assertScorerVerdict` already rejects a verdict whose classification or score contradicts the scorer, and it stays on the live path |
| A flattering matrix | Wave 6 moves rows only with a test or a recorded run behind them |

## Out of scope

- Hosting MCP servers, runners, and environments (Partial rows unrelated to live mode).
- Multi-tenant authentication.
- Streaming token-level output to the UI.
- Any change to the demo harness, the demo judge, or the simulated outbox path.
