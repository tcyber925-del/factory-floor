# Feature Matrix

This maps the feature groups of §25 of
[`docs/superpowers/specs/2026-11-11-warp-software-factory-clone-design.md`](superpowers/specs/2026-11-11-warp-software-factory-clone-design.md)
to what this repository actually does. Every `Where` cell is a real path in this repository.
Line numbers are deliberately omitted so the matrix does not rot when code moves;
`tests/unit/feature-matrix.test.ts` parses this file and fails if a group, status, limitation, or
cited path drifts out of shape.

Live mode is opt-in: `LIVE_MODE=false` is the default and keeps every live path unavailable, so
the demo harness, the deterministic judge, and the simulated outbox behave as they did before live
mode landed. A row is Implemented once the code and its tests have landed. The live-harness row is
Implemented because the harness is the feature: with the switch on it does the real work, and the
demo harness is a separate row. The GitHub and Slack rows stay Partial because their default
transport is still local — the live path is an addition to the simulated one, not a replacement.

Status definitions, from §25:

- **Implemented** — working in the app, with tests.
- **Partial** — modeled/visible but simplified, with the limitation stated.
- **Simulated** — behavior present with local/mock transport; real credentials optional.
- **Out of scope** — intentionally excluded, with rationale.

## Lifecycle and work items

| Feature | Status | Where | Limitation |
|---|---|---|---|
| Work item stages and transitions | Implemented | `src/core/work-items.ts` | |
| Stage-to-agent mapping and foreman policy | Implemented | `src/core/harness/demo/foreman.ts` | |
| Human gates (spec approval, questions, PR review) | Implemented | `src/core/orchestrator/gates.ts` | |
| Checkpoints | Implemented | `src/core/orchestrator/lifecycle.ts` | |
| Handoff to human merge | Implemented | `src/core/orchestrator/gates.ts` | |
| Completion and cancellation | Implemented | `src/core/work-items.ts` | |
| Inbox and attention items | Implemented | `src/core/attention.ts` | |

## Agents, models, and harnesses

| Feature | Status | Where | Limitation |
|---|---|---|---|
| Default agents | Implemented | `src/core/defaults.ts` | |
| Custom agents | Implemented | `src/server/routes/factory-config.ts` | |
| Model catalog | Implemented | `src/core/defaults.ts` | |
| Model routers (complexity and prompt) | Partial | `src/server/routes/factory-config.ts` | Routers are configurable and selectable, but a selection is never resolved to a concrete model at run time. |
| Demo harness | Implemented | `src/core/harness/demo/index.ts` | |
| Live harnesses (OpenAI, Anthropic, OpenHands, Claude Code, Codex) | Implemented | `src/core/harness/registry.ts` | |
| OpenHands definition round-trip | Partial | `src/core/definitions/build.ts` | `openhands` exports as `oz` and re-imports as `demo`, like `openai`; the vendored schema has no `openhands` value. |
| Agent authentication via attached secret | Implemented | `src/core/orchestrator/worker.ts` | |

## Factory skills

| Feature | Status | Where | Limitation |
|---|---|---|---|
| Factory-wide skills | Implemented | `src/server/routes/factory-config.ts` | |
| Agent-scoped skills | Implemented | `src/core/orchestrator/worker.ts` | |

## Automations and intake

| Feature | Status | Where | Limitation |
|---|---|---|---|
| Automations | Implemented | `src/server/routes/automations.ts` | |
| Event filters | Implemented | `src/core/matcher.ts` | |
| Schedules | Implemented | `src/core/scheduler.ts` | |
| Custom webhooks | Simulated | `src/server/routes/intake-webhooks.ts` | Deliveries arrive over local HTTP with bearer, URL-token, or signature auth; real provider delivery is optional. |
| Follow-up routing | Implemented | `src/core/intake.ts` | |
| Provider adapters (GitHub, GitLab, Slack, Teams, Linear, Jira, Azure DevOps) | Simulated | `src/core/normalizers/index.ts` | Provider-shaped payloads are normalized over local HTTP; live provider credentials and outbound calls are optional. |

## Definitions as code

| Feature | Status | Where | Limitation |
|---|---|---|---|
| Validate, import, and export | Implemented | `src/server/routes/definitions.ts` | |
| Schema validation against v1alpha1 | Implemented | `src/core/definitions/schema.ts` | |
| Definition modes (Warp-managed, GitHub-backed, live) | Partial | `src/core/definitions/apply.ts` | Only Warp-managed definitions are applied; GitHub-backed and live modes are stored but not executed. |
| Definition API routes | Partial | `src/server/routes/definitions.ts` | Import, export, and validate live on `/api/app`; `/api/v1` exposes the factory-file schemas but no definition routes. |
| PR checks | Implemented | `src/core/live/forge.ts` | |

## Permissions

| Feature | Status | Where | Limitation |
|---|---|---|---|
| Factory user, Editor, and Admin roles | Implemented | `src/core/rbac.ts` | |
| Viewer read-only role | Implemented | `src/core/rbac.ts` | |
| Factory access overrides | Implemented | `src/core/access.ts` | |
| RBAC precedence and agent merge ban | Implemented | `src/core/rbac.ts` | |
| Follow-up restrictions | Partial | `src/server/routes/factory-config.ts` | `restrictFollowupsToStarter` is stored and shown in Settings, but nothing reads it. |
| `join_team` | Partial | `src/mcp/tools/teams.ts` | The MCP tool joins a discovered team idempotently, but there is no invitation or approval flow; membership is written directly. |

## Infrastructure, MCP, and secrets

| Feature | Status | Where | Limitation |
|---|---|---|---|
| Runners | Partial | `src/web/routes/FactoryRunners.tsx` | Modeled, visible, and configurable; the API accepts macOS and Windows runner types, but the UI marks them unavailable and execution always happens on the local host. |
| Environments | Partial | `src/server/routes/factory-config.ts` | Modeled and configurable per factory, but the demo harness does not provision or switch them. |
| MCP servers (user-configured) | Partial | `src/server/routes/mcp.ts` | Configured servers are stored and attached to agents, but no harness loads them when a run executes. |
| Secrets encryption | Implemented | `src/core/secrets.ts` | |

## Code forges

| Feature | Status | Where | Limitation |
|---|---|---|---|
| GitHub | Partial | `src/core/pull-requests.ts` | A real push and pull request run only when `LIVE_MODE=true`, `GITHUB_TOKEN` is set, the repository's `codeForge` is `GITHUB`, and its clone URL is an https GitHub remote; otherwise repository materialization, branches, commits, and pull-request records stay local. |
| GitLab, Azure DevOps, and other code forges | Out of scope | `docs/superpowers/specs/2026-11-11-warp-software-factory-clone-design.md` | Only GitHub is wired as a code forge; GitLab and Azure DevOps appear only as intake event sources, not repository hosts. |

## Integrations

| Feature | Status | Where | Limitation |
|---|---|---|---|
| Slack | Partial | `src/core/live/senders.ts` | Outbound replies post to Slack only when `LIVE_MODE=true` and `SLACK_BOT_TOKEN` is set; inbound events are still normalized over local HTTP. |
| Microsoft Teams | Simulated | `src/core/normalizers/teams.ts` | Inbound Teams events are normalized locally; live Teams credentials and outbound calls are optional. |
| Linear | Simulated | `src/core/normalizers/linear.ts` | Inbound Linear events are normalized locally; live Linear credentials and outbound calls are optional. |
| Jira | Simulated | `src/core/normalizers/jira.ts` | Inbound Jira events are normalized locally; live Jira credentials and outbound calls are optional. |
| Integration permissions | Partial | `src/server/routes/factory-config.ts` | A connection stores a permissions JSON blob and shows it in the UI, but the stored scopes are not enforced. |

## Measurement

| Feature | Status | Where | Limitation |
|---|---|---|---|
| Dashboard metrics | Implemented | `src/core/metrics.ts` | |
| Scorers | Implemented | `src/core/scorers.ts` | |
| Benchmarks | Partial | `src/server/routes/benchmarks.ts` | Available over `/api/app` only; there is no `/api/v1` benchmark route. |
| Self-improvement proposals | Partial | `src/core/self-improvement.ts` | The analyzer is deterministic (`demo-analyzer`); analysis by a live model is not implemented. |
| Cycles (cycle-time metric) | Implemented | `src/core/metrics.ts` | |

## Verification

| Feature | Status | Where | Limitation |
|---|---|---|---|
| `VERIFY` agents | Implemented | `src/core/harness/demo/verify.ts` | |
| Local verification evidence | Implemented | `src/core/harness/demo/verify.ts` | |
| `REVIEW` test verification | Partial | `src/core/harness/demo/review.ts` | Runs the configured command against the branch's own test files, so a pass means the command ran, not that the tests are trustworthy. |
| Python source and test detection | Partial | `src/core/harness/demo/review.ts` | `REVIEW` detects Python source and tests, but demo `IMPLEMENT` targets JS/TS and generates TypeScript tests, so a Python change gets no generated Python test. |

## Developer surface

| Feature | Status | Where | Limitation |
|---|---|---|---|
| REST API | Implemented | `src/server/app.ts` | |
| `/api/v1/agent/runs` | Implemented | `src/server/routes/v1/agent.ts` | |
| OpenAPI document | Implemented | `src/server/openapi.ts` | |
| API keys | Implemented | `src/server/routes/api-keys.ts` | |
| Factory MCP | Implemented | `src/mcp/server.ts` | |
| CLI | Implemented | `src/cli/index.ts` | |
| TypeScript SDK | Implemented | `src/sdk/client.ts` | |
| Python SDK | Implemented | `sdk/python/warp_factory/client.py` | |

## UI pages

| Feature | Status | Where | Limitation |
|---|---|---|---|
| Home | Implemented | `src/web/routes/Home.tsx` | |
| Inbox | Implemented | `src/web/routes/Home.tsx` | |
| Dashboard and overview | Implemented | `src/web/routes/Factory.tsx` | |
| Quickstart (new-factory wizard) | Implemented | `src/web/routes/FactoryNew.tsx` | |
| Work items | Implemented | `src/web/routes/WorkItem.tsx` | |
| Runs | Implemented | `src/web/routes/Run.tsx` | |
| Factory definition | Implemented | `src/web/routes/FactoryDefinition.tsx` | |
| Settings | Implemented | `src/web/routes/FactorySettings.tsx` | |
| Automations | Implemented | `src/web/routes/FactoryAutomations.tsx` | |
| Benchmarks | Implemented | `src/web/routes/FactoryBenchmarks.tsx` | |

## Out of scope (design §26)

| Feature | Status | Where | Limitation |
|---|---|---|---|
| Networking policies | Out of scope | `docs/superpowers/specs/2026-11-11-warp-software-factory-clone-design.md` | §26 excludes networking policies for the local single-team app; `networkPolicy` is stored on an agent but never enforced. |
| Cloud-provider federation | Out of scope | `docs/superpowers/specs/2026-11-11-warp-software-factory-clone-design.md` | §26 excludes cloud-provider federation; no cloud provider is contacted and the setting is stored but not executed. |
| Managed self-hosted workers | Out of scope | `docs/superpowers/specs/2026-11-11-warp-software-factory-clone-design.md` | §26 excludes managed workers; execution is local, with no managed worker pool to register or drain. |
| Managed Computer Use | Out of scope | `docs/superpowers/specs/2026-11-11-warp-software-factory-clone-design.md` | §26 excludes managed Computer Use; the `computerUseModel` setting is stored but no browser-driving agent runs. |
| Egress ranges | Out of scope | `docs/superpowers/specs/2026-11-11-warp-software-factory-clone-design.md` | §26 excludes egress ranges; no network egress controls are modeled. |
| Identities | Out of scope | `docs/superpowers/specs/2026-11-11-warp-software-factory-clone-design.md` | §26 excludes managed identities; users are seeded and sessions are local, with no external identity provider. |
| Artifact download endpoints | Out of scope | `docs/superpowers/specs/2026-11-11-warp-software-factory-clone-design.md` | §26 excludes signed artifact download endpoints; artifacts are read through the app's own routes. |
