import type { FactoryMetrics } from '../lib/api';
import { formatCents, formatMinutes, formatPercent } from '../lib/format';

function Tile({
  label,
  value,
  hint,
  testId,
}: {
  label: string;
  value: string;
  hint?: string;
  testId: string;
}) {
  return (
    <div className="rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-5">
      <p className="mono text-[10px] uppercase tracking-[0.18em] text-[var(--muted)]">{label}</p>
      <p data-testid={testId} className="mt-2 text-2xl font-semibold tracking-tight">
        {value}
      </p>
      {hint && <p className="mt-1 text-xs text-[var(--muted)]">{hint}</p>}
    </div>
  );
}

/**
 * §18.1 headline tiles. Every value is the endpoint's number; a `null` metric
 * renders "No data" rather than a zero that would claim measured absence.
 */
export default function MetricCards({ metrics }: { metrics: FactoryMetrics }) {
  const autonomy = metrics.autonomy;
  return (
    <section aria-label="Headline metrics" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      <Tile label="Total runs" value={String(metrics.totalRuns)} testId="metric-total-runs" />
      <Tile
        label="PRs opened"
        value={String(metrics.prsOpened)}
        hint="First observed in the range"
        testId="metric-prs-opened"
      />
      <Tile
        label="PRs merged"
        value={String(metrics.prsMerged)}
        hint="Merged in the range"
        testId="metric-prs-merged"
      />
      <Tile
        label="Autonomy"
        value={formatPercent(autonomy.ratio)}
        hint={
          autonomy.merged > 0
            ? `${autonomy.autonomous} of ${autonomy.merged} merged PRs without a human push`
            : 'No merged PRs in range'
        }
        testId="metric-autonomy"
      />
      <Tile
        label="Cost per PR"
        value={formatCents(metrics.costPerPr)}
        hint="Median across PRs opened in range"
        testId="metric-cost-per-pr"
      />
      <Tile
        label="Cycle time"
        value={formatMinutes(metrics.cycleTime.kickoffToMerge)}
        hint="Median kickoff → merge"
        testId="metric-cycle-time"
      />
    </section>
  );
}
