# webapp

Console UI for the payments platform. Node 24, no runtime dependencies.

## Layout

- `src/layout.ts` — grid and breakpoint helpers for the console shell.
- `src/format.ts` — display formatting for amounts and dates.
- `tests/` — `node --test` suites.

## Commands

- `node --test` — run the test suite.

## Known issue

The console sidebar collapses to a single column on tablet widths; the seeded
layout bug lives in `src/layout.ts`.
