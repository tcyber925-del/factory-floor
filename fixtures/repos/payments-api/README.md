# payments-api

HTTP API for refunds and invoices. Node 24, no runtime dependencies.

## Layout

- `src/money.ts` — integer-cent arithmetic and currency formatting.
- `src/dates.ts` — invoice date formatting for tenant timezones.
- `src/refunds.ts` — refund creation and idempotency handling.
- `tests/` — `node --test` suites.

## Commands

- `node --test` — run the test suite.
