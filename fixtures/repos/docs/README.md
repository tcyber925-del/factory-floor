# Payments platform docs

Markdown documentation site for the payments platform.

## Layout

- `docs/index.md` — landing page and table of contents.
- `docs/refunds.md` — refund lifecycle and idempotency.
- `docs/invoices.md` — invoice generation and timezones.
- `tests/` — link and structure checks run with `node --test`.

## Commands

- `node --test` — run the documentation checks.

## Known issues

- The invoice timezone behaviour is undocumented (see `docs/invoices.md`).
