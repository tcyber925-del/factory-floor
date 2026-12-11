# TypeScript and code conventions

ESM (`package.json` has `"type": "module"`). One `tsconfig.json` at the root; target ES2023,
module ESNext, `moduleResolution: Bundler`.

TS is strict, and two extra flags change how ordinary code reads:

- `noUncheckedIndexedAccess` — every index or element access returns `T | undefined`. Do not
  assert it away with `!` unless you have just established the invariant.
- `noImplicitOverride` — overriding a base-class member requires the `override` keyword.

Lint is `eslint .` with `typescript-eslint` recommended. Unused arguments are allowed only when
the name starts with `_`. There is no Prettier in this repo.

## Identifiers

Two id systems coexist, and using the wrong one breaks Warp compatibility:

- **Primary keys (`id`) are prefixed ULIDs**, built by the `prefixed()` helper in
  `src/core/ids.ts` (`wi_01M8…`, `run_01M8…`, `fac_01M8…`). Use `newId.<thing>()`.
- **`uid` columns are UUID v4** (`src/core/ids.ts` `uuid()`, i.e. `randomUUID()`), because they
  are exposed to Warp-compatible clients.

`uid` format per table, verified in source:

| Prefix | UUID v4 | Note |
|---|---|---|
| `factories`, `work_items` | yes | Warp-compatible |
| `runs`, `artifacts`, `pull_requests` | yes | |
| `automations`, `automation_schedules`, `webhook_endpoints`, `webhook_deliveries`, `outbox_messages` | yes | |
| `agents` | yes | fixed; see below |

`agents` was the lone exception: it received a prefixed ULID (`uid: newId.agent()`) from a
copy-paste slip in the row insert, so `toAgentDto`'s `{...row}` spread returned an `agt_…` value
to API clients while every other `uid` was UUID v4. It went unnoticed because the uuid-format
assertions covered factories but not agents. All three insert sites (`src/core/defaults.ts`,
`src/core/definitions/apply.ts`, `src/server/routes/factory-config.ts`) now use `uuid()`, and
`tests/api/factory-config.test.ts` asserts the shape for each default agent so it cannot regress.

Keep the rule absolute: every `uid` column is UUID v4.

Primary keys are prefixed ULIDs, with one deliberate exception: the `0012` backfill writes
`aud_mig0012_<user-id>` audit IDs because SQL cannot generate a ULID. The deterministic value
keeps a migration replay traceable. `docs/agents/domain-invariants.md` records the same exception
beside the audit rule.

## Data shapes

- Timestamps are ISO 8601 UTC **strings**, not `Date` objects.
- Money is **integer cents** (`cost_cents`, `costCents`).
- JSON-ish columns (`labels`, `settings`, `metadata`, `scopes`) are serialized to `TEXT`; parse at
  the boundary, not in every reader.

## Errors

All API failures go through `AppError` and serialize as:

```json
{ "error": { "code": "…", "message": "…", "details": … } }
```

Use the existing code vocabulary (`not_authorized`, `conflict`, `invalid_request`,
`resource_not_found`, `authentication_required`) instead of inventing new strings.

## Tests

`tests/unit`, `tests/api`, and `tests/e2e` (Playwright). Vitest has no per-file setup hook shared
across suites; each test builds its database with `createDb`:

```ts
const { sqlite, db } = createDb(':memory:');
migrate(sqlite);   // note: migrate takes the raw sqlite handle
```

Use `:memory:` or a temp dir. Seeds that need teams or users insert them directly via `sqlite`
(see `tests/unit/work-items.test.ts`). Never point a test at `./data/factory.db`. The only
references to that path in `tests/` are assertions about the *default config value* in
`tests/unit/config.test.ts`, which is the correct and only acceptable form.

Tests assert `uid` shapes with `/^[0-9a-f]{8}-…-4[0-9a-f]{3}-…$/`; keep new `uid` values
UUID v4 so those stay meaningful.
