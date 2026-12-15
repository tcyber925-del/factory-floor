import { useAppConfig } from '../lib/config';

export default function DemoBanner() {
  const config = useAppConfig();
  if (config.data?.demoMode !== true) return null;
  return (
    <div className="flex items-center gap-2 border-b border-[var(--hairline)] bg-[#f0eeff] px-4 py-2 text-xs text-[var(--muted)]">
      <span className="mono rounded-full bg-[var(--accent)] px-2 py-0.5 text-[10px] uppercase tracking-[0.15em] text-white">
        Demo
      </span>
      <span>Local demo — data stays on this machine.</span>
    </div>
  );
}
