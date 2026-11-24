# Refunds

A refund reverses a captured payment, in whole or in part.

## Idempotency

Send an `Idempotency-Key` header with every refund request. A retried request
with the same key replays the original refund rather than issuing a second one.

The replay window is currently undocumented.
