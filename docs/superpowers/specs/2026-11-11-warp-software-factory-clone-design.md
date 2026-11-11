# Factory — A Local-First Warp Factories Clone

**Status:** Spec self-reviewed; awaiting user review
**Date:** 2026-11-11
**Author:** OpenCode agent
**Target:** `warp-software-factory` workspace

---

## 1. Purpose

Build a complete, working, local-first reconstruction of [Warp Factories](https://docs.warp.dev/factories/): a multi-agent software factory that turns issues, chat messages, webhooks, schedules, API calls, and MCP tasks into reviewed pull requests, with humans holding the spec-approval and merge checkpoints.

Warp Factories is closed source. This project reconstructs its behavior from public documentation, published JSON Schemas, the public API contract, official example definitions, and UI captured from `platform.warp.dev` and `docs.warp.dev`. No Warp source code, private assets, or credentials are used.

The result is a reference implementation that runs end-to-end with no external credentials, and can optionally use real model providers and real integrations.

---

## 2. Reverse-Engineering Evidence

### 2.1 Sources analyzed

| Source | What it provided |
|---|---|
| `https://docs.warp.dev/_llms-txt/factories.txt` (≈878 KB, 102 pages) | Full Factories documentation: lifecycle, agents, automations, definitions, runners, MCP, API, integrations, metrics |
| `https://docs.warp.dev/openapi.yaml` (≈522 KB, 77 paths) | Public Warp Platform API contract |
| `https://app.warp.dev/api/v1/factory-files/schemas/v1alpha1/*` | Official factory definition JSON Schemas |
| `https://github.com/warpdotdev/warp-factory-examples` | Working `v1alpha1` definitions, default agent prompts, runners, scorers, skills, automations |
| `https://platform.warp.dev/login` | Live login surface, visual language, session flow |
| `https://docs.warp.dev/factories/` | Rendered documentation, navigation, screenshots |
| Docs screenshots | Factory setup wizard, agents hierarchy, dashboard metrics, benchmark editor/results |

### 2.2 REA tool usage

REA 6.7.0 exposes 207 MCP tools and 153 CLI commands. Most are for native binaries, Android, firmware, packet captures, and managed code and do not apply to a web product. The applicable analysis chain was used:

- `capture-browser-scenario` — controlled Playwright capture with screenshots, DOM, accessibility, URL, and history artifacts.
- `list-browser-targets` — CDP target discovery.
- `inspect-web-page` — page structure, scripts, network origins.
- `discover-webmcp-tools` — page-declared tool discovery.
- `capture-web-screenshot` — CDP viewport capture.
- `analyze-web-bundle`, `export-web-scripts`, `analyze-javascript-application`, `trace-web-module-imports`, `inspect-web-event-listeners` — bundle, script, module, and event-listener inspection. These analyzers are rerun against the saved page bundle in Phase 7 and stored in `docs/evidence/`.

The report in `docs/REA_ANALYSIS.md` records target, command, evidence ID, findings, and limitations. Native-binary, Android, and firmware tools are explicitly out of scope because the target is a web application.

### 2.3 Evidence limitations

- The factory product itself is behind authentication; no account was created and no private data was accessed.
- Public screenshots and docs are the primary evidence for authenticated UI.
- The public API contract describes request/response semantics; undocumented internal behavior is inferred from docs and labeled as such.
- Warp UI assets, fonts, icons, and copy are not copied. The clone uses an original visual system inspired by the captured layout.

### 2.4 Assumptions

- Warp's internal queue, database, and service boundaries are not observable. The clone preserves documented behavior and contracts, not internal architecture.
- Authenticated UI details that were not captured are reconstructed from documented labels and flows and are marked Partial in the feature matrix.
- Local Git repositories and worktrees replace cloud sandboxes. Merge remains a human action or a verified code-host webhook.
- Provider payloads are normalized to the documented filter keys; unknown fields are ignored rather than treated as errors.

---

## 3. Goals and Success Criteria

### 3.1 Goals

1. Recreate the complete Warp Factories domain: factories, agents, work items, stages, checkpoints, runs, automations, runners, environments, skills, secrets, MCP servers, integrations, scorers, benchmarks, self-improvement, permissions.
2. Provide a real, working lifecycle: intake → foreman → triage → optional spec + human approval → implement → review → revision → handoff → human merge → complete.
3. Execute real local Git work: branches, commits, diffs, tests, artifacts, and pull-request records in seeded repositories.
4. Work immediately with no external credentials through a deterministic demo harness.
5. Allow real work through optional OpenAI-compatible, Anthropic, Claude Code, and Codex harnesses.
6. Expose Warp-compatible core APIs, a Factory MCP server with all 20 documented tools, signed webhooks, and a CLI.
7. Deliver a polished, original UI that follows the captured Warp design language.
8. Prove it works with unit, API integration, and Playwright end-to-end tests, plus a production build.

### 3.2 Success criteria

- `npm install && npm run dev` starts the app and seeds a demo team, factories, repositories, work items, runs, metrics, scorers, and benchmarks.
- A user can send a request, watch triage/spec/implement/review, approve a spec, inspect the PR and evidence, request changes, and merge, with state updates live.
- The factory never merges on its own. A merge requires an explicit human action or a verified merge webhook.
- Agents never merge; review verdicts are advisory.
- All 20 Factory MCP tools are callable and tested.
- Custom webhooks support bearer, URL-token, and signature modes; deliveries are deduplicated, logged, size-limited, and rate-limited.
- Definitions-as-code validates against the official `v1alpha1` schemas and can be imported/exported.
- `npm run build`, `npm start`, `npm test`, and `npm run test:e2e` pass.
- A feature matrix maps every documented Warp feature to Implemented, Partial, or Out of scope with a reason.

---

## 4. Non-Goals

- Multi-tenant production SaaS, organization billing, SSO, SCIM, or enterprise plan enforcement.
- Provisioning real OAuth apps for GitHub, Slack, Linear, Jira, GitLab, Azure DevOps, or Microsoft Teams.
- A fleet of cloud sandboxes, Kubernetes workers, or managed self-hosted workers.
- Byte-for-byte reproduction of Warp's private UI, copy, icons, or API responses.
- General-purpose coding intelligence in the demo harness. It is deterministic by design; live harnesses provide real coding.
- Billing, invoices, or accurate external inference accounting.
- Windows and macOS agent execution. Local execution is Linux; runners are modeled and visible, with macOS/Windows marked unavailable locally.
- Merging on the user's behalf or bypassing repository protections.

---

## 5. Personas and Roles

| Role | Capabilities |
|---|---|
| **Admin** | Everything: team settings, create/delete factories, manage roles, connect integrations, manage runners/secrets, all factory actions |
| **Editor** | Create factories, edit agents/automations/repos/definitions, attach existing secrets/MCP/integrations, run work |
| **Factory user** | View factories and work, send work, answer questions, approve specs, review and merge PRs in the local app; external repository protections still apply |
| **Viewer** | Read-only access to factories, runs, dashboards, and definitions |
| **Agent** | Non-human actor. Acts only through configured repositories, secrets, MCP servers, and tools. Cannot merge or approve a spec on a human's behalf. |

Team-wide roles plus per-factory overrides are modeled. In non-Enterprise local mode, seed roles are Admin for the seeded owner and Editor for other seeded team members; per-factory overrides can narrow them.

---

## 6. System Architecture

### 6.1 Stack

| Layer | Choice | Rationale |
|---|---|---|
| Language | TypeScript, Node.js 24 | Single language across server, worker, web, CLI, SDK |
| Web UI | React 19 + Vite + React Router + TanStack Query | Fast SPA, simple deployment, strong control over design |
| Styling | Tailwind CSS v4 + CSS variables + Radix primitives | Custom visual system, accessible behavior |
| Icons | Lucide | Original icons, consistent stroke style |
| API | Fastify | Raw-body webhooks, SSE, validation, MCP HTTP mounting |
| Worker | In-process DB-backed queue | No Redis; deterministic local operation |
| Database | SQLite via `better-sqlite3` + Drizzle ORM | Zero-config, transactional, easy seeding and tests |
| Validation | Zod + Ajv (official JSON Schemas) | API validation plus exact definitions validation |
| MCP | `@modelcontextprotocol/sdk`, Streamable HTTP + stdio | Standard Factory MCP surface |
| Realtime | Server-Sent Events | One-way live updates, simple and robust |
| Git | `simple-git` / `git` CLI | Real branches, worktrees, commits, diffs |
| Markdown | `react-markdown` + `remark-gfm` | Specs, transcripts, PR bodies |
| Editor | CodeMirror 6 | Definition file editing with YAML/Markdown support |
| Tests | Vitest + Fastify `inject` + Playwright | Unit, API, E2E |
| CLI | `commander` | `factory run`, `runs`, `tasks`, `validate`, `import`, `export`, `mcp` |

### 6.2 Runtime topology

```
┌───────────────────────────── Browser ─────────────────────────────┐
│  React SPA (Vite dev :5173 / built assets in production)          │
│  TanStack Query + SSE subscription + command palette              │
└───────────────────────────────┬───────────────────────────────────┘
                                │ /api, /webhooks, /mcp, /events
┌───────────────────────────────▼───────────────────────────────────┐
│                        Fastify server (:3001 dev, :3000 prod)     │
│  Auth · REST API · OpenAPI · SSE · Webhook ingress · MCP HTTP     │
│  Static asset serving (prod)                                      │
└───────────────┬───────────────────────────────┬───────────────────┘
                │                               │
      ┌─────────▼─────────┐           ┌─────────▼──────────┐
      │  Orchestrator     │           │  Scheduler         │
      │  DB queue         │           │  cron + events     │
      │  concurrency 3    │           │  automation match  │
      └─────────┬─────────┘           └─────────┬──────────┘
                │                               │
      ┌─────────▼───────────────────────────────▼──────────┐
      │                  Harness registry                  │
      │  demo · openai · anthropic · claude-code · codex   │
      └─────────┬──────────────────────────────────────────┘
                │
      ┌─────────▼──────────────────────────────────────────┐
      │  Local execution: git worktrees, commands, tests,  │
      │  artifacts, diff, PR record                        │
      └─────────┬──────────────────────────────────────────┘
                │
      ┌─────────▼──────────────────────────────────────────┐
      │  SQLite: domain + queue + events + metrics + audit │
      │  Data dir: DB, repos, workspaces, artifacts, files │
      └────────────────────────────────────────────────────┘
```

### 6.3 Repository layout

```
warp-software-factory/
├── package.json
├── tsconfig.json
├── vite.config.ts
├── vitest.config.ts
├── playwright.config.ts
├── eslint.config.js
├── drizzle.config.ts
├── .env.example
├── .gitignore
├── README.md
├── THIRD_PARTY_NOTICES.md
├── data/                             # gitignored: DB, repos, workspaces, artifacts
├── docs/
│   ├── FEATURE_MATRIX.md
│   ├── REA_ANALYSIS.md
│   ├── evidence/                     # saved REA bundles, screenshots, notes
│   └── superpowers/
│       └── specs/2026-11-11-warp-software-factory-clone-design.md
├── schemas/
│   └── warp/v1alpha1/*.json          # vendored official schemas + NOTICE
├── fixtures/
│   ├── definitions/                  # adapted official examples
│   ├── repos/                        # seed repository templates
│   └── seed/                         # demo work items, runs, metric history
├── src/
│   ├── server/
│   │   ├── index.ts                  # Fastify bootstrap
│   │   ├── auth.ts                   # sessions, API keys, RBAC
│   │   ├── routes/                   # API, webhooks, MCP, SSE
│   │   ├── orchestrator/
│   │   │   ├── queue.ts
│   │   │   ├── lifecycle.ts
│   │   │   ├── foreman.ts
│   │   │   └── attention.ts
│   │   ├── harnesses/
│   │   │   ├── types.ts
│   │   │   ├── demo.ts
│   │   │   ├── openai.ts
│   │   │   ├── anthropic.ts
│   │   │   ├── claude-code.ts
│   │   │   └── codex.ts
│   │   ├── definitions/
│   │   │   ├── parse.ts
│   │   │   ├── validate.ts
│   │   │   ├── import.ts
│   │   │   └── export.ts
│   │   ├── integrations/
│   │   │   ├── github.ts
│   │   │   ├── slack.ts
│   │   │   ├── linear.ts
│   │   │   ├── jira.ts
│   │   │   ├── gitlab.ts
│   │   │   ├── azure.ts
│   │   │   ├── teams.ts
│   │   │   └── outbox.ts
│   │   ├── automations/
│   │   │   ├── matcher.ts
│   │   │   ├── scheduler.ts
│   │   │   └── webhooks.ts
│   │   ├── metrics/
│   │   ├── mcp/
│   │   └── seed/
│   ├── db/
│   │   ├── schema.ts
│   │   ├── client.ts
│   │   └── migrations/
│   ├── core/
│   │   ├── types.ts
│   │   ├── lifecycle.ts
│   │   ├── filters.ts
│   │   ├── crypto.ts
│   │   ├── ids.ts
│   │   └── cost.ts
│   ├── web/
│   │   ├── main.tsx
│   │   ├── App.tsx
│   │   ├── routes/
│   │   ├── components/
│   │   ├── design/
│   │   └── lib/
│   ├── cli/
│   ├── sdk/
│   └── shared/
├── sdk/python/
└── tests/
    ├── unit/
    ├── api/
    └── e2e/
```

### 6.4 Configuration

`.env.example`:

```
# Browser-facing origin used in generated links.
# Dev: Vite at :5173. Production: http://localhost:3000.
APP_URL=http://localhost:5173
# API server port. Dev: 3001 (Vite proxies /api, /webhooks, /mcp, /events).
# Production: 3000.
PORT=3001
DATABASE_URL=file:./data/factory.db
SESSION_SECRET=
FACTORY_SECRET_KEY=
DEMO_MODE=true
ALLOW_AGENT_COMMANDS=true
HARNESS_DEMO_SPEED=1
KEEP_WORKSPACES=false
OPENAI_BASE_URL=
OPENAI_API_KEY=
OPENAI_MODEL=
ANTHROPIC_API_KEY=
ANTHROPIC_MODEL=
GITHUB_TOKEN=
GITHUB_WEBHOOK_SECRET=
SLACK_SIGNING_SECRET=
SLACK_BOT_TOKEN=
LINEAR_API_KEY=
LINEAR_WEBHOOK_SECRET=
JIRA_WEBHOOK_SECRET=
GITLAB_TOKEN=
GITLAB_WEBHOOK_SECRET=
AZURE_DEVOPS_TOKEN=
AZURE_DEVOPS_WEBHOOK_SECRET=
JIRA_API_TOKEN=
JIRA_BASE_URL=
TEAMS_WEBHOOK_URL=
```

`DEMO_MODE=true` makes integrations simulated and labels them in the UI. Real clients activate when the corresponding credentials are provided. In production, set `PORT=3000` and `APP_URL=http://localhost:3000`; `npm run dev` serves Vite on 5173 and proxies API, webhook, MCP, and SSE traffic to the API on 3001.

---

## 7. Domain Model

### 7.1 Core entities

| Entity | Key fields |
|---|---|
| `teams` | id, name, slug, created_at |
| `users` | id, name, email, password_hash, avatar_color, is_agent, created_at |
| `team_memberships` | team_id, user_id, role (ADMIN/EDITOR/FACTORY_USER/VIEWER) |
| `sessions` | id, token_hash, user_id, expires_at, created_at |
| `api_keys` | id, user_id, name, prefix, key_hash, scopes, actor_type (USER/AGENT), last_used_at, created_at |
| `factories` | id, uid, team_id, name, alias, description, avatar, definition_mode (WARP/GITHUB/LIVE), definition_repo, definition_branch, definition_path, credential_strategy, analysis_model, settings JSON, created_at, updated_at |
| `factory_members` | factory_id, user_id, role |
| `repositories` | id, factory_id, owner, name, code_forge (GITHUB/GITLAB/AZURE_DEVOPS), default_branch, local_path, clone_url, is_primary, created_at |
| `agents` | id, uid, factory_id, name, display_name, agent_type (FOREMAN/TRIAGE/SPEC/IMPLEMENT/REVIEW/VERIFY/CUSTOM), description, instructions, model, harness, auth_secret_id, runner_id, environment_id, enabled, is_default, settings JSON, metadata, created_at, updated_at |
| `routers` | id, factory_id, name, description, type (COMPLEXITY/PROMPT), default_model, routing JSON, source_path |
| `skills` | id, factory_id, agent_id (nullable = factory-wide), name, description, content, source_path |
| `runners` | id, factory_id, name, description, os, arch, vcpus, memory_gb, docker_image, macos_version, setup_commands JSON, enabled |
| `environments` | id, factory_id, name, description, image, repositories JSON, setup_commands JSON, env_vars JSON |
| `mcp_servers` | id, factory_id, name, transport (WARP/STDIO/HTTP), warp_id, command, args JSON, url, headers JSON, enabled |
| `secrets` | id, factory_id (nullable = team), name, ciphertext, iv, tag, description, created_by, created_at, rotated_at |
| `agent_secrets` | agent_id, secret_id |
| `agent_mcp_servers` | agent_id, mcp_server_id |
| `integrations` | id, factory_id, provider, status, account, config JSON, permissions JSON, connected_at |
| `webhooks` | id, uid, factory_id, name, auth_mode (TOKEN/URL_TOKEN/SIGNATURE), signature_scheme, secret_id, url_token_hash, delivery_id_header, enabled, created_at |
| `webhook_deliveries` | id, webhook_id, delivery_id, status (ACCEPTED/DUPLICATE/REJECTED_AUTH/REJECTED_JSON/REJECTED_TOO_LARGE/REJECTED_RATE_LIMIT), payload JSON, headers JSON, size_bytes, matched_automation_ids JSON, received_at |
| `automations` | id, uid, factory_id, name, description, prompt, agent_id, enabled, triggers JSON, settings JSON, source_path, created_at, updated_at |
| `automation_schedules` | id, automation_id, cron, next_run_at, last_run_at, enabled |
| `work_items` | id, uid, factory_id, title, prompt, source_type, source_ref JSON, stage, status, checkpoint, priority, requester_user_id, parent_work_item_id, labels JSON, revision_count, created_at, updated_at, completed_at, cancelled_at |
| `conversations` | id, work_item_id, run_id (nullable), agent_id (nullable), role (USER/FOREMAN/AGENT/SYSTEM), content, metadata JSON, created_at |
| `runs` | id, uid, factory_id, work_item_id, parent_run_id, agent_id, title, prompt, stage, status (QUEUED/INPROGRESS/SUCCEEDED/BLOCKED/FAILED/CANCELLED/INTERRUPTED), source, created_by_user_id, harness, model, worker_host, branch, base_branch, commit_sha, pull_request_id, input_tokens, output_tokens, cost_cents, error, queued_at, cancel_requested, timeout_at, started_at, finished_at, metadata JSON |
| `run_events` | id, run_id, seq, type, title, detail, payload JSON, created_at |
| `artifacts` | id, uid, run_id, work_item_id, kind (DIFF/TEST_OUTPUT/SCREENSHOT/SPEC/PR/LOG/REVIEW), name, path, content, mime, sha256, created_at |
| `pull_requests` | id, uid, factory_id, work_item_id, run_id, repository_id, number, title, body, branch, base_branch, status (DRAFT/OPEN/CHANGES_REQUESTED/APPROVED/MERGED/CLOSED), author_type (AGENT/HUMAN), url, diff, additions, deletions, files_changed, checks JSON, human_push_count, created_at, first_review_at, merged_at, closed_at |
| `spec_reviews` | id, work_item_id, run_id, artifact_id, status (PENDING/APPROVED/CHANGES_REQUESTED), requested_by, resolved_by, comment, created_at, resolved_at |
| `questions` | id, work_item_id, run_id, agent_id, question, status (PENDING/ANSWERED), answer, answered_by, created_at, answered_at |
| `attention_items` | id, user_id, work_item_id, run_id, kind (QUESTION/ANSWER/SPEC_REVIEW/PR_REVIEW/BLOCKED/FAILED), status (OPEN/RESOLVED), metadata JSON, created_at, resolved_at |
| `scorers` | id, uid, factory_id, name, description, agent_names JSON, labels JSON, passing_score, sampling_rate, model, self_improvement, instructions, enabled, source_path |
| `scorer_results` | id, scorer_id, run_id, classification, score, passing, reasoning, created_at |
| `benchmarks` | id, uid, factory_id, name, description, agent_id, source_path |
| `benchmark_tasks` | id, benchmark_id, name, prompt, correctness_criteria, source_run_id |
| `benchmark_runs` | id, uid, benchmark_id, status, configurations JSON, scorer_ids JSON, repetitions, total_cost_cents, started_at, finished_at |
| `benchmark_trials` | id, benchmark_run_id, task_id, configuration JSON, run_id, status, score, cost_cents |
| `self_improvement_proposals` | id, uid, factory_id, status, summary, analysis_model, run_id, pull_request_id, created_at |
| `factory_files` | id, factory_id, path, content, sha256, updated_at |
| `config_checks` | id, factory_id, commit_sha, status, errors JSON, created_at |
| `outbox_messages` | id, factory_id, work_item_id, provider, channel_ref, body, status (SIMULATED/SENT/FAILED), error, created_at |
| `audit_log` | id, actor_user_id, action, subject_type, subject_id, detail JSON, created_at |
| `metrics_daily` | id, factory_id, date, runs, run_breakdown JSON, prs_opened, prs_merged, autonomy_merged, autonomy_total, median_cycle_minutes, median_cost_cents, updated_at |

`factories.settings` holds `specApproval` (`required`/`auto`/`never`), `prAuthorName`, `prAuthorEmail`, `restrictFollowupsToStarter`, `selfImprovement` (`failedRunThreshold`, `reviewerType`, `reviewerEmails`), and stored-but-not-executed official fields (`networkPolicy`, `cloudProviders`). `agents.settings` and `automations.settings` hold official execution overrides not modeled as columns: `workerHost`, `reasoningLevel`, `computerUseModel`, `spawnableBy`, `idleTimeoutMinutes`, and `networkPolicy`. `metrics_daily` is a materialized cache; headline metrics are always recomputed from `runs`, `pull_requests`, and `scorer_results` for the requested range.

### 7.2 Relationships

- A team has many users and factories.
- A factory has repositories, agents, routers, automations, runners, environments, skills, MCP servers, secrets, integrations, webhooks, work items, runs, PRs, scorers, benchmarks.
- A work item has many runs, conversations, artifacts, approvals, questions, attention items.
- A run can have child runs (foreman → stage agents), events, artifacts, and one primary PR. A work item can have one PR per repository; `runs.pull_request_id` points at the primary PR.
- A PR belongs to a work item, a run, and a repository.

### 7.3 Identifiers and time

- Internal IDs: ULID with typed prefixes (`fac_`, `wi_`, `run_`, `agt_`, `aut_`, `wh_`, `pr_`, `sc_`, `bm_`, `rt_`).
- Warp-compatible `uid` fields: UUID v4 strings for factories, work items, webhooks, PRs.
- All timestamps stored as ISO 8601 UTC strings.
- Money stored as integer cents; tokens as integers.

---

## 8. Work-Item Lifecycle

### 8.1 Enums

```
Stage:      TRIAGE | SPEC | IMPLEMENT | REVIEW | COMPLETE | CANCELLED
Status:     ACTIVE | WAITING_ON_HUMAN | BLOCKED | FAILED | COMPLETE | CANCELLED
Checkpoint: NONE | SPEC_APPROVAL | QUESTION | PR_REVIEW | MERGE
```

`Stage` matches the API's `work_item_stage_changed` values. `Checkpoint` is an internal UI/attention concern.

### 8.2 Default flow

```
Intake
  ↓
Foreman decision
  ├─ small/clear ───────────────→ Implement
  ├─ needs research ──→ Triage ──→ Implement
  └─ ambiguous/large → Triage → Spec → [human approves] → Implement
                                                        ↓
                                                     Review
                                              ├─ blocking findings → Implement (max 3)
                                              └─ clean → Handoff / PR review
                                                        ↓
                                              [human merges] → Complete
```

### 8.3 Transitions

| From | Event | To | Side effects |
|---|---|---|---|
| Intake | work created | TRIAGE / ACTIVE | Create foreman run; emit `work_item.created`; the foreman may immediately dispatch IMPLEMENT |
| Foreman | skip triage | IMPLEMENT | Emit decision event |
| Foreman | dispatch triage | TRIAGE | Create triage child run |
| Triage | complete | SPEC or IMPLEMENT | Store findings artifact |
| Spec | complete | SPEC / WAITING_ON_HUMAN / SPEC_APPROVAL | Create spec artifact + draft PR; create attention item |
| Spec review | approved | IMPLEMENT | Record approval; dispatch implement on spec branch/PR |
| Spec review | changes requested | SPEC | Re-run spec with feedback |
| Implement | complete | REVIEW | Create/update branch, commit, and PR(s); attach diff/tests |
| Review | blocking findings and revision_count < 3 | IMPLEMENT | Increment revision_count; pass findings to implement |
| Review | clean or max revisions | REVIEW / WAITING_ON_HUMAN / PR_REVIEW | Create PR review attention item; post findings to PR |
| Implement or Review | verification dispatched | unchanged | Create `VERIFY` child run; attach screenshots, console/network evidence, and tested SHA to the PR |
| PR review | merge | COMPLETE | Merge local branch(es); update PR(s); complete when every linked PR is merged or closed |
| PR review | request changes | IMPLEMENT | Reopen implementation with feedback |
| Any active | cancel | CANCELLED | Cancel queued/running runs; stop scheduling |
| Any active | error | BLOCKED or FAILED | Create attention item |
| Question | answered | previous stage | Resume run with answer as context |
| Merge webhook | verified merge | COMPLETE | Match PR/work item; complete |

### 8.4 Human gates

1. **Spec approval** — default for work the foreman classifies as ambiguous/large. Enforced by the orchestrator, not just prompt text. Configurable per factory in `factories.settings.specApproval` (`required | auto | never`), default `required`.
2. **Questions** — an agent can pause and ask; the work item becomes `WAITING_ON_HUMAN` with `QUESTION`.
3. **PR review/merge** — the factory presents the PR and evidence, then waits. Merging is only a human action (UI button) or a verified merge webhook from the code host.
4. **Agent prohibition** — the harness tool list has no merge/approve tool. The API rejects merge or spec-approval calls authenticated as an agent identity.

### 8.5 Foreman policy (demo harness)

- Always run triage unless the prompt is short, explicit, and contains a file path or a clear change (heuristic score).
- Run spec when the prompt is long, mentions architecture/design/migration/multiple repos, or triage marks complexity `medium`/`high`.
- Skip spec for docs-only, typo, or single-file changes if `specApproval` is `auto`.
- Never skip review.
- Dispatch a `VERIFY` agent as a child run when the factory defines one and the diff touches UI files or the request names visual acceptance criteria.
- If review finds blocking issues, send back to implement with a findings artifact.
- Hand off after review, even with advisory (non-blocking) findings, and list them for the human.

The policy lives in the foreman's instructions and is implemented as a deterministic decision function for the demo harness. Live harnesses receive the same instructions and are free to choose.

### 8.6 Cancellation and failure

- Cancel sets `cancel_requested` on queued/running runs. The worker checks between harness steps and after command completion.
- A failed setup command, harness error, or timeout marks the run `FAILED`; the work item becomes `BLOCKED` or `FAILED` and creates an attention item.
- A blocked work item can be retried by a human; retry creates a new run with the same stage.
- Max revision count is 3; after that the factory hands off with unresolved findings rather than looping forever.

---

## 9. Orchestration and Queue

### 9.1 Queue

- Queue state lives on `runs`: `status=QUEUED` plus `queued_at`. There is no separate queue table.
- Worker polls every 500 ms. In a `BEGIN IMMEDIATE` transaction it counts active runs globally and per factory, selects the oldest eligible queued run, and claims it atomically (`UPDATE runs SET status='INPROGRESS' WHERE id=? AND status='QUEUED'`).
- Global concurrency: 3 runs. Per-factory concurrency: 2. A run occupies a slot until terminal.
- A work item has at most one active stage-advancing run at a time; foreman parent runs and verification child runs are exempt from that guard but still count toward concurrency.
- Stale `INPROGRESS` runs older than the configured timeout (15 minutes demo, 60 minutes live) are failed on startup with a recovery event.

### 9.2 Run execution

1. Load work item, agent, factory, repos, runner, skills, secrets, MCP config.
2. Create a run workspace (Git worktree for implement/spec/verify; read-only clone for triage/review).
3. Emit `run.started`.
4. Call the harness with a `RunContext` and an `emit` callback.
5. Persist events with monotonically increasing `seq`; broadcast over SSE.
6. Collect artifacts and final result.
7. On success: update run, advance lifecycle, create attention items/outbox messages.
8. On failure: record error, emit `run.failed`, create attention item.
9. Clean up the worktree unless `KEEP_WORKSPACES=true`.

### 9.3 Realtime

- `GET /api/events` (SSE) with optional `factoryId` and `workItemId` filters.
- Events: `run.created`, `run.updated`, `run.event`, `work_item.updated`, `attention.created`, `attention.resolved`, `pr.updated`, `metrics.updated`, `automation.delivery`.
- Each event includes an SSE `id`, type, and JSON data.
- The SPA uses `EventSource` with the session cookie; TanStack Query invalidations are keyed by event type. Machine clients use fetch streaming with a bearer key, since native `EventSource` cannot set headers.
- Heartbeat every 20 seconds.

### 9.4 Follow-ups, interrupts, and cancellation

- A follow-up appends a `USER` message to the work item conversation and queues a continuation run for the current stage. If the work item is `WAITING_ON_HUMAN`, the continuation resumes instead of creating a duplicate stage run. When `restrictFollowupsToStarter=true`, only the run's starter may follow up.
- `interrupt` aborts the active harness step, preserves completed artifacts, marks the run `INTERRUPTED`, and returns the work item to `WAITING_ON_HUMAN` with a `QUESTION` attention item so a human can steer or cancel.
- `cancel` sets `cancel_requested`; the worker stops between harness steps and after commands, marks the run `CANCELLED`, and cancels child runs. Work items move to `CANCELLED` only when the human cancels the work item itself.

---

## 10. Execution Model and Harnesses

### 10.1 Harness interface

```ts
interface HarnessContext {
  run: Run;
  workItem: WorkItem;
  factory: Factory;
  agent: Agent;
  repositories: Repository[];
  workspace: string;          // absolute path
  instructions: string;       // agent prompt + foreman policy
  skills: Skill[];
  secrets: Record<string, string>;
  tools: ToolRegistry;
  signal: AbortSignal;
  emit(event: HarnessEvent): Promise<void>;
}

interface HarnessResult {
  summary: string;
  artifacts: ArtifactInput[];
  branch?: string;
  baseBranch?: string;
  commitSha?: string;
  pullRequest?: PullRequestInput;
  inputTokens?: number;
  outputTokens?: number;
  costCents?: number;
  status: 'SUCCEEDED' | 'BLOCKED' | 'FAILED';
  error?: string;
}

interface Harness {
  id: 'demo' | 'openai' | 'anthropic' | 'claude-code' | 'codex';
  label: string;
  isAvailable(): Promise<{ available: boolean; reason?: string }>;
  run(ctx: HarnessContext): Promise<HarnessResult>;
}
```

### 10.2 Demo harness

Purpose: make every flow work immediately and deterministically.

- **Foreman**: produces a decision event, a short plan, and a stage dispatch. Uses the heuristic in §8.5.
- **Triage**: lists the repo, searches for keywords from the prompt, identifies 2–4 relevant files, writes a findings artifact with paths and a complexity estimate, and optionally asks a question if the prompt contains `?` and lacks acceptance criteria.
- **Spec**: writes `docs/factory/<work-item>-spec.md` with desired behavior, non-goals, validation criteria, and affected files; creates a draft PR/branch.
- **Implement**: chooses a deterministic change plan:
  - Docs/README prompts → edits the named doc or `README.md` and adds a changelog entry.
  - Bug/fix prompts → modifies the seeded demo bug location and adds a regression test.
  - Feature prompts → adds a small, coherent module/endpoint and a test in the demo repo.
  - Otherwise → adds a `docs/factory/<work-item>.md` note plus a test that asserts the documented behavior.
  - Runs the repo's configured test command, captures stdout/stderr, commits, and creates/updates the PR.
- **Review**: computes the diff, checks for tests, runs tests, scans for TODOs/secrets/unsafe shell, produces findings with file/line, severity, impact, and correction; blocking findings trigger revision.
- **Durations**: simulated step delays default 250–900 ms, multiplied by `HARNESS_DEMO_SPEED`. Tests run for real.
- **Honesty**: every run event and the UI identify the harness as `demo`; the summary says the change is a deterministic demonstration.

### 10.3 Live harnesses

- **OpenAI-compatible** (`openai`): base URL, API key, model; chat completions with tool calling. Works with OpenAI, Azure OpenAI-compatible gateways, OpenRouter, Together, Groq, vLLM, and Ollama (`http://localhost:11434/v1`). Tool loop limited to 40 steps and 15 minutes.
- **Anthropic** (`anthropic`): Messages API with tool use. Same tools and limits.
- **Claude Code** (`claude-code`): spawns `claude -p <prompt> --output-format stream-json` in the workspace if installed. Streams events. Fails with a clear remediation if the CLI is absent.
- **Codex** (`codex`): spawns `codex exec <prompt>` if installed. Same behavior.

For Claude Code and Codex, `agents.auth_secret_id` is required and points to a harness-auth secret; the UI shows it as the Auth dropdown and validates it on save. OpenAI-compatible and Anthropic harnesses read their keys from configuration, not from agent secrets.

Tools available to live harnesses:

`list_files`, `read_file`, `write_file`, `apply_patch`, `search_files`, `run_command`, `git_status`, `git_diff`, `git_log`, `create_branch`, `commit`, `open_pull_request`, `read_skill`, `post_message`.

`run_command` is restricted to the workspace, has a 10-minute timeout, and inherits a scrubbed environment plus configured secrets. `ALLOW_AGENT_COMMANDS=false` disables it and makes live harnesses read-only.

### 10.4 Local Git execution

- Each repository has a local path under `data/repos/<team>/<factory>/<owner>/<name>` (or a user-supplied path).
- Seed repositories are real Git repos with code and tests.
- Implement/spec runs use `git worktree add` from `base_branch` at `data/workspaces/<run-id>`.
- Branch naming: `factory/<work-item-short-id>-<slug>` (spec and implementation share the branch). In multi-repo work, the same name is used in each touched repository and each repository gets its own PR; the work item tracks all of them.
- Commits: imperative subject, body references the work item and run.
- Diff: `git diff <base>...HEAD` plus `--stat`.
- PR records: local PR number per repository, status draft/open/changes/merged/closed.
- Merge: human action runs `git merge --no-ff` (or fast-forward) into the base branch in the local repo, updates the PR, emits events, completes the work item. On conflict, abort the merge, keep the PR open, and surface the conflict; never force-push or resolve on the human's behalf.
- Optional GitHub mode: if `GITHUB_TOKEN` and a real `clone_url` exist, push the branch and create a real PR via the GitHub API. Merge remains human-driven (UI link + webhook).
- Repo templates:
  - `payments-api`: TypeScript HTTP API with refunds/invoices, rate limiting, timezone bug, tests, docs.
  - `webapp`: React/Vite app with a UI flow and a seeded layout bug.
  - `docs`: Markdown documentation site with a broken link and missing section.
  - Each has a `factory.config.json` with `testCommand`, `lintCommand`, and `buildCommand`.

### 10.5 Artifacts and evidence

Every stage produces artifacts: findings, spec Markdown, diff, test output, review report, PR body, screenshots (seed/demo), and logs. Artifacts are hashed (SHA-256), stored in DB (small) or `data/artifacts/<run>/` (large), and rendered in the run detail.

### 10.6 Local verification agent (`VERIFY`)

- A factory may define one or more agents with `agentType: VERIFY`. The foreman dispatches a verification child run after implementation when the diff touches a web UI or the request includes visual acceptance criteria.
- The local verifier starts the changed app from the run workspace with its documented start command, drives the scenario with Playwright, and captures screenshots, browser console output, failed requests, and the tested commit SHA. It uses the Playwright Chromium installed by `npm run setup:browsers`; a missing browser is reported as `verification unavailable`, not as a pass.
- Evidence is attached to the PR and the work item as artifacts. The verifier reports `verified` only when the scenario ran and the expected observable state was reached; otherwise it reports `BLOCKED` with `verification unavailable` and the reason.
- The UI labels this `Local verification` and never presents it as Warp Computer Use. Managed Computer Use, remote browsers, and video capture are out of scope.

---

## 11. Work Intake and Automations

### 11.1 Sources

| Source | Intake path |
|---|---|
| Web chat | `POST /api/v1/factory/:uid/runs` with `prompt` |
| REST API | Same endpoint with an API key |
| Factory MCP | `send_task` tool |
| Custom webhook | `POST /webhooks/w/:uid` + matching automation |
| GitHub | `/webhooks/github` → automation match; label/assign/mention/PR events |
| Slack | `/webhooks/slack` → app_mention/message/reaction |
| Linear | `/webhooks/linear` → issue/comment/agent session |
| Jira | `/webhooks/jira` → issue/status/agent session |
| GitLab | `/webhooks/gitlab` → merge request/push/mention |
| Azure DevOps | `/webhooks/azure-devops` → PR/work item |
| Microsoft Teams | `/webhooks/teams` → app mention/message |
| Schedule | Cron scheduler creates a work item with the automation prompt |
| Direct run | Seeded/demo or CLI `factory run` |

Follow-up events (a reply in a linked thread, comment on a linked issue, or review on a linked PR) continue the existing work item instead of creating a duplicate. Provider defaults apply before user filters; for example, GitHub skips bot events unless the trigger opts in.

### 11.2 Event envelope

```ts
interface FactoryEvent {
  id: string;                 // delivery or generated id
  provider: 'github'|'slack'|'linear'|'jira'|'gitlab'|'azure_devops'|'teams'|'webhook'|'factory'|'schedule';
  event: string;
  payload: unknown;
  deliveryId?: string;
  receivedAt: string;
  factoryId?: string;
  headers?: Record<string,string>;
}
```

Normalizers map provider payloads to the filter fields documented by Warp (repos, labels, branches, authors, keywords, etc.).

### 11.3 Automation matching

- Provider and event must match exactly.
- All filters must match; within a field, `in` matches any, `not_in` excludes any.
- Plain arrays are shorthand for `in`.
- `exists` matches presence/absence.
- Nested payload filters support objects and arrays of objects; arrays match if any element matches.
- Empty optional lists do not restrict.
- Missing keys fail `in`, pass `not_in`.
- Operators on the same field are ANDed.
- Patterns are limited to 10 levels, 64 leaf fields, 32 values per set.
- Validation rejects a value in both `in` and `not_in`, and `exists:false` combined with non-empty `in`.
- Filters never grant access; they only decide whether a run starts.

### 11.4 Scheduler

- Five-field UTC cron or descriptors (`@daily`, `@hourly`, `@every 1h`), parsed with `cron-parser`.
- Scheduler ticks every 15 seconds, claims due schedules atomically, creates a work item at stage TRIAGE with `source_type=SCHEDULE`, and advances `next_run_at`.
- Inline schedules in definitions are supported.
- Pause/resume per automation and per schedule.

### 11.5 Custom webhooks

- Ingress: `POST /webhooks/w/:uid`; 256 KB body limit.
- Auth modes:
  - Bearer token: `Authorization: Bearer <secret>`.
  - URL token: `POST /webhooks/w/:uid/:token`; only the hash is stored and compared in constant time.
  - Provider signature: HMAC schemes for Standard Webhooks/Svix, GitHub (`sha256`), Stripe (`t=...,v1=...`), Vercel, Sentry, PagerDuty.
- Responses: `202 {delivery_id}` accepted; `401` auth; `400` invalid JSON; `404` unknown/disabled/deleted; `413` too large; `429` rate limit with `Retry-After`.
- Delivery identity: configured header, provider delivery header, `X-Warp-Delivery-Id`, then SHA-256 of body. Duplicates return `202` and start nothing.
- Rate limit: 60 deliveries/minute per webhook, in-memory token bucket.
- Delivery log: at least 50 recent deliveries; accepted payload retained, rejected metadata only.
- Payload is attached to the run as `event-payload.json`; the automation prompt is prefixed with a platform envelope marking the payload as untrusted context.
- Max 20 webhooks per factory.

### 11.6 Integration behavior in demo mode

- Inbound webhook signatures are still verified when a secret is configured; tests cover this.
- Outbound messages (Slack replies, Linear/Jira comments, GitHub PR comments) are written to `outbox_messages` with status `SIMULATED` and shown in the work-item conversation as external messages.
- The UI labels integrations `Demo connection`.
- With real tokens, outbound calls are attempted; failures are recorded and surfaced, not silently swallowed.

---

## 12. Definitions as Code

### 12.1 Layout

```
factory.yaml
agents/<name>/agent.md
agents/<name>/skills/<skill>/SKILL.md
automations/<name>/automation.md
runners/<name>.yaml
routers/<name>.yaml
benchmarks/<name>/suite.yaml
benchmarks/<name>/tasks/<task>.yaml
scorers/<name>/scorer.md
skills/<name>/SKILL.md
webhooks/<name>.yaml
```

A resource's name is its path. Exactly one agent has `agentType: FOREMAN` (alias `MAIN`). `model` and `harness` are mutually exclusive. `agentDefaults` declares exactly one. Declaring `secrets` or `mcpServers` replaces the inherited list.

### 12.2 Schemas

Vendor the official `v1alpha1` schemas:

- `factory.schema.json`
- `agent.schema.json`
- `automation.schema.json`
- `scorer.schema.json`
- `runner.schema.json`
- `router.schema.json`
- `webhook.schema.json`
- `benchmark_suite.schema.json`
- `benchmark_suite_task.schema.json`
- `common.schema.json`

Validation uses Ajv 2020-12 with clear file/line errors. The app also exposes Warp-compatible schema endpoints:

- `GET /api/v1/factory-files/schemas`
- `GET /api/v1/factory-files/schemas/:version`
- `GET /api/v1/factory-files/schemas/:version/:document`

### 12.3 Modes

- **Warp-managed**: files are stored in `factory_files`, which is the source of truth; `data/definitions/<factory>` is a rebuilt disk mirror for editing and Git-backed exports. Editable in the UI. Save validates the entire tree, applies it in one DB transaction, then rewrites the mirror. On failure, the last valid definition remains applied.
- **GitHub-backed**: definition lives in a local clone of the configured repo/branch/path. Agents, automations, and scorers are read-only in the UI, with a link to the file. A merge to the production branch triggers a sync.
- **Live-managed**: resources created through the API; no file tree.

### 12.4 Import/export

- `factory validate <path>` validates without applying.
- `factory import <path> --factory <name>` creates/updates resources, including routers and webhooks.
- `factory export <factory> <path>` writes the current definition tree.
- The seed imports adapted official examples with attribution.
- Pull-request checks: a `warp/factory-config`-style check record is created for each import; failures show file/line errors and block apply.
- Skills are scoped factory-wide or per-agent and injected into harness instructions.

### 12.5 Model routers

- `routers/<name>.yaml` defines a factory-owned custom model router. `type` is `complexity` or `prompt`; `default` is a concrete model.
- `complexity` routes `easy`/`medium`/`hard` to concrete models. `prompt` uses an ordered list of `{ description, model }` rules.
- Router names are valid wherever a model is accepted: agent settings, automation overrides, benchmark configurations.
- Resolution is deterministic: `complexity` uses the triage complexity estimate when available, otherwise a prompt-length/keyword heuristic; `prompt` uses keyword and scope matching against rule descriptions. The resolved concrete model is recorded on the run.
- Validation rejects `auto` or another router as a route target. The UI shows routers in the model catalog with a router badge.

### 12.6 Harness identifier mapping

- Official definitions use `oz` (Warp Agent), `claude`/`claude-code`, and `codex`. The clone accepts all of them.
- `oz` resolves to `demo` by default, or to `openai` when an OpenAI-compatible endpoint is configured. `claude`/`claude-code` resolves to `claude-code`; `codex` resolves to `codex`.
- `runs.harness` records the resolved harness; `runs.metadata.requestedHarness` records the requested identifier. The UI labels a mapped harness as simulated or live so the distinction is never hidden.

---

## 13. API Surface

### 13.1 Authentication

- Browser: HttpOnly session cookie, `SameSite=Lax`, 7-day expiry, origin check for cookie-authenticated mutations.
- Machines: `Authorization: Bearer <api-key>`, keys prefixed `wf_`, stored as SHA-256, shown once.
- Agent identities: internal API keys with `actor_type=AGENT`; these cannot call merge/approve endpoints.
- All responses use a consistent error envelope:

```json
{
  "error": {
    "code": "invalid_request",
    "message": "Human-readable message",
    "details": {}
  }
}
```

### 13.2 Endpoints — implemented core

**Factories & tasks**

- `GET /api/v1/factory?search=`
- `GET /api/v1/factory/:uid`
- `POST /api/v1/factory/:uid/runs`
- `GET|POST /api/v1/factory/:uid/tasks`
- `GET|PATCH|DELETE /api/v1/factory/:uid/tasks/:taskUid`
- `POST /api/v1/factory/:uid/tasks/:taskUid/cancel`
- `GET /api/v1/factory/:uid/task-by-conversation`
- `GET /api/v1/factory/:uid/task-by-run`
- `GET /api/v1/factory/:uid/pull-requests`
- `GET /api/v1/factory/:uid/metrics`
- `GET /api/v1/factory/:uid/metrics/run-breakdown`
- `GET /api/v1/factory/:uid/costs/per-pr`
- `GET /api/v1/factory/:uid/costs/per-pr/top`
- `GET /api/v1/factory/:uid/costs/per-pr/by-size`
- `GET /api/v1/factory/:uid/costs/breakdown`

**Runs**

- `POST /api/v1/agent/runs`
- `GET /api/v1/agent/runs` (state, config_name, model_id, creator, source, date filters, cursor)
- `GET /api/v1/agent/runs/:runId`
- `GET /api/v1/agent/runs/:runId/timeline`
- `GET /api/v1/agent/runs/:runId/transcript`
- `GET /api/v1/agent/runs/:runId/conversation`
- `GET /api/v1/agent/runs/:runId/diagnostics`
- `POST /api/v1/agent/runs/:runId/followups`
- `POST /api/v1/agent/runs/:runId/interrupt`
- `POST /api/v1/agent/runs/:runId/cancel`
- `GET /api/v1/agent/conversations/:conversationId`
- `POST /api/v1/agent/conversations/:conversationId/followups`
- `GET /api/v1/agent/models`
- `GET /api/v1/agent/environments`

**Schedules**

- `GET|POST /api/v1/agent/schedules`
- `GET|PUT|DELETE /api/v1/agent/schedules/:scheduleId`
- `POST /api/v1/agent/schedules/:scheduleId/pause`
- `POST /api/v1/agent/schedules/:scheduleId/resume`

**Scorers & benchmarks**

- `GET|POST /api/v1/factory/:uid/scorers`
- `GET|PATCH|DELETE /api/v1/factory/:uid/scorers/:scorerUid`
- `GET /api/v1/factory/:uid/scorers/:scorerUid/results`
- `GET /api/v1/factory/:uid/scorers/:scorerUid/metrics`
- `POST /api/v1/factory/:factoryUid/runs/:runId/scorer_dispatch`
- `POST /api/v1/factory/:factoryUid/scorers/:scorerUid/dispatch`
- `GET /api/v1/factory/runs/:runId/scores`
- `GET|POST /api/v1/factory/:factoryUid/benchmarks`
- `GET|PATCH|DELETE /api/v1/factory/:factoryUid/benchmarks/:suiteUid`
- `POST /api/v1/factory/:factoryUid/benchmarks/:suiteUid/tasks`
- `GET|PATCH|DELETE /api/v1/factory/:factoryUid/benchmarks/:suiteUid/tasks/:taskUid`
- `POST|GET /api/v1/factory/:factoryUid/benchmarks/:suiteUid/runs`
- `GET /api/v1/factory/:factoryUid/benchmarks/:suiteUid/runs/:runUid`
- `POST /api/v1/factory/:factoryUid/benchmarks/:suiteUid/runs/:runUid/cancel`
- `GET /api/v1/factory/:factoryUid/benchmarks/:suiteUid/runs/:runUid/results`
- `GET /api/v1/factory/:factoryUid/benchmarks/:suiteUid/runs/:runUid/trials`
- `GET /api/v1/factory/:factoryUid/benchmarks/:suiteUid/runs/:runUid/trials/:trialUid`

**Schemas, inbox, health**

- `GET /api/v1/factory-files/schemas`
- `GET /api/v1/factory-files/schemas/:version`
- `GET /api/v1/factory-files/schemas/:version/:document`
- `GET /api/v1/factory-inbox`
- `POST /api/v1/factory-inbox/notifications/read`
- `POST /api/v1/factory-inbox/notifications/unread`
- `GET /api/health`
- `GET /api/openapi.json`
- `GET /api/docs`

**Internal app API** (used by the SPA; cookie/API key auth, same envelope):

- `/api/app/me`, `/api/app/switch-user` (demo only)
- `/api/app/factories`, `/api/app/factories/:uid/agents`, `/api/app/factories/:uid/automations`, `/api/app/factories/:uid/automations/:automationUid/test`, `/api/app/factories/:uid/webhooks`, `/api/app/factories/:uid/webhooks/:webhookUid/deliveries`, `/api/app/factories/:uid/repositories`, `/api/app/factories/:uid/environments`, `/api/app/factories/:uid/routers`, `/api/app/factories/:uid/runners`, `/api/app/factories/:uid/skills`, `/api/app/factories/:uid/secrets`, `/api/app/factories/:uid/mcp-servers`, `/api/app/factories/:uid/integrations`, `/api/app/factories/:uid/definition`, `/api/app/factories/:uid/access`
- `/api/app/work-items/:uid`, `/api/app/work-items/:uid/messages`, `/api/app/work-items/:uid/approve-spec`, `/api/app/work-items/:uid/request-spec-changes`, `/api/app/work-items/:uid/answer`, `/api/app/work-items/:uid/merge`, `/api/app/work-items/:uid/cancel`
- `/api/app/runs/:uid`, `/api/app/runs/:uid/events`, `/api/app/runs/:uid/cancel`, `/api/app/runs/:uid/score`
- `/api/app/attention`, `/api/app/attention/:id/resolve`, `/api/app/attention/:id/undo`
- `/api/app/search?q=`
- `/api/app/integrations`, `/api/app/secrets`, `/api/app/mcp-servers`
- `/api/app/admin/diagnostics`, `/api/app/admin/audit`

### 13.3 Pagination and errors

- Cursor pagination for lists: `?limit=50&cursor=<opaque>`; responses include `next_cursor`.
- Error codes mirror the documented Warp set: `invalid_request`, `authentication_required`, `not_authorized`, `resource_not_found`, `conflict`, `feature_not_available`, `internal_error`, `budget_exceeded`, `integration_not_configured`, `integration_disabled`, `operation_not_supported`, `environment_setup_failed`, `infrastructure_timeout`, `agent_process_failed`, `insufficient_credits`, `content_policy_violation`, `external_authentication_required`, `resource_unavailable`.

### 13.4 OpenAPI and SDKs

- Fastify route schemas generate `openapi.json`; Scalar UI at `/api/docs`.
- TypeScript SDK in `src/sdk/client.ts`: typed methods for factories, tasks, runs, scorers, benchmarks, schemas.
- Python SDK in `sdk/python/warp_factory/client.py`: sync `httpx` client with the same core methods.
- Both are thin wrappers and are tested against a running server.

---

## 14. Factory MCP

### 14.1 Server

- Streamable HTTP endpoint: `/api/v1/mcp/factory`.
- stdio entry: `npm run mcp`.
- Auth: bearer API key or demo session token; no read-only scopes (documented).
- Tool results are JSON with links to the local UI.

### 14.2 Tools (all 20)

| Tool | Behavior |
|---|---|
| `list_factories` | Factories visible to the caller |
| `get_factory_file_schema` | Catalog or one schema document |
| `validate_factory_files` | Validate a definition tree without applying |
| `list_teams` | Current memberships |
| `create_team` | Create the first team (onboarding) |
| `join_team` | Join a discovered team |
| `get_team_funding_status` | Demo funding status |
| `list_forge_repositories` | Repositories visible through a connected forge |
| `list_tracker_scopes` | Linear teams / Jira projects |
| `start_connection` | Begin an integration connection (demo or OAuth URL) |
| `get_connection_status` | Connection state |
| `create_factory` | Create a factory from selections |
| `list_tasks` | Tasks with filters |
| `search_task` | Search titles across factories |
| `get_task` | Details, runs, outputs, optional local setup commands |
| `message_foreman` | Send a message to a task's foreman |
| `get_conversation` | Read the foreman conversation |
| `send_task` | Create a task or hand work back to an existing task |
| `list_notification_routes` | Available destinations (demo) |
| `complete_task` | Mark a task complete |

`get_task(start_working=true)` returns suggested Git commands for an isolated worktree; the server never modifies the caller's checkout.

---

## 15. Integrations

### 15.1 Providers

| Provider | Inbound | Outbound (live) | Demo |
|---|---|---|---|
| GitHub | HMAC `X-Hub-Signature-256`; issues, PRs, comments, reviews, push, checks | PR comments, issue comments, PR creation if token | Outbox + local PR |
| Slack | `X-Slack-Signature` v0; URL verification; app_mention, messages, reactions | `chat.postMessage` if bot token | Outbox threads |
| Linear | `Linear-Signature` HMAC; issue/comment/agent session events | Issue comments, state updates if API key | Outbox |
| Jira | `X-Atlassian-Webhook-Identifier` + shared secret header/query; issue/status events | Comments/transitions if API token | Outbox |
| GitLab | `X-Gitlab-Token`; merge request/push/mention | MR notes if token | Outbox |
| Azure DevOps | Shared secret header/query; PR/work item events | PR threads if token | Outbox |
| Microsoft Teams | Bearer secret; app mention/message | Incoming webhook if URL | Outbox |
| Custom webhook | Bearer/URL token/signature | None | Full delivery log |

### 15.2 Connection UI

- Connect/disconnect per factory.
- Shows account, scopes/permissions, status, last event.
- `Demo connection` badge when simulated.
- Secrets are never displayed after creation.

### 15.3 Outbound message log

Every attempted outbound message is stored with provider, target, body, status, and error. The work-item conversation shows external messages with a provider badge and “simulated” label when applicable.

---

## 16. UI and UX

### 16.1 Design language

- Off-white canvas `#F6F6F7`, white panels, ink `#131316`, muted `#6B6B76`, hairline `#E7E7EA`.
- Primary action: black pill/rounded rectangle. Accent: indigo `#5B4BF5`; secondary violet `#8B5CF6`.
- Agent tiles: pastel backgrounds with dark icons:
  - Foreman: violet `#F1EBFF`, workflow icon.
  - Triage: neutral `#F4F4F5`, dashed circle.
  - Spec: peach `#FFF1E6`, braces.
  - Implement: blue `#EAF2FF`, code.
  - Review: pink `#FFEAF4`, messages.
  - Verify: mint `#E8F7EE`, shield-check.
- Typography: Inter for UI; JetBrains Mono for metadata, stage codes, timestamps, and code. Fonts are self-hosted or use system fallbacks; the app never fetches fonts from a CDN at runtime.
- 10–12 px radii, 1 px borders, restrained shadows, generous whitespace.
- Dotted-grid background on login and empty states.
- Motion: subtle 120–180 ms transitions; live status pulse; no gratuitous animation.
- Dark mode: optional toggle using the same tokens; default light.

### 16.2 Routes

| Route | Page |
|---|---|
| `/login` | Split hero login; demo user cards and email/password |
| `/` | Home inbox: Waiting on you, Active, Complete, Blocked, Failed; search; grouped lists; side pane |
| `/factories/new` | 3-step setup wizard: code host/repos → details → agents/integrations |
| `/factories/:uid` | Dashboard: metrics, charts, run breakdown, top PRs, scorer cards, self-improvement |
| `/factories/:uid/activity` | Activity feed |
| `/factories/:uid/agents` | Agent hierarchy + cards |
| `/factories/:uid/agents/:name` | Agent settings, prompt, skills, runs |
| `/factories/:uid/automations` | Automation list/editor + Webhooks tab |
| `/factories/:uid/runs` | Run list |
| `/factories/:uid/scorers` | Scorer list/editor/results |
| `/factories/:uid/self-improvement` | Proposals and PRs |
| `/factories/:uid/benchmarks` | Suites, runs, results, comparison |
| `/factories/:uid/definition` | File tree + editor + validation |
| `/factories/:uid/settings` | Identity, repos, PR authorship, analysis model, runners, access, delete |
| `/work-items/:uid` | Conversation, stage timeline, approvals, PR, artifacts |
| `/runs/:uid` | Run timeline, transcript, sub-agents, artifacts, cost |
| `/runs` | All runs |
| `/integrations` | Team integrations |
| `/secrets` | Team/factory secrets |
| `/mcp` | MCPs and apps |
| `/settings` | Profile, API keys, appearance |
| `/admin/diagnostics` | Queue, scheduler, disk, harness status (Admin) |
| `/admin/audit` | Audit log (Admin) |

### 16.3 Key components

- App shell: global sidebar + factory sub-nav + top bar (breadcrumb, search, New).
- `NewChat` composer: factory selector, prompt, send; appears globally.
- `StageTimeline`: horizontal/vertical stage progress with checkpoints and timestamps.
- `WorkItemCard`, `RunRow`, `AttentionRow`, `AgentCard`, `AgentHierarchy`, `StatusPill`.
- `MetricCard`, `AreaChart`, `BarChart`, `Sparkline`, `ScorerCard`.
- `PRPanel`: all linked PRs, status, diff stats, checks, review findings, merge action per PR (permission-gated).
- `SpecReviewPanel`: markdown spec + approve/request changes.
- `QuestionPanel`: question + answer form.
- `AutomationEditor`: trigger rows, filter builder, test filter, prompt, agent.
- `WebhookDeliveryTable`: status, delivery ID, size, matched automations, payload viewer.
- `DefinitionEditor`: file tree, editor, validation results, save/diff.
- `CommandPalette`: Cmd/Ctrl+K across factories, work items, runs, agents, pages.
- `DemoBanner`: “Local demo · harness: demo · integrations simulated” with details.
- `UserMenu`: demo user switch (permission testing), logout.

### 16.4 States

- Loading skeletons, empty states, error boundaries, toasts.
- Empty states use dotted-grid illustrations and a single primary action.
- Every destructive action has confirmation.
- Permission-denied actions are hidden or disabled with an explanation.
- Live updates show a subtle “Live” indicator.

### 16.5 Accessibility

- Keyboard navigable, visible focus rings, semantic landmarks, labels, ARIA for dialogs/tabs.
- Color contrast meets WCAG AA for text.
- Reduced motion respected.
- Status is never conveyed by color alone; text labels accompany pills.

---

## 17. Permissions and Security

### 17.1 Authorization

- RBAC enforced server-side on every route; UI mirrors it.
- Factory roles: ADMIN, EDITOR, FACTORY_USER, VIEWER.
- Team roles plus per-factory overrides, with priority: factory role → team role → workspace default. A user with no role has no factory access; the seed assigns explicit roles.
- Merge/approve endpoints reject agent identities.
- Spec approval and PR merge require Admin, Editor, or Factory user; Viewer is read-only.
- API keys inherit the user's role; optional scopes narrow access.

### 17.2 Secrets

- AES-256-GCM at rest with a 32-byte `FACTORY_SECRET_KEY` (base64 or hex); random IV per secret; auth tag stored. In demo mode a key is generated under `data/` when unset; non-demo startup fails with a clear error if the key is missing or invalid.
- Plaintext returned only on creation/reveal (explicit action) and injected into run environments.
- Secrets are never included in logs, events, API responses, or artifacts.
- Secret names are validated (`A-Z`, `0-9`, `_`).
- Attaching a secret to an agent is an Editor action.

### 17.3 Sessions and API keys

- scrypt password hashing with per-user salt.
- Session tokens random 32 bytes, stored hashed, HttpOnly cookie. `SESSION_SECRET` signs cookies; demo mode generates one under `data/` when unset.
- API key prefix + secret, stored hashed; last used timestamp.
- Login rate limiting (5 failures/minute per IP/email).
- Demo user switcher only when `DEMO_MODE=true`.

### 17.4 Execution safety

- Agent commands run only inside the run workspace, with a timeout and scrubbed environment.
- `ALLOW_AGENT_COMMANDS=false` disables command execution.
- Path traversal is rejected for file tools.
- Git operations are restricted to configured repositories.
- Outbound HTTP for integrations and model providers uses allowlisted hosts; custom OpenAI-compatible base URLs require an explicit allowlist entry, with `localhost` allowed by default for Ollama.
- MCP URL servers are user-configured; the UI warns that they can reach internal networks. Local mode only.
- Webhook bodies are limited, verified, deduplicated, and rate-limited.
- HTML in Markdown is disabled; links are sanitized.

### 17.5 Audit

- Every mutation writes an `audit_log` entry: actor, action, subject, detail.
- Run events are append-only.
- Deletion is soft where practical; factory deletion is hard with confirmation and cascades.

---

## 18. Measurement

### 18.1 Metrics

- **Total runs**: all runs, with breakdowns by agent type, status, source, model, harness.
- **PRs opened**: PRs first observed in the range.
- **PRs merged**: of the PRs opened in the range, how many later merged. Opened and merged use different sources, so a range's merged count can exceed its opened count.
- **Autonomy**: merged PRs in the range with `human_push_count = 0` divided by merged PRs in the range.
- **PR cycle time**: for PRs merged in the range, median kickoff→PR, PR→first review, first review→merge; headline is kickoff→merge. Stage medians do not sum.
- **Cost per PR**: median cost of PRs opened in the range; run cost includes children and splits evenly across PRs.
- **Most expensive PRs**: top 10 by cost among PRs opened in the range.
- **Run breakdown**: by status, agent, source, model.
- **Scorer cards**: recent classification distribution.
- **Self-improvement PRs**: three newest, independent of range.

Cost model: per-model input/output token rates, per-minute compute, per-run platform fee; all configurable; estimates only.

### 18.2 Scorers

- Fields: name, description, agents, labels (value, description, score), passing score, sampling rate, judge model, self-improvement flag, instructions.
- Automatic sampling after terminal runs; on-demand scoring replaces the prior result.
- Demo judge: deterministic heuristics based on artifacts (tests present/run, findings actionable, scope). Live judge: LLM with the scorer instructions and run evidence.
- Results store classification, score, pass/fail, reasoning, and links to the run.

### 18.3 Benchmarks

- Suite targets one agent; tasks have prompt + correctness criteria.
- Launch chooses 2+ configurations (harness/model/runner), scorers, and repetitions.
- Trials run sequentially or with limited concurrency; each trial is a run.
- Results: overall recommendation (highest quality with comparable coverage), most efficient, lowest cost; comparison chart; per-task scorer grids; expandable trials.
- Cancel stops pending trials and marks the run cancelled.
- Seeded benchmark results demonstrate the UI.

### 18.4 Self-improvement

- Enabled per scorer.
- Groups repeated failures by scorer/agent/pattern.
- Demo analyzer proposes a specific change (e.g., add a test step to the implement prompt, clarify review criteria), creates a branch/commit/PR against the definition or app repo.
- Live analyzer uses the configured analysis model.
- Proposals are PRs; nothing is adopted automatically. The UI lists open/merged/closed proposals.

---

## 19. Seed and Demo Data

### 19.1 Users

| User | Role | Purpose |
|---|---|---|
| Ada Lovelace (`ada@acme.dev`) | Admin | Primary demo account |
| Lin Chen (`lin@acme.dev`) | Editor | Factory configuration |
| Sam Rivera (`sam@acme.dev`) | Factory user | Run work, approve specs |
| Vic Owen (`vic@acme.dev`) | Viewer | Read-only checks |

Password for all demo users: `factory` (displayed on login in demo mode).

### 19.2 Factories

- **Payments** — full default agents, three repos, integrations (GitHub, Slack, Linear), automations, scorers, benchmarks.
- **Docs** — review-only factory with a foreman and one reviewer agent, plus a PR-opened automation.
- **Web** — product-change factory with a custom agent, a `VERIFY` agent, and a UI verification automation.

### 19.3 Repositories

- `acme/payments-api` — TypeScript HTTP API (refunds, invoices, idempotency), tests, docs; contains a seeded timezone bug.
- `acme/webapp` — React/Vite UI with a checkout flow and a seeded responsive bug.
- `acme/docs` — Markdown docs site with a broken link and missing local-development section.

Each is a real local Git repository with `factory.config.json` (test/lint/build commands).

### 19.4 Work items

Seeded across every stage/status, with coherent conversations, runs, events, artifacts, PRs, and approvals:

1. “Add idempotency keys to refunds” — in review, PR open, one advisory finding.
2. “Fix timezone bug in invoice PDF” — waiting on spec approval.
3. “Add a Local development section to README” — complete, merged autonomously.
4. “Investigate 500s on checkout” — triage blocked on a question.
5. “Rate-limit the public API” — implementation failed setup, blocked.
6. “Add dark mode to the web app” — spec approved, implementation in progress.
7. “Broken link in getting-started docs” — complete, review-only factory.
8. “Nightly dependency audit” — scheduled run with a report.

### 19.5 History

- 90 days of realistic runs, PRs, costs, and merges for dashboard charts.
- A mix of autonomous and human-pushed PRs, S/M/L/XL sizes, and varied cycle times.
- Scorer results for ~20 runs with reasoning.
- One benchmark suite with two completed runs and three configurations.
- One open self-improvement PR.
- A `by-task` model router and one local verification run with screenshots attached to its PR.

### 19.6 Integrations and webhooks

- GitHub, Slack, and Linear connected in demo mode.
- Custom webhooks: `Sentry alerts` (signature) and `Internal CI` (bearer), with delivery history including accepted, duplicate, and rejected auth examples.
- Automations: labeled issue, PR opened, Slack app mention, nightly dependency audit, Sentry fatal issue, docs push check.

---

## 20. Observability and Operations

- Structured JSON logs with request IDs, actor, factory, work item, and run IDs.
- `/api/health` returns DB, worker, scheduler, and harness status.
- Startup logs: DB path, seed status, harness availability, integration modes.
- Graceful shutdown: stop claiming runs, finish or requeue the active run, close DB.
- Admin diagnostics page: queue depth, stale runs, scheduler next ticks, disk usage, harness availability.
- Audit log page (Admin).
- Data directory is documented and gitignored.

---

## 21. Testing Strategy

### 21.1 Unit

- Lifecycle transitions, skip rules, revision limit, cancellation, completion rules.
- Automation filter matcher: all operators, aliases, nested payloads, arrays, missing keys, limits, validation.
- Cron parsing and next-run calculation.
- Webhook auth (bearer/url/signature), dedupe, size limit, rate limit, payload filters.
- Definition parser/validator: valid and invalid trees, schema errors, resource references, model/harness exclusivity, router targets, foreman uniqueness.
- Model router resolution for complexity and prompt rules.
- Queue claim ordering, global/per-factory concurrency, and stale-run recovery.
- Permissions matrix and agent merge rejection.
- Metrics aggregation: autonomy, medians, cost split, size buckets.
- Cost calculation and token accounting.
- Secret encryption/decryption and redaction.
- Git helpers: branch naming, worktree lifecycle, diff/stat.
- Verification agent: success requires captured evidence; unavailable browser yields BLOCKED and records the tested SHA.

### 21.2 API integration (Fastify inject)

- Auth: session, API key, agent key, invalid/expired.
- Factory CRUD, task dispatch, follow-ups, cancel, task by run/conversation.
- Factory configuration: repositories, environments, routers, agent auth secrets.
- Run listing/filtering, transcript/timeline, diagnostics.
- Approvals, questions, attention resolve/undo, merge.
- Scorers dispatch/results; benchmarks create/run/results.
- Webhook endpoints with valid/invalid signatures, duplicates, rate limits.
- MCP tool calls over the transport.
- Schema endpoints and definition validation.
- Error envelope and status codes.

### 21.3 End-to-end (Playwright)

1. Login as Ada.
2. Open Payments factory, send an ambiguous feature request that the foreman routes through triage and spec.
3. Watch foreman/triage/spec runs progress live.
4. Approve the spec; implementation starts.
5. Review the PR, diff, tests, and review findings.
6. Request changes once; verify the revision loop.
7. Merge; verify the work item completes and dashboard metrics update.
8. Open the Docs factory, verify review-only behavior.
9. Open the Web factory, run a UI change, and verify the `Local verification` evidence and tested commit.
10. Create a custom agent and an automation; test a webhook filter.
11. Switch to Viewer; verify read-only enforcement.
12. Open the definition editor and validate a change, including a model router.
13. Run the benchmark page and scorer on-demand flow.
14. Capture screenshots for delivery.

### 21.4 Build and smoke

- `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`.
- `npm run setup:browsers` installs Chromium for local verification when that feature is enabled.
- `npm start` with a fresh DB; health check; static assets; one API call.
- `factory validate` against the seeded definition tree.
- Python SDK smoke test against the running server.

---

## 22. Delivery Phases

1. **Foundation** — repository, config, DB schema/migrations, crypto, auth, RBAC, seed skeleton, design tokens, app shell, login.
2. **Domain + UI** — factories, repositories, agents, routers, skills, runners, environments, secrets, MCP servers, integrations, definitions import/export, work items, conversations, SSE.
3. **Orchestrator** — queue, lifecycle, foreman policy, demo harness, Git worktrees, PRs, approvals, questions, attention, local verification, merge.
4. **Intake** — automations, matcher, scheduler, webhooks, provider adapters, outbox, home.
5. **Measurement** — dashboard metrics/charts, scorers, benchmarks, self-improvement.
6. **Developer surface** — REST API, OpenAPI, API keys, MCP server (20 tools), CLI, TS/Python SDKs.
7. **Polish + proof** — full seed history, responsive/accessibility pass, tests, E2E, screenshots, feature matrix, REA report, README.

Each phase ends with tests and a runnable app; no phase leaves the app broken. The implementation plan is organized by these phases, and a phase may be split into smaller plans if it grows beyond one reviewable change.

---

## 23. Risks and Mitigations

| Risk | Mitigation |
|---|---|
| Scope is large | Phased delivery; each phase runnable; core lifecycle first |
| Demo harness feels fake | Real Git, tests, diffs, artifacts; explicit demo labels; live harness path |
| SQLite concurrency | Single process, WAL mode, transactions, one active run per work item |
| Git worktree conflicts | Per-run worktrees, branch locking, cleanup |
| Webhook security bugs | Raw-body verification, tests for each mode, dedupe, limits |
| Command execution danger | Workspace-only, timeout, scrubbed env, feature flag, warning |
| Official schema drift | Vendored schemas pinned to `v1alpha1`; validation tests |
| UI scope | Reusable component system; pages prioritized by core loop |
| Lost evidence during restarts | Research artifacts saved in `docs/` and `docs/evidence/`, not only `/tmp` |
| Integration expectations | Demo/simulated labels; real tokens optional; documented limitations |

---

## 24. Acceptance Checklist

- [ ] Clean install and dev start work.
- [ ] Seed creates users, factories, repos, work items, runs, metrics, scorers, benchmarks.
- [ ] Full lifecycle works end-to-end in the UI and via API/MCP.
- [ ] Human spec approval and merge gates are enforced server-side.
- [ ] Agents cannot merge or approve specs.
- [ ] Real local branches, commits, diffs, tests, and PR records exist.
- [ ] All 20 MCP tools are implemented and tested.
- [ ] Custom webhooks pass auth/dedupe/limit/filter tests.
- [ ] Definitions validate against official schemas; import/export round-trips.
- [ ] Model routers resolve to concrete models and reject invalid targets.
- [ ] Local verification requires captured evidence and records the tested commit.
- [ ] Follow-up and interrupt semantics work without duplicating work items.
- [ ] Dashboard metrics match seeded data and recompute after new runs.
- [ ] Scorers and benchmarks run and persist results.
- [ ] Permissions are enforced and visible in the UI.
- [ ] SSE updates work without refresh.
- [ ] `npm run build`, `npm start`, unit/API/E2E tests pass.
- [ ] Feature matrix and REA report are complete.
- [ ] Screenshots captured for login, home, dashboard, agents, work item, runs, automations, benchmarks.

---

## 25. Appendix A — Documented Feature Matrix Source

The implementation matrix in `docs/FEATURE_MATRIX.md` maps each documented page/feature to:

- **Implemented** — working in the app, with tests.
- **Partial** — modeled/visible but simplified, with the limitation stated.
- **Simulated** — behavior present with local/mock transport; real credentials optional.
- **Out of scope** — intentionally excluded, with rationale.

Key Warp features to map:

- Overview, quickstart, work items, foreman, default agents, stages, checkpoints, handoff, completion.
- Agent configuration, custom agents, models, harnesses (Warp/Claude Code/Codex), authentication, model routers.
- Factory skills (factory-wide and agent-scoped).
- Automations, events/filters for all providers, schedules, custom webhooks, follow-up routing.
- Definitions as code, schema validation, PR checks, Warp-managed vs GitHub-backed vs live.
- Permissions (Factory user/Editor/Admin), factory access overrides, follow-up restrictions.
- Infrastructure: runners, environments, Warp-hosted vs self-hosted, network policies, cloud providers, MCP servers, secrets.
- Code forges: GitHub, GitLab, Azure DevOps, other forges.
- Integrations: Slack, Teams, Linear, Jira, permissions.
- Measure and improve: dashboard metrics, scorers, self-improvement, benchmarks.
- Verification: `VERIFY` agents, local Playwright evidence, Computer Use limitations.
- Developer tools: Factory API, Agent & run endpoints, SDKs, Factory MCP, webhooks.
- Home, inbox, dashboard, factory runs, factory definition, settings.

## 26. Appendix B — API Compatibility Notes

- Paths and resource names follow the public Warp Platform API where documented.
- Response shapes are a compatible subset, not byte-identical. Fields not documented are designed for this app and documented in OpenAPI.
- Factory and task `uid` values are UUIDs. Internal IDs are prefixed ULIDs.
- Error codes use the documented Warp names.
- `POST /factory/:uid/runs` resolves the foreman server-side, as documented.
- Agent and run endpoints support the documented state filters and follow-up/cancel semantics.
- Factory-owned model routers are supported; router targets must be concrete models.
- Networking policies, cloud-provider federation, managed self-hosted workers, managed Computer Use, egress ranges, identities, and artifact download endpoints are documented as out of scope in the feature matrix (local single-team app).

## 27. Appendix C — Attribution

- Warp documentation, schemas, and examples are used as behavioral references. Warp and Warp Factories are trademarks of Warp. This project is not affiliated with or endorsed by Warp.
- Official example definitions are MIT licensed; adapted copies retain the license notice in `THIRD_PARTY_NOTICES.md`.
- REA is used as an analysis tool; its license and notices are respected.
- All other code and design in this project are original.
