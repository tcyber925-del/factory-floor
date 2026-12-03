import { Link } from 'react-router-dom';
import { relativeTime, titleCase } from '../lib/format';
import type { WorkItem } from '../lib/types';
import Badge from './ui/Badge';
import StatusPill from './ui/StatusPill';

export default function WorkItemRow({ item }: { item: WorkItem }) {
  return (
    <Link
      to={`/work-items/${item.uid}`}
      className="flex min-w-0 items-start justify-between gap-4 rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-4 hover:border-[var(--accent)]"
    >
      <div className="min-w-0">
        <p className="truncate font-medium">{item.title}</p>
        <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-[var(--muted)]">
          <span>{item.factoryName}</span>
          <span aria-hidden="true">·</span>
          <span>{relativeTime(item.updatedAt)}</span>
          <Badge>{titleCase(item.stage)}</Badge>
          <Badge>{titleCase(item.priority)}</Badge>
        </div>
      </div>
      <StatusPill status={item.status} />
    </Link>
  );
}
