import type { RunStatus } from '../lib/types';

const MAP: Record<RunStatus, { label: string; className: string }> = {
  QUEUED: { label: 'Queued', className: 'bg-[var(--triage-bg)] text-[var(--muted)]' },
  INPROGRESS: { label: 'Running', className: 'bg-[var(--implement-bg)] text-[#1d4ed8]' },
  SUCCEEDED: { label: 'Succeeded', className: 'bg-[var(--success-bg)] text-[var(--success)]' },
  BLOCKED: { label: 'Blocked', className: 'bg-[var(--amber-bg)] text-[var(--amber)]' },
  FAILED: { label: 'Failed', className: 'bg-[var(--danger-bg)] text-[var(--danger)]' },
  CANCELLED: { label: 'Cancelled', className: 'bg-[var(--triage-bg)] text-[var(--muted)]' },
  INTERRUPTED: { label: 'Interrupted', className: 'bg-[var(--amber-bg)] text-[var(--amber)]' },
};

export default function RunStatusPill({ status }: { status: RunStatus }) {
  const entry = MAP[status] ?? {
    label: status,
    className: 'bg-[var(--triage-bg)] text-[var(--muted)]',
  };
  return (
    <span
      className={`mono inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-medium uppercase tracking-[0.1em] ${entry.className}`}
    >
      {entry.label}
    </span>
  );
}
