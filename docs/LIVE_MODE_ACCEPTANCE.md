# Live Mode Acceptance — Evidence for the Wave 6 Claims

> Provenance: measured on 2026-12-08 on branch `issue/135-live-mode-acceptance`, based on
> `main` at `d8ed313c1f75651d8440808ec4edb99fdb4b8082` (Node v24.22.3, npm 12.2.2). Every
> result below was run for this record; nothing is inferred from a design document or a unit
> test that uses a stubbed transport. The OpenHands probe row and the fifth live harness were
> added on 2026-12-09; the rest is the 2026-12-08 record.

This record is the Wave 6 acceptance record for live mode (#117, #135). It states what was
actually exercised, what was not, and why. A claim is only marked **recorded** when this run
produced the row or artifact it describes. Everything else is marked **not exercised** with the
measured reason. No simulated or stubbed result is presented as a live run.

The record does not claim Wave 6 is fully proven. The harness-run and model-judge claims remain
open until an operator with the missing credentials records them; this environment could only
prove the GitHub outbound path and the gates.

## Verdict

| Claim | Status | Evidence |
|---|---|---|
| One recorded run per live harness, with artifact ids and the commit it ran against | **Not exercised** for every harness | Only `openhands` passed its credential probe; no harness produced a recorded run. No artifact id or run commit is claimed. See "Recorded runs per live harness". |
| One judge result produced by a model, with the scorer and run ids | **Not exercised** | `OPENAI_API_KEY` is unset, so the live judge never left the deterministic path. No scorer id, run id, or result id is claimed. See "Judge". |
| One `SENT` and one `FAILED` outbox row, with the redacted error | **Recorded** | GitHub comment sender: `obx_01M9BA7VC9QJY085BZYWMGY7BC` (`SENT`) and `obx_01M9BA7W7BFJC2J04RPRRJG89T` (`FAILED`, `GitHub rejected the comment with status 404: Not Found`). See "Outbound". |
| Every gate command's result stated as measured | **Recorded** | `typecheck`, `lint`, `test`, `build`, and `test:e2e` were run on this branch. See "Gates". |
| Anything that could not be exercised for want of a credential is recorded as not exercised, with the reason | **Recorded** | Credentials and CLIs are listed in "Environment"; each missing capability names the probe's own reason. |

The honest summary is that this environment could exercise the outbound sender and the gates, and
could not exercise a model. That is the result; it is not a pass for the harness or judge claims.

## Environment

Measured with `LIVE_MODE=true` and the ambient environment. Secret values were never printed,
stored in this file, or written to a repository path. The guard scans for the known provider token
shapes; that scan is a heuristic, not a proof that an unrecognized credential shape is absent.

| Input | State | Read by |
|---|---|---|
| `GITHUB_TOKEN` | set | Live forge push/PR and the GitHub comment sender |
| `OPENAI_API_KEY` | unset | `openai` harness, live judge, credential probe |
| `OPENAI_MODEL` | unset | `openai` harness |
| `ANTHROPIC_API_KEY` | unset | `anthropic` harness, credential probe |
| `ANTHROPIC_MODEL` | unset | `anthropic` harness |
| `OPENHANDS_API_KEY` | set | `openhands` harness, credential probe |
| `SLACK_BOT_TOKEN` | unset | Slack outbound sender |
| `claude` on `PATH` | absent | `claude-code` harness |
| `codex` on `PATH` | absent | `codex` harness |

The probe was run through the same functions the worker uses (`getHarness(...).isAvailable()` and
`probeJudge()`), not by inspecting the code:

```json
{
  "openai": {
    "available": false,
    "reason": "OPENAI_API_KEY is not set; configure it to run the OpenAI-compatible harness."
  },
  "anthropic": {
    "available": false,
    "reason": "ANTHROPIC_API_KEY is not set; configure it to run the Anthropic harness."
  },
  "claude-code": {
    "available": false,
    "reason": "The `claude` binary is not on PATH; install Claude Code and make sure `claude` is executable on PATH."
  },
  "codex": {
    "available": false,
    "reason": "The `codex` binary is not on PATH; install the Codex CLI and make sure `codex` is executable on PATH."
  },
  "openhands": {
    "available": true
  },
  "judge": {
    "available": false,
    "reason": "OPENAI_API_KEY is not set; configure it to run the live judge."
  }
}
```

One control request was made to the only reachable OpenAI-compatible host. A POST to
`https://models.github.ai/inference/chat/completions` returned HTTP 200 with
`content-type: text/plain` and the body `OK` for a plain prompt, a tools request, and a
`response_format: json_object` request. It is a stub, not a model, so it was not used as evidence
and no harness or judge run was attempted against it.

## Recorded runs per live harness

No harness produced a run in this environment, so this table has no artifact ids and no run
commits. The "Commit it ran against" column says `none` on purpose; filling it would invent a
result.

| Harness | Status | Reason measured | Artifact ids | Commit it ran against |
|---|---|---|---|---|
| `openai` | **Not exercised** | `OPENAI_API_KEY` and `OPENAI_MODEL` are unset; the probe returns unavailable. | none | none |
| `anthropic` | **Not exercised** | `ANTHROPIC_API_KEY` and `ANTHROPIC_MODEL` are unset; the probe returns unavailable. | none | none |
| `claude-code` | **Not exercised** | The `claude` binary is not on `PATH`; the probe returns the install remediation. | none | none |
| `codex` | **Not exercised** | The `codex` binary is not on `PATH`; the probe returns the install remediation. | none | none |
| `openhands` | **Not exercised** | The probe reports available, but no conversation was launched for this record: a live run creates a Cloud sandbox and spends the operator's quota, which is outside this issue's scope. | none | none |

The harness implementations and their evidence contract are covered by unit tests against
stubbed transports, which passed in the gate: `tests/unit/live-openai.test.ts`,
`tests/unit/live-anthropic.test.ts`, `tests/unit/live-cli.test.ts`,
`tests/unit/live-openhands.test.ts`, and `tests/unit/live-tools.test.ts`. Those tests prove the
code paths; they are not a recorded live run and are not counted as one here.

The `openhands` harness delegates the whole task to one OpenHands Cloud app conversation
(`src/core/harness/live/openhands.ts`), polls the start task and the conversation under the shared
15-minute cap, then reads the diff, commit, test output, and pull request from the conversation's
sandbox. A recorded run would add the conversation id, the commit SHA, and the non-draft pull
request URL to this table.

What a recorded run would add, once a credential exists: a terminal `runs` row with the harness
id, a non-null `commit_sha`, and the `DIFF`, `TEST_OUTPUT`, and `LOG` rows in `artifacts` (the
worker persists them through `createArtifact`, `src/core/artifacts.ts`). This record does not claim
any of those rows exist.

## Judge

**Not exercised.** The live judge runs only when `LIVE_MODE=true` and the scorer has a `model`
(`scorerUsesLiveJudge`, `src/core/scorers.ts`). It then calls the OpenAI-compatible chat
completions API through `src/core/live/judge.ts`, which requires `OPENAI_API_KEY`. That key is
unset, so every scorer stayed on the deterministic judge and no model-produced verdict exists.

- Scorer id: none claimed.
- Run id: none claimed.
- Result id: none claimed.
- Classification, score, and reasoning: none claimed.

The judge's persistence, redaction, and failure domains are covered by
`tests/unit/live-judge.test.ts` and `tests/unit/live-redaction.test.ts`, which passed in the gate
against stubbed transports. They are not a model-produced verdict and are not counted as one here.

## Outbound

This is the one live capability the environment could exercise. Two real GitHub API calls were
made through the production selection and recording path — `selectSender` from
`src/core/live/senders.ts`, then `recordOutbound` from `src/core/outbox.ts` — against
`tcyber925-del/factory-floor`. The rows were written to a scratch in-memory SQLite database by a
one-off script; the durable evidence is the comment URL and the measured row output below.

| Row | Provider | Status | Error stored | Evidence |
|---|---|---|---|---|
| `obx_01M9BA7VC9QJY085BZYWMGY7BC` | `github` | `SENT` | `null` | [issue #135 comment 7524723889](https://github.com/tcyber925-del/factory-floor/issues/135#issuecomment-7524723889) |
| `obx_01M9BA7W7BFJC2J04RPRRJG89T` | `github` | `FAILED` | `GitHub rejected the comment with status 404: Not Found` | A send to issue `999999999`, which does not exist |

Measured output (`measuredAt` `2026-12-08T17:11:53.463Z`):

```json
{
  "sent": {
    "id": "obx_01M9BA7VC9QJY085BZYWMGY7BC",
    "status": "SENT",
    "error": null,
    "conversationId": "conv_01M9BA7W76A265FT8G78NVGS6P"
  },
  "failed": {
    "id": "obx_01M9BA7W7BFJC2J04RPRRJG89T",
    "status": "FAILED",
    "error": "GitHub rejected the comment with status 404: Not Found",
    "conversationId": "conv_01M9BA7WFMY25H15682WE5F9VQ"
  }
}
```

The `FAILED` error is the stored, redacted form: `recordOutbound` runs the caught error through
`redact(message, [token])` before persisting it (`src/core/outbox.ts`); the outbound body itself is
persisted verbatim. The token does not appear in the row, the message metadata, or this file, and
the guard scans for the known provider token shapes. The Slack sender was **not exercised**
because `SLACK_BOT_TOKEN` is unset; the provider-specific senders and the selection rules are
covered by `tests/unit/live-senders.test.ts` and `tests/unit/outbox.test.ts`.

The one-off script and its in-memory database are not committed, so the `FAILED` row and its
stored error cannot be re-derived from this repository. That is a reproducibility limit of this
record. The `SENT` row is externally verifiable at the comment URL.

## Forge pull requests

**Not exercised.** `forgePrEnabled` (`src/core/live/forge.ts`) needs live mode, a token, a
`GITHUB` code forge, and an https GitHub clone URL. The token is present, and the seed writes
clone URLs of the form `https://github.com/acme/<name>.git` (`src/core/seed.ts`). Those name
repositories this environment does not own: a live attempt would send the token to a third-party
repository and push a branch there. The only safe target would be this repository, which would
mean pushing a branch and opening an extra pull request outside this issue's scope. The local
path remains the behaviour, which is why the feature matrix keeps the GitHub row Partial.

## Gates

Every command below was run on this branch after the record and its guard test were added. Exit
codes and counts are the measured output, not a summary from an earlier phase.

| Command | Result |
|---|---|
| `npm run typecheck` | exit 0, no diagnostics |
| `npm run lint` | exit 0, no warnings |
| `npm test` | exit 0, **1263 tests in 95 files**, all passed |
| `npm run build` | exit 0; Vite built `dist/web`, then `tsc --noEmit` passed |
| `npm run test:e2e` | exit 0, **41 passed** (1.2 m) |

`npm run build` also runs `tsc --noEmit`. The E2E command ran the Playwright suite with the
repository's own `playwright.config.ts`; the browser was installed with
`npx playwright install chromium` (Chromium 1254) for this run.

The record is guarded by `tests/unit/live-mode-acceptance.test.ts`: it checks that this file
exists, that every cited path under `src/`, `tests/`, `docs/`, `fixtures/`, `schemas/`, `sdk/`,
`scripts/`, or `.github/` resolves, that the five harness ids and the judge section are present,
and that the outbox ids keep their `obx_` shape. It does not assert that the gates passed, so a
failing gate is still visible in the command output.

## What is still needed

To turn the **not exercised** rows into recorded runs, an operator with the credentials runs the
acceptance again with:

- `OPENAI_API_KEY` and `OPENAI_MODEL` set, for the `openai` harness and the live judge.
- `ANTHROPIC_API_KEY` and `ANTHROPIC_MODEL` set, for the `anthropic` harness.
- `claude` or `codex` installed on `PATH`, for the two CLI harnesses.
- An operator who accepts the Cloud quota cost runs the `openhands` harness with
  `OPENHANDS_API_KEY` set; the key is present in this environment, but no conversation was
  launched for this record.
- `SLACK_BOT_TOKEN` set, for the Slack outbound row.
- A repository the operator owns, with an https GitHub clone URL, for the forge path.

Until then this record says the harness and judge claims are unproven in this environment. The
outbound claim is proven for GitHub and unproven for Slack.
