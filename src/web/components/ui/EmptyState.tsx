import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';

export default function EmptyState({
  icon: Icon,
  title,
  description,
  action,
}: {
  icon: LucideIcon;
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="dot-grid grid place-items-center rounded-xl border border-dashed border-[var(--hairline)] bg-[var(--panel)] px-6 py-12 text-center">
      <Icon size={22} className="text-[var(--muted)]" />
      <h2 className="mt-3 text-base font-semibold tracking-tight">{title}</h2>
      {description && <p className="mt-1 max-w-sm text-sm text-[var(--muted)]">{description}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}
