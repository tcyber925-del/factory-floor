import { ArrowDownLeft, ArrowUpRight } from 'lucide-react';
import { Link } from 'react-router-dom';
import EmptyState from './ui/EmptyState';
import type { DeliveryOutcome, WebhookDeliverySummary } from '../lib/types';

const OUTCOME_STYLE: Record<DeliveryOutcome, string> = {
  ACCEPTED: 'bg-[var(--success-bg)] text-[var(--success)]',
  DUPLICATE: 'bg-[var(--triage-bg)] text-[var(--muted)]',
  NOT_FOUND: 'bg-[var(--danger-bg)] text-[var(--danger)]',
  UNAUTHORIZED: 'bg-[var(--danger-bg)] text-[var(--danger)]',
  INVALID_JSON: 'bg-[var(--amber-bg)] text-[var(--amber)]',
  TOO_LARGE: 'bg-[var(--amber-bg)] text-[var(--amber)]',
  RATE_LIMITED: 'bg-[var(--amber-bg)] text-[var(--amber)]',
};

const OUTCOME_LABEL: Record<DeliveryOutcome, string> = {
  ACCEPTED: 'Accepted',
  DUPLICATE: 'Duplicate',
  NOT_FOUND: 'Not found',
  UNAUTHORIZED: 'Unauthorized',
  INVALID_JSON: 'Invalid JSON',
  TOO_LARGE: 'Too large',
  RATE_LIMITED: 'Rate limited',
};

/** §11.5: a rejected delivery keeps metadata only, so no payload is shown. */
export default function WebhookDetail({
  deliveries,
}: {
  deliveries: WebhookDeliverySummary[];
}) {
  if (deliveries.length === 0) {
    return (
      <EmptyState
        icon={ArrowDownLeft}
        title="No deliveries yet."
        description="A delivery appears here as soon as the endpoint receives one, whether or not it was accepted."
      />
    );
  }

  return (
    <div className="overflow-x-auto rounded-xl border border-[var(--hairline)]">
      <table className="w-full text-sm">
        <caption className="sr-only">Delivery log, newest first</caption>
        <thead className="bg-[var(--canvas)] text-left text-xs uppercase tracking-wider text-[var(--muted)]">
          <tr>
            <th scope="col" className="px-4 py-2 font-medium">Received</th>
            <th scope="col" className="px-4 py-2 font-medium">Delivery</th>
            <th scope="col" className="px-4 py-2 font-medium">Outcome</th>
            <th scope="col" className="px-4 py-2 font-medium">Work item</th>
          </tr>
        </thead>
        <tbody>
          {deliveries.map((delivery) => (
            <tr key={delivery.id} className="border-t border-[var(--hairline)]">
              <td className="whitespace-nowrap px-4 py-2 text-[var(--muted)]">
                {new Date(delivery.receivedAt).toLocaleString()}
              </td>
              <td className="mono max-w-[24ch] truncate px-4 py-2" title={delivery.deliveryId}>
                {delivery.deliveryId}
              </td>
              <td className="px-4 py-2">
                <span
                  className={`mono inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium uppercase tracking-[0.1em] ${OUTCOME_STYLE[delivery.outcome] ?? 'bg-[var(--triage-bg)] text-[var(--muted)]'}`}
                >
                  {delivery.outcome === 'ACCEPTED' ? (
                    <ArrowDownLeft size={11} aria-hidden="true" />
                  ) : (
                    <ArrowUpRight size={11} aria-hidden="true" />
                  )}
                  {OUTCOME_LABEL[delivery.outcome] ?? delivery.outcome}
                </span>
              </td>
              <td className="px-4 py-2">
                {delivery.workItemUid === null ? (
                  <span className="text-[var(--muted)]">Did not start work</span>
                ) : (
                  <Link
                    to={`/work-items/${delivery.workItemUid}`}
                    className="text-[var(--accent)] hover:underline"
                  >
                    Open
                  </Link>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
