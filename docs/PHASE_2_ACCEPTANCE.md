# Phase 2 Acceptance

## Scope delivered

- Domain schema and migration for repositories, agents, routers, skills, runners,
  environments, secrets, MCP servers, integrations, work items, conversations,
  factory files, and config checks.
- Definition import/export and validation against the vendored v1alpha1 schemas.
- Internal app APIs for all domain resources, search, SSE, and demo user switching.
- UI: shell, inbox, composer, factory dashboard, wizard, settings, agents,
  routers, runners, environments, skills, secrets, MCP, integrations,
  definition editor, and work-item conversation with live updates.
- Seeded demo factories: Payments, Docs, Web.

## Automated checks

| Check | Command | Result |
|---|---|---|
| Typecheck | `npm run typecheck` | Pass |
| Lint | `npm run lint` | Pass |
| Unit and API tests | `npm test` | Pass |
| Production build | `npm run build` | Pass |
| Playwright E2E | `npm run test:e2e` | Pass |
| Production smoke | `npm run build && PORT=3000 APP_URL=http://localhost:3000 npm start` then `curl -fsS http://localhost:3000/api/health` | Pass |

## Manual checks

1. Sign in as Ada and confirm all three factories appear in the sidebar and inbox.
2. Create a work item from the composer and confirm it appears in the inbox.
3. Open the seeded review item and confirm the timeline, messages, and checkpoint.
4. Open the same item in two tabs, reply in one, and confirm the other updates.
5. Switch to Vic from the account menu and confirm mutations are hidden.
6. Create, reveal, rotate, and delete a secret as Ada; confirm the value never
   appears after a reload and the audit log has no plaintext.
7. Apply a valid definition change and confirm the dashboard reflects it.
8. Apply an invalid definition and confirm the factory is unchanged.
9. Restart the server and confirm the seed does not duplicate rows.

## Known limits

- The orchestrator, agent execution, Git worktrees, pull requests, approvals,
  questions, and merges are Phase 3.
- Automations, schedules, webhooks, and outbound deliveries are Phase 4.
- Scorers, benchmarks, self-improvement, and dashboard run metrics are Phase 5.
- Live OAuth is not provisioned. Integrations are simulated in demo mode and
  return 501 in non-demo mode.
- macOS and Windows runners are modeled and visible; only Linux executes locally.
- The UI is light mode only in Phase 2; the dark-mode toggle is Phase 7 polish.
