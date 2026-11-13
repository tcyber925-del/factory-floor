# Phase 1 Acceptance

- Date: 2026-11-13
- Verified commit: 5e782d2
- Node: 24.x
- Platform: Linux

## Automated checks

| Check | Command | Result |
|---|---|---|
| TypeScript | `npm run typecheck` | PASS |
| Lint | `npm run lint` | PASS |
| Unit and API | `npm test` | PASS |
| E2E | `npm run test:e2e` | PASS |
| Build | `npm run build` | PASS |

## Manual checks

- [ ] Ada sees three factories with the Admin role.
- [ ] Lin sees three factories with the Editor role.
- [ ] Sam sees three factories with the Factory user role.
- [ ] Vic sees three factories with the Viewer role.
- [ ] Logout returns to `/login` and the old session is rejected.
- [ ] An agent API key is rejected after revocation.
- [ ] Six failed logins return `429` with `Retry-After`.
- [ ] A cookie mutation with a foreign `Origin` returns `403`.
- [ ] `npm start` serves the built SPA and `/api/health` reports `ok`.

## Notes

- No external credentials were required.
- The demo database was recreated from scratch before the final run.
```