# Phase 4 Acceptance — Intake

Phase 4 makes work arrive from a source other than a human typing into the web chat. This
record states what shipped, how it is verified, and what is deliberately absent.

Landed on `main` as two PRs: #10 (`feat/phase-4-intake-core`, squash-merged as `7881ae6`) and
#13, which merges `feat/phase-4-intake-core` onto `main` for the surface half. #11 had been
merged into its stacked base rather than `main`, so the surface half needed a real merge — the
trees matched but the squash-merge SHA diverged, so a fast-forward was not possible.
Plan: `docs/superpowers/plans/2026-11-24-intake.md`.
Spec: `docs/superpowers/specs/2026-11-11-warp-software-factory-clone-design.md` (§11, §12, §22).

## Scope delivered

**Automations as records.** Migration `0004` adds `automations`, `automation_schedules`,
`webhook_endpoints`, `webhook_deliveries`, and `outbox_messages`. An automation names a provider
and event, carries a JSON filter tree, and holds the prompt that becomes the work item's body.
Every row is owned by a factory. `enabled` on the automation is the on/off switch; `paused` on
its schedule suppresses firing without deleting the cron.

**The matcher.** `matchesFilters` is a pure function over the filter tree, so it needs no
database, clock, or network. It implements `in`, `not_in`, `exists`, the plain-array shorthand,
nested objects, arrays of objects, and ANDed operators, with depth, leaf-count, and
value-length limits plus the two specified validation rejections. It is the only code that
decides whether an event starts work.

**One funnel.** `enqueueFromEvent(event)` normalizes a raw payload to a `FactoryEvent`, matches
it against the factory's enabled automations, and creates a work item at stage `TRIAGE` with
`source_type` set. Intake does not bypass `transitionWorkItem`, which remains the single writer
of `stage`/`status`/`checkpoint`. Deduplication is by delivery identity: a redelivered webhook
creates no second work item, and a follow-up on a thread that already owns one appends to it.

**Provider normalizers.** GitHub, Slack, Linear, Jira, GitLab, Azure DevOps, and Teams each
normalize onto the filter fields §11.3 matches. Signature verification runs before parsing, so a
malformed payload from an authenticated source creates nothing.

**The scheduler.** Five-field UTC cron plus the descriptors, parsed with `cron-parser`. A
15-second ticker beside the run worker claims due schedules in a `BEGIN IMMEDIATE` transaction,
exactly as the run queue claims runs, so two ticks at the same instant produce one work item. A
fired schedule creates an item with `source_type=SCHEDULE` and advances `next_run_at`.

**Delivery log links work.** Each entry records its outcome, time, and delivery id, and an
accepted delivery that started work names the work item, joined from `source_ref.deliveryId`. The
log is read through `GET /api/app/factories/:uid/webhooks/:webhookUid/deliveries`, which is
factory-scoped and RBAC-checked.

**Custom webhook ingress.** `POST /webhooks/w/:uid` and `POST /webhooks/w/:uid/:token` accept a
bearer token, a URL token compared as a hash in constant time, or a provider signature. The
implemented HMAC schemes are GitHub (`sha256=`), Stripe (`t=...,v1=...`), Standard Webhooks/Svix,
Vercel, Sentry, and PagerDuty; a missing header, a stale timestamp, an unknown scheme, or an
unconfigured secret all fail closed. Authentication is verified over the exact received bytes
*before* the body is parsed, so an unauthenticated caller cannot tell a bad body from a bad
credential. The 60/minute in-memory token bucket and the 256 KB body limit are enforced, every
attempt records a delivery outcome, and the log keeps the most recent 100 per endpoint. A token is
stored only as `sha256(token)` and is shown once at creation.

**The outbox.** `outbox_messages` records outbound attempts. In demo mode a row is written with
status `SIMULATED` and surfaced in the work-item conversation; it is never sent. A real-token
attempt records its failure rather than swallowing it.

**Automations as definitions.** In WARP mode the definition tree is the source of truth:
`applyDefinitionTx` writes automations and webhook sources from `automations/<name>/automation.md`
and `webhooks/<name>.yaml`. A `DEFINITION`-sourced automation or webhook is read-only through the
API: create is unaffected, but update and delete both return `409`, and so does creating, updating,
or deleting a schedule on a `DEFINITION` automation. Without that, a UI edit would silently
disappear on the next apply — the write would look accepted and then be reverted.

**API and UI.** Automation, schedule, and webhook endpoint routes, all RBAC-enforced server-side
with an `audit_log` row per mutation. The UI adds an automation list and detail page (with
inline schedule editing and a next-run preview), a webhook list and detail page (with the
delivery log), an intake summary on the factory overview, and nav links.

**Seed.** The demo seed keeps its idempotency and adds a short delivery history per endpoint —
one accepted with its payload, plus an unauthorized and an invalid-JSON rejection with metadata
only — so the intake UI is not empty on first run.

## Deviations from the plan

Recorded because the plan's stated shape and the delivered behaviour differ. Each one is
deliberate, and each is covered by a test.

- **Auth verifies before parse (plan Task 5 Step 3 already specified this order).** The first
  implementation let Fastify's JSON parser reject a malformed body before the handler checked the
  credential, which made `INVALID_JSON` unreachable and gave an unauthenticated caller a parse
  oracle. The parser now keeps bytes and the handler parses after `verifyWebhook`. Provider routes
  do the same; Slack's unsigned `url_verification` handshake is the single pre-verification read.
- **`SLACK_SIGNATURE` and `NONE` are declared but not settable.** `WebhookAuthMode` names five
  modes; endpoint creation accepts `BEARER`, `URL_TOKEN`, and `GITHUB_SIGNATURE`, and the verifier
  implements the provider signature schemes. Slack deliveries arrive on the provider route, which
  verifies its own scheme. The two extra names are display-level only.
- **Delivery log links the work item it started.** Plan Task 9 Step 3 asks for this. Intake stores
  the delivery id in `source_ref`, so the endpoint log joins on it and returns `workItemUid`.
- **`GET /api/app/webhooks/:uid/deliveries` was removed.** It predated the factory-scoped route,
  skipped `authorizeFactory` (any signed-in user could read any endpoint's log), and returned a
  second shape of the same data. The UI never called it.
- **`DEFINITION` read-only covers every mutation, not just delete.** Patch on an automation or
  webhook, and any schedule mutation on a `DEFINITION` automation, now return `409`. Before that,
  those writes were accepted and then silently reverted by the next definition apply.

## Automated checks

All commands run from the repository root. Record the observed result, not the expectation.

| Check | Command | Result |
|---|---|---|
| Typecheck | `npm run typecheck` | exit 0 |
| Lint | `npm run lint` | exit 0, 0 problems |
| Unit + API tests | `npm test` | 53 files, 627 tests passing |
| Production build | `npm run build` | exit 0 |
| E2E | `npm run test:e2e` | 33 tests passing |
| Production smoke | `PORT=3000 APP_URL=http://localhost:3000 npm start` then `curl -fsS http://localhost:3000/api/health` | `{"status":"ok","db":"ok","worker":"idle","scheduler":"idle",...}` |

Phase 4's own coverage:

| Area | Test file | Tests |
|---|---|---|
| Matcher (§11.3) | `tests/unit/matcher.test.ts` | 29 |
| Envelope, normalizers, continuation | `tests/unit/intake.test.ts` | 17 |
| Scheduler (§11.4) | `tests/unit/scheduler.test.ts` | 25 |
| Webhook auth, bucket, delivery log (§11.5) | `tests/unit/webhook-delivery.test.ts` | 16 |
| Webhook auth schemes | `tests/unit/webhook-auth.test.ts` | 44 |
| Webhook ingress routes | `tests/api/webhooks.test.ts` | 13 |
| Automation routes | `tests/api/automations.test.ts` | 10 |
| Schedule routes | `tests/api/schedules.test.ts` | 8 |
| Webhook endpoint routes, delivery log | `tests/api/webhook-endpoints.test.ts` | 16 |
| Provider webhook routes | `tests/api/intake.test.ts` | 35 |
| Intake UI | `tests/e2e/intake.spec.ts` | 6 |

The E2E suite also still covers the Phase 1–3 specs. `tests/e2e/intake.spec.ts` checks that the
factory overview shows the intake group, an editor can create an automation and reach its detail
page, a schedule can be added and previews its next run, a malformed cron expression is rejected
before the request, a webhook's URL token is shown exactly once and never again, and a viewer can
read automations but sees no create control.

If Playwright's bundled browser is unavailable on a host that has a system Chromium, point the
runner at it rather than skipping the suite:

```bash
npx playwright test --config <config with use.launchOptions.executablePath = /usr/bin/chromium>
```

## Manual checks

Run `npm run dev` and open `http://localhost:5173`. Log in as `ada@acme.dev` / `factory` (admin),
`lin@acme.dev` / `factory` (editor), or `vic@acme.dev` / `factory` (viewer).

1. **See what intake is on.** Open Payments. The overview's Intake group shows how many
   automations and endpoints are enabled, and how many exist.
2. **Create an automation.** Automations → New automation. Give it a name, a provider, an event,
   and a prompt. It appears in the list and opens a detail page showing its filters and schedule.
3. **Edit a schedule.** On an automation of provider `schedule`, enter `0 9 * * *`. A next-run
   time appears. Save it; the schedule section shows the cron, next run, last run, and state.
   Pause and resume the schedule from the same section; pausing the schedule is separate from
   disabling the automation.
4. **Reject a bad expression.** Enter `not a cron`. An error appears before any request is sent.
5. **Create a webhook and copy its token.** Webhooks → New webhook, authentication "URL token".
   The token is shown once. Dismiss the dialog, open the endpoint, and confirm there is no way
   to read the token again. Then POST a malformed body to the endpoint without a token and
   confirm `401`, not `400` — the credential is checked before the payload is read.
6. **Read a delivery log.** The endpoint page lists the seeded deliveries, newest first, with a
   mix of accepted and rejected outcomes. A rejected delivery shows no payload. An accepted
   delivery that matched an automation shows an "Open" link to the work item it started; one that
   matched nothing says "Did not start work".
7. **Confirm the scheduler fires.** Create a `schedule`-provider automation with `* * * * *`,
   wait up to a minute, and confirm a `TRIAGE` work item appears with `source_type=SCHEDULE`.
8. **Confirm a viewer is read-only.** As Vic, open Automations and Webhooks. The lists are
   visible; no create, delete, enable, or pause control is shown.
9. **Confirm a definition-sourced automation is protected.** Open an automation that came from
   the definition tree (marked `DEFINITION`). Delete is hidden, and a direct `DELETE` or `PATCH`
   through the API returns `409` with no mutation. Adding a schedule to it also returns `409`.

## Known limits

- **Intake starts runs only the demo harness can execute.** `openai` and `anthropic` report
  `unavailable` without credentials, and `claude-code` and `codex` report `unknown` until their
  CLIs are probed in Phase 6. An intake-created work item is real and reaches `TRIAGE`; executing
  it end to end uses the demo harness.
- **Real outbound provider calls are Phase 6.** Phase 4 writes the outbox row and records the
  attempt. It does not post a real Slack reply or open a real GitHub PR through a provider API.
- **No email intake.** Spec §11.1 does not list it, and an earlier mention in `HANDOFF.md` §12
  was wrong. It is not implemented.
- **No developer surface.** `/api/v1/*`, OpenAPI, machine API keys, MCP server tools, and SDKs
  remain Phase 6.
- **Rate limit is per-process.** The 60/minute token bucket lives in memory, so it is per API
  process, not cluster-wide. A restart clears it.
- **Delivery log is trimmed per outcome class.** Each endpoint retains the most recent 100
  `ACCEPTED` deliveries and the most recent 100 of every other outcome, rather than growing
  without bound. The two classes are trimmed separately on purpose: `ACCEPTED` is the
  duplicate-detection record, so a burst of rejected traffic must not evict one — that would let
  a late provider retry look new and create a second work item.
- **Endpoint auth modes.** All three declared modes are settable and verified: `token`,
  `url_token`, and `signature`. Provider routes (Slack, Linear, GitHub, GitLab, Teams, Jira,
  Azure DevOps) do not use an endpoint's `authMode`; they verify with their own provider scheme.
