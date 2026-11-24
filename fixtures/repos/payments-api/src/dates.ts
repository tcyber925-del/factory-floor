/**
 * Invoice dates are rendered in the tenant's timezone.
 *
 * Known defect: the date is derived from the UTC calendar day, so tenants east
 * of UTC can see yesterday's date on an invoice issued late in their day.
 */
export function invoiceDate(issuedAt: Date, _tenantTimezone: string): string {
  const year = issuedAt.getUTCFullYear();
  const month = String(issuedAt.getUTCMonth() + 1).padStart(2, '0');
  const day = String(issuedAt.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** ISO 8601 timestamp, always UTC, for storage and logs. */
export function timestamp(issuedAt: Date): string {
  return issuedAt.toISOString();
}
