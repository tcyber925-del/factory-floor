# Domain invariants

These are correctness rules enforced in code. Each one has tests; breaking one is a behaviour
regression, not a style question.

## `transitionWorkItem` is the single writer of stage state

`src/core/work-items.ts` `transitionWorkItem` is the only code path allowed to update
`work_items.stage`, `.status`, and `.checkpoint`. No route, harness, scheduler, or seed path
writes those columns directly.

Other functions that update `work_items` — the field patch at `work-items.ts:181`, `bumpRevision`
at `:349` — touch only non-stage columns (`title`, `priority`, `labels`, `revisionCount`), which is
why they are not violations. If you add a writer, either go through `transitionWorkItem` or stay
strictly within the non-stage columns.

## RBAC is server-side on every route

`src/core/rbac.ts`:

- `resolveRole` returns `factoryRole ?? teamRole ?? null` — a factory role beats a team role.
- `effectiveRole` treats an **explicit `null`** as "deny", and only an **absent** role falls back
  to the actor's team roles. Preserve that distinction; collapsing it grants unintended access.
- No role means no access.

## Agents can never merge or approve

`assertCanMerge` and `assertCanApproveSpec` reject agent actors with `403`. An agent API key
inherits its owner's roles, so a role check alone would let an agent act for a human — the actor
type check is what actually enforces the rule. Answering gate questions and cancelling items are
likewise human decisions.

## Audit log

Every mutation writes an `audit_log` row **in the same transaction**, via `writeAudit(tx, …)`
from `src/core/audit.ts`.

Known exceptions, all deliberate and all verified in source:

| Site | Why |
|---|---|
| `src/core/run-events.ts` `recordRunEvent` | Append-only run event log; the run's own audit rows carry the durable record |
| `src/core/outbox.ts` | Outbound message queue, written inside the caller's audited transaction |
| `src/core/auth.ts` `createApiKey`, `createSession` | Auth primitives; the routes that call them (`routes/api-keys.ts`) write the audit row |
| `src/core/defaults.ts` `createDefaultAgents` | Seeding part of factory creation, inside the audited factory-creation transaction |

The pattern: a low-level primitive may skip auditing when its caller audits. If you add a new
mutating primitive, either audit it or document which audited caller owns the row.

The exemption above covers audited-primitive-vs-caller only. Whether **derived projections** (the
`metrics_daily` cache rebuild and automatic `scorer_results` sampling) are exempt too is an open
policy decision tracked as **ENG-135** — see `docs/agents/status.md`.

## Definitions are the source of truth

- In `definitionMode: 'WARP'` (the schema default), the definition tree is authoritative.
- Jobs with `source = DEFINITION` — automations, schedules, webhooks — are **read-only through the
  API**: updates and deletes return `409`, as does any schedule mutation on such an automation.
  Only the definition apply path (`src/core/definitions/apply.ts`) writes them.
- Import is all-or-nothing.
- Secrets are encrypted AES-256-GCM (`src/core/crypto.ts`).

## Webhook auth ordering

Webhook credentials are verified over the **raw bytes before the body is parsed**. A rejected
body is recorded as a delivery outcome, never returned as a `400` first. This ordering is
load-bearing and was a bug fix — do not "tidy" it into parse-then-verify.

`SLACK_SIGNATURE` and `NONE` appear in `WebhookAuthMode` but are not settable; Slack deliveries
arrive on the provider route, which verifies its own scheme.

## One active advancing run per work item

Do not introduce a second concurrent stage-advancing run for the same work item.

## Brand and asset rule

This is an independent reconstruction. Do not add Warp assets, fonts, icons, prompts, or copy.
Use Lucide icons with original labels, and let fonts fall back to system fonts.
