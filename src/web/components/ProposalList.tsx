import { useState } from 'react';
import type { Proposal } from '../lib/api';
import { formatDateTime } from '../lib/format';
import Badge from './ui/Badge';

const FILTERS = ['OPEN', 'MERGED', 'CLOSED'] as const;

/** §18.4: proposals are PRs a human reviews. Nothing is adopted automatically. */
export default function ProposalList({ proposals }: { proposals: Proposal[] }) {
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>('OPEN');
  const visible = proposals.filter((proposal) => proposal.status === filter);

  return (
    <div className="grid gap-3">
      <div role="tablist" aria-label="Proposal status" className="flex gap-1">
        {FILTERS.map((status) => (
          <button
            key={status}
            type="button"
            role="tab"
            aria-selected={filter === status}
            onClick={() => setFilter(status)}
            className={`rounded-lg px-3 py-1.5 text-sm ${
              filter === status
                ? 'bg-[var(--canvas)] font-medium'
                : 'text-[var(--muted)] hover:bg-[var(--canvas)]'
            }`}
          >
            {status.charAt(0) + status.slice(1).toLowerCase()} (
            {proposals.filter((proposal) => proposal.status === status).length})
          </button>
        ))}
      </div>

      {visible.length === 0 ? (
        <p data-testid="proposal-list-empty" className="text-sm text-[var(--muted)]">
          No {filter.toLowerCase()} proposals.
        </p>
      ) : (
        <ul data-testid="proposal-list" className="grid gap-3">
          {visible.map((proposal) => (
            <li
              key={proposal.uid}
              data-testid={`proposal-${proposal.uid}`}
              className="rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-5"
            >
              <div className="flex flex-wrap items-center gap-2">
                <Badge>{proposal.status}</Badge>
                {proposal.pullRequest && (
                  <span className="mono text-[10px] uppercase tracking-[0.12em] text-[var(--muted)]">
                    {proposal.pullRequest.url ? (
                      <a
                        href={proposal.pullRequest.url}
                        className="text-[var(--accent)] hover:underline"
                      >
                        PR #{proposal.pullRequest.number}
                      </a>
                    ) : (
                      `PR #${proposal.pullRequest.number}`
                    )}{' '}
                    · {proposal.pullRequest.status}
                  </span>
                )}
                <span className="mono ml-auto text-[10px] uppercase tracking-[0.12em] text-[var(--muted)]">
                  {formatDateTime(proposal.createdAt)}
                </span>
              </div>
              <p className="mt-2 text-sm">{proposal.summary}</p>
              <p className="mono mt-2 text-[10px] uppercase tracking-[0.12em] text-[var(--muted)]">
                {proposal.groupKey}
              </p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
