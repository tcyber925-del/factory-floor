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

A **synthetic** identity — a seeded, demo, or test user — is not a real person. Provenance
lives in `users.is_synthetic`, mapped to `AuthUser.isSynthetic`. In live mode
(`LIVE_MODE=true`), `src/core/rbac.ts` rejects it in `canMerge`, `canApproveSpec`, and
`assertHumanActor`, so it cannot satisfy a human-only gate — even when `DEMO_MODE=true`. Only
non-live demo mode (`DEMO_MODE=true` **and** `LIVE_MODE=false`) allows it, and the server passes
that decision explicitly as `allowSynthetic: allowsSyntheticActors(config)`. The helper is the
single place that keys the exception off both flags; no route may pass `config.demoMode`
directly. Agent identities are rejected in every mode.

A live deployment needs a real human operator, because a fresh live database has no users and
an upgraded demo database has only synthetic ones. `npm run operator:create` inserts an
`is_synthetic=0` user with a team membership and audit rows; see
[commands.md](commands.md#provision-a-real-operator). Never infer the mode or the provenance
from a display name, an email pattern, or a role.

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

Migration backfills that change authorization state are not exempt: they write their own
`audit_log` rows inside the migration transaction. `0012_v1_users_is_synthetic.sql` records one
`migration.0012.user.synthetic` row per user it marks synthetic, and the seed records
`seed.user.marked_synthetic` when it upgrades an existing demo row.

The `0012` upgrade uses an **ID-format carve-out**, not email-only inference. It marks the
canonical demo IDs (`usr_ada`, `usr_lin`, `usr_sam`, `usr_vic`), the users named by
`seed.user.created` audit rows, and legacy demo-email rows whose id is not a 30-character `usr_`
ULID. Operator-created ids are 30-character `usr_` ULIDs, so a real operator who uses a demo
address stays real. SQL cannot run the ULID regex, so the migration approximates the check with
`length(id) != 30`; `ensureUser` uses `isPrefixedUlid(id, 'usr_')` on the next demo seed. A legacy
non-ULID fixture is marked synthetic and audited `seed.user.marked_synthetic`.

One deliberate carve-out in `0012` keeps the general audit rule intact:

- **Deterministic migration audit IDs.** The backfill writes
  `aud_mig0012_<user-id>` rather than a prefixed ULID because SQL cannot generate a ULID. The
  stable ID names the migration and makes a replay traceable; it is the documented exception to
  the `newId.audit()` format. `docs/agents/typescript-and-conventions.md` also records it beside
  the ULID rule.

### Derived projections are exempt (decided: ENG-135)

A **derived projection** may skip `audit_log` rows when it meets both conditions:

1. Every value it writes is computed from rows that are themselves audited, so the
   mutation is reconstructable from the audit log alone; and
2. The rebuild that produced it is recorded **once** — a single row naming the projection, the
   range rebuilt, and the trigger — rather than one row per projected value.

Exactly two writes qualify today, both Phase 5: the `metrics_daily` cache rebuild/upsert and
automatic `scorer_results` sampling. Both would otherwise write one row per scheduler tick, which
buries the user-initiated mutations the audit log exists to make attributable.

Every **user-initiated** mutation is audited regardless: scorer CRUD, on-demand dispatch,
benchmark launch and cancel, proposal creation. The exemption never extends to a write whose
input is a request body.

This carve-out does not loosen the primary rule. If you cannot state both conditions for a new
projection, audit it. Any projection added beyond the two named above needs its own entry in this
section.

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
