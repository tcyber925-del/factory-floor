import type { WorkItemStatus } from '../../lib/types';

const MAP: Record<WorkItemStatus, { label: string; className: string }> = {
  ACTIVE: { label: 'Active', className: 'bg-[var(--implement-bg)] text-[#1d4ed8]' },
  WAITING_ON_HUMAN: { label: 'Waiting on human', className: 'bg-[var(--amber-bg)] text-[var(--amber)]' },
  BLOCKED: { label: 'Blocked', className: 'bg-[var(--danger-bg)] text-[var(--danger)]' },
  FAILED: { label: 'Failed', className: 'bg-[var(--danger-bg)] text-[var(--danger)]' },
  COMPLETE: { label: 'Complete', className: 'bg-[var(--success-bg)] text-[var(--success)]' },
  CANCELLED: { label: 'Cancelled', className: 'bg-[var(--triage-bg)] text-[var(--muted)]' },
};

export default function StatusPill({ status }: { status: WorkItemStatus }) {
  const entry = MAP[status] ?? { label: status, className: 'bg-[var(--triage-bg)] text-[var(--muted)]' };
  return (
    <span
      className={`mono inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[10px] font-medium uppercase tracking-[0.1em] ${entry.className}`}
    >
      {entry.label}
    </span>
  );
}
