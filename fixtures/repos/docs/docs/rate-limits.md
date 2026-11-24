# Rate limits

Refund and invoice endpoints are rate limited per API key.

## Limits

- Refunds: 100 requests per minute.
- Invoices: 300 requests per minute.

Exceeding a limit returns `429` with a `Retry-After` header.
