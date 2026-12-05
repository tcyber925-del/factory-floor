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

**D2 — No silent fallback to demo, and three failure domains that must not be conflated.** Nothing
quietly re-runs on the demo path; a fallback would manufacture evidence that looks real, which is the
one failure mode the feature matrix exists to prevent. But "the live call failed" means three
different things, and only the first fails a run:

| Domain | On failure | Why |
|---|---|---|
| Harness | Run `FAILED` with the provider's reason | The work did not happen |
| Scoring attempt | No `scorer_results` row; the reason is surfaced on the attempt | `maybeSample` already treats one malformed scorer as non-fatal (`src/core/scorers.ts:441`), and a bad judge must not destroy a completed run |
| Outbound send | Outbox row `FAILED` with a redacted reason; the run is untouched | Existing semantics (`src/core/outbox.ts:52-56`): a failed notification must not crash the work item's run |

**D3 — One HTTP module.** `src/core/live/http.ts` wraps `fetch` with a timeout, a JSON
encode/decode helper, and a redactor. Every live caller uses it, so retry policy, timeouts, and
secret redaction live in one place rather than four.

**D4 — Bounded tool loop and a scrubbed command environment.** Spec §10.3 fixes three limits:
40 steps and 15 minutes for the loop, and a **10-minute timeout per `run_command`**. All three are
enforced. `run_command` respects `ALLOW_AGENT_COMMANDS` and is jailed to the workspace. The child
environment is an **allowlist** — `PATH`, `HOME`, `TMPDIR`, `LANG`, `CI`, plus the values in
`ctx.secrets` — never `process.env`. The demo command helper passes no `env` option and therefore
inherits everything (`src/core/harness/demo/fixtures.ts:96-99`); copying that pattern into a live
harness would hand `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GITHUB_TOKEN`, `SESSION_SECRET`, and
`FACTORY_SECRET_KEY` to the agent's shell. A harness that exceeds a limit returns `FAILED` with a
reason naming the limit, not a truncated success.

**D5 — Secrets never reach an artifact.** Provider keys are read from config, never from
`agent.secrets`, except for `claude-code` and `codex`, which §10.3 routes through
`agents.auth_secret_id` — already decrypted into `ctx.secrets` by `loadSecrets`
(`src/core/orchestrator/worker.ts:136-142`), so a harness must never read the column or call
`revealSecret` itself. The redaction set is **both** the `ctx.secrets` values **and** the
config-resident keys (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GITHUB_TOKEN`, `SLACK_BOT_TOKEN`, …),
because those sit in `process.env` and are what a provider error body echoes back. Every error
string, log line, and artifact passes through the redactor in D3 before it is persisted, because
`run_events` and `artifacts` are readable in the UI.

**D6 — Live runs produce the same evidence as demo runs.** `DIFF`, `TEST_OUTPUT`, and `LOG`
artifacts are mandatory, so the judge, the run page, and the matrix read the same shapes regardless
of who did the work.

**D7 — No network call inside a SQLite write transaction.** `judge()` runs inside
`db.transaction` in `maybeSample` (`src/core/scorers.ts:413-434`), and `openLocalPr` runs inside one
in `self-improvement.ts:621`. Both are synchronous today, which is why the transaction is safe. A
live judge or forge call is asynchronous and must therefore happen **outside** the transaction: read
the inputs, commit, then call the provider, then write the result in a second short transaction. The
alternative — holding the write lock across a network round trip — serialises the whole worker.

**D8 — Outbound sends need the switch, not just a token.** `recordOutbound` treats a missing `send`
as `SIMULATED` (`src/core/outbox.ts:41-47`), which is the silent downgrade D2 bans. On a live path a
missing sender is a configuration error that fails the row; and `LIVE_MODE=false` never sends, even
when `SLACK_BOT_TOKEN` is set.

## Waves

Each wave leaves `main` green and usable. A later wave never has to be reverted to ship an earlier
one.

| Wave | Scope | Why this order |
|---|---|---|
| 1 | HTTP module, credential probe, honest `health.ts` | Everything else depends on it; it changes no run behaviour, only makes `/api/health` report the truth instead of `'unknown'` |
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
