import type { ReactNode } from 'react';

export default function Badge({ children }: { children: ReactNode }) {
  return (
    <span className="mono inline-flex items-center rounded-full border border-[var(--hairline)] bg-[var(--canvas)] px-2 py-0.5 text-[10px] uppercase tracking-[0.12em] text-[var(--muted)]">
      {children}
    </span>
  );
}
