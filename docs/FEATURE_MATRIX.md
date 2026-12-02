# Feature Matrix

This maps the feature groups of §25 of
[`docs/superpowers/specs/2026-11-11-warp-software-factory-clone-design.md`](superpowers/specs/2026-11-11-warp-software-factory-clone-design.md)
to what this repository actually does. Every `Where` cell is a real path in this repository,
optionally followed by `:line`. `tests/unit/feature-matrix.test.ts` parses this file and fails if a
group, status, limitation, or cited path drifts out of shape.

Status definitions, from §25:

- **Implemented** — working in the app, with tests.
- **Partial** — modeled/visible but simplified, with the limitation stated.
- **Simulated** — behavior present with local/mock transport; real credentials optional.
- **Out of scope** — intentionally excluded, with rationale.

## Lifecycle and work items

| Feature | Status | Where | Limitation |
|---|---|---|---|
| Work item stages and transitions | Implemented | `src/core/work-items.ts:297` | |
| Stage-to-agent mapping and foreman policy | Implemented | `src/core/harness/demo/foreman.ts:46` | |
| Human gates (spec approval, questions, PR review) | Implemented | `src/core/orchestrator/gates.ts:238` | |
| Checkpoints | Implemented | `src/core/orchestrator/lifecycle.ts` | |
| Handoff to human merge | Implemented | `src/core/orchestrator/gates.ts:242` | |
| Completion and cancellation | Implemented | `src/core/work-items.ts` | |
| Inbox and attention items | Implemented | `src/core/attention.ts` | |

## Agents, models, and harnesses

| Feature | Status | Where | Limitation |
|---|---|---|---|
| Default agents | Implemented | `src/core/defaults.ts:66` | |
| Custom agents | Implemented | `src/server/routes/factory-config.ts:580` | |
| Model routers (complexity and prompt) | Implemented | `src/server/routes/factory-config.ts:773` | |
| Demo harness | Implemented | `src/core/harness/demo/index.ts` | |
| Live harnesses (OpenAI, Anthropic, Claude Code, Codex) | Partial | `src/core/harness/live-stub.ts` | Selectable in configuration, but every live harness reports unavailable and refuses to run; no live run has been executed. |
| Agent authentication via attached secret | Implemented | `src/core/orchestrator/worker.ts:137` | |

## Factory skills

| Feature | Status | Where | Limitation |
|---|---|---|---|
| Factory-wide skills | Implemented | `src/server/routes/factory-config.ts:912` | |
| Agent-scoped skills | Implemented | `src/db/schema.ts:275` | |

## Automations and intake

| Feature | Status | Where | Limitation |
|---|---|---|---|
| Automations | Implemented | `src/server/routes/automations.ts` | |
| Event filters | Implemented | `src/core/matcher.ts` | |
| Schedules | Implemented | `src/core/scheduler.ts` | |
| Custom webhooks | Simulated | `src/core/webhooks.ts` | Deliveries arrive over local HTTP with bearer, URL-token, or signature auth; real provider delivery is optional. |
| Follow-up routing | Implemented | `src/core/intake.ts:383` | |
| Provider adapters (GitHub, GitLab, Slack, Teams, Linear, Jira, Azure DevOps) | Simulated | `src/core/normalizers/index.ts` | Provider-shaped payloads are normalized over local HTTP; live provider credentials and outbound calls are optional. |

## Definitions as code

| Feature | Status | Where | Limitation |
|---|---|---|---|
| Validate, import, and export | Implemented | `src/server/routes/definitions.ts` | |
| Schema validation against v1alpha1 | Implemented | `src/core/definitions/schema.ts` | |
| Definition modes (Warp-managed, GitHub-backed, live) | Partial | `src/core/definitions/apply.ts` | Only Warp-managed definitions are applied; GitHub-backed and live modes are stored but not executed. |
| Definition API routes | Partial | `src/server/routes/definitions.ts` | Import, export, and validate live on `/api/app`; `/api/v1` exposes the factory-file schemas but no definition routes. |
| PR checks | Partial | `src/core/pull-requests.ts:36` | The `checks` array is stored on the pull request and returned by the API, but no CI check is executed or polled. |

## Permissions

| Feature | Status | Where | Limitation |
|---|---|---|---|
| Factory user, Editor, and Admin roles | Implemented | `src/core/rbac.ts` | |
| Viewer read-only role | Implemented | `src/core/rbac.ts` | |
| Factory access overrides | Implemented | `src/core/access.ts` | |
| RBAC precedence and agent merge ban | Implemented | `src/core/rbac.ts` | |
| `join_team` | Partial | `src/mcp/tools/teams.ts:100` | The MCP tool joins a discovered team idempotently, but there is no invitation or approval flow; membership is written directly. |

## Infrastructure, MCP, and secrets

| Feature | Status | Where | Limitation |
|---|---|---|---|
| Runners | Partial | `src/server/routes/factory-config.ts:1030` | Modeled, visible, and configurable, but execution always happens on the local host; macOS and Windows runners are marked unavailable. |
| Environments | Partial | `src/server/routes/factory-config.ts` | Modeled and configurable per factory, but the demo harness does not provision or switch them. |
| MCP servers | Partial | `src/mcp/transport-http.ts` | Reachable over stateless Streamable HTTP and stdio; HTTP keeps no session state between requests. |
| Secrets encryption | Implemented | `src/core/secrets.ts` | |
| Network policies | Out of scope | `docs/superpowers/specs/2026-11-11-warp-software-factory-clone-design.md` | Stored as a factory setting but not enforced; §26 documents networking policies as out of scope for the local single-team app. |

## Code forges

| Feature | Status | Where | Limitation |
|---|---|---|---|
| GitHub | Simulated | `src/core/git.ts` | Repository materialization, branches, commits, and pull-request records are local Git operations; no real GitHub push or API call is made. |
| GitLab, Azure DevOps, and other code forges | Out of scope | `docs/superpowers/specs/2026-11-11-warp-software-factory-clone-design.md` | Only GitHub is wired as a code forge; GitLab and Azure DevOps appear only as intake event sources, not repository hosts. |

## Integrations

| Feature | Status | Where | Limitation |
|---|---|---|---|
| Slack | Simulated | `src/core/normalizers/slack.ts` | Inbound Slack events are normalized locally; live Slack credentials and outbound calls are optional. |
| Microsoft Teams | Simulated | `src/core/normalizers/teams.ts` | Inbound Teams events are normalized locally; live Teams credentials and outbound calls are optional. |
| Linear | Simulated | `src/core/normalizers/linear.ts` | Inbound Linear events are normalized locally; live Linear credentials and outbound calls are optional. |
| Jira | Simulated | `src/core/normalizers/jira.ts` | Inbound Jira events are normalized locally; live Jira credentials and outbound calls are optional. |
| Integration permissions | Partial | `src/server/routes/factory-config.ts:1283` | A connection stores a permissions JSON blob and shows it in the UI, but the stored scopes are not enforced. |

## Measurement

| Feature | Status | Where | Limitation |
|---|---|---|---|
| Dashboard metrics | Implemented | `src/core/metrics.ts` | |
| Scorers | Implemented | `src/core/scorers.ts` | |
| Benchmarks | Partial | `src/server/routes/benchmarks.ts` | Available over `/api/app` only; there is no `/api/v1` benchmark route. |
| Self-improvement proposals | Implemented | `src/core/self-improvement.ts` | |
| Cycles (cycle-time metric) | Implemented | `src/core/metrics.ts:145` | |

## Verification

| Feature | Status | Where | Limitation |
|---|---|---|---|
| `VERIFY` agents | Implemented | `src/core/harness/demo/verify.ts` | |
| Local verification evidence | Implemented | `src/core/artifacts.ts` | |
| Computer Use | Out of scope | `docs/superpowers/specs/2026-11-11-warp-software-factory-clone-design.md` | The `computerUseModel` setting is stored but never executed; §26 documents managed Computer Use as out of scope for the local single-team app. |

## Developer surface

| Feature | Status | Where | Limitation |
|---|---|---|---|
| REST API | Implemented | `src/server/app.ts` | |
| OpenAPI document | Implemented | `src/server/openapi.ts` | |
| API keys | Implemented | `src/server/routes/api-keys.ts` | |
| Factory MCP | Partial | `src/mcp/transport-http.ts` | Served over stateless Streamable HTTP and stdio; HTTP keeps no session state between requests. |
| CLI | Implemented | `src/cli/index.ts` | |
| TypeScript SDK | Implemented | `src/sdk/client.ts` | |
| Python SDK | Implemented | `sdk/python/warp_factory/client.py` | |
| Webhooks | Simulated | `src/server/routes/webhooks.ts` | Custom webhook ingress runs over local HTTP with bearer, URL-token, or signature auth; real provider delivery is optional. |

## UI pages

| Feature | Status | Where | Limitation |
|---|---|---|---|
| Home | Implemented | `src/web/routes/Home.tsx` | |
| Inbox | Implemented | `src/web/routes/Home.tsx` | |
| Dashboard | Implemented | `src/web/routes/Factory.tsx` | |
| Work items | Implemented | `src/web/routes/WorkItem.tsx` | |
| Runs | Implemented | `src/web/routes/Run.tsx` | |
| Factory definition | Implemented | `src/web/routes/FactoryDefinition.tsx` | |
| Settings | Implemented | `src/web/routes/FactorySettings.tsx` | |
| Automations | Implemented | `src/web/routes/FactoryAutomations.tsx` | |
| Benchmarks | Implemented | `src/web/routes/FactoryBenchmarks.tsx` | |

## Out of scope (design §26)

| Feature | Status | Where | Limitation |
|---|---|---|---|
| Networking policies | Out of scope | `docs/superpowers/specs/2026-11-11-warp-software-factory-clone-design.md` | §26 excludes networking policies because this is a local single-team app; the setting is stored but not enforced. |
| Cloud-provider federation | Out of scope | `docs/superpowers/specs/2026-11-11-warp-software-factory-clone-design.md` | §26 excludes cloud-provider federation; no cloud provider is contacted and the setting is stored but not executed. |
| Managed self-hosted workers | Out of scope | `docs/superpowers/specs/2026-11-11-warp-software-factory-clone-design.md` | §26 excludes managed workers; execution is local, with no managed worker pool to register or drain. |
| Managed Computer Use | Out of scope | `docs/superpowers/specs/2026-11-11-warp-software-factory-clone-design.md` | §26 excludes managed Computer Use; the model setting is stored but no browser-driving agent runs. |
| Egress ranges | Out of scope | `docs/superpowers/specs/2026-11-11-warp-software-factory-clone-design.md` | §26 excludes egress ranges; no network egress controls are modeled. |
| Identities (managed cloud identities) | Out of scope | `docs/superpowers/specs/2026-11-11-warp-software-factory-clone-design.md` | §26 excludes managed identities; users are seeded and sessions are local, with no external identity provider. |
| Artifact download endpoints | Out of scope | `docs/superpowers/specs/2026-11-11-warp-software-factory-clone-design.md` | §26 excludes signed artifact download endpoints; artifacts are read through the app's own routes. |
