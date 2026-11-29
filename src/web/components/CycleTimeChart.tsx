import type { MetricsCycleTime } from '../lib/api';
import { formatMinutes } from '../lib/format';

const STAGES = [
  { key: 'kickoffToPr', label: 'Kickoff → PR' },
  { key: 'prToFirstReview', label: 'PR → first review' },
  { key: 'firstReviewToMerge', label: 'First review → merge' },
  { key: 'kickoffToMerge', label: 'Kickoff → merge (headline)' },
] as const;

/**
 * Median stage durations. They are deliberately not stacked: §18.1 says the
 * stage medians do not sum to the headline median, so a bar per stage is the
 * only honest rendering.
 */
export default function CycleTimeChart({ cycleTime }: { cycleTime: MetricsCycleTime }) {
  const values = STAGES.map((stage) => cycleTime[stage.key]).filter(
    (value): value is number => value !== null,
  );
  const max = Math.max(1, ...values);

  return (
    <div className="grid gap-3">
      {STAGES.map((stage) => {
        const value = cycleTime[stage.key];
        return (
          <div key={stage.key} data-testid={`cycle-${stage.key}`} className="grid gap-1">
            <div className="flex items-baseline justify-between gap-3 text-xs">
              <span>{stage.label}</span>
              <span className="mono text-[var(--muted)]">{formatMinutes(value)}</span>
            </div>
            <svg
              viewBox="0 0 100 8"
              preserveAspectRatio="none"
              role="img"
              aria-label={`${stage.label}: ${formatMinutes(value)}`}
              className="h-2 w-full overflow-hidden rounded-full bg-[var(--canvas)]"
            >
              {value !== null && (
                <rect
                  x={0}
                  y={0}
                  width={(value / max) * 100}
                  height={8}
                  fill={stage.key === 'kickoffToMerge' ? 'var(--accent)' : 'var(--violet)'}
                />
              )}
            </svg>
          </div>
        );
      })}
      <p data-testid="cycle-time-note" className="text-xs text-[var(--muted)]">
        Stage medians are computed independently and do not sum to the headline.
      </p>
    </div>
  );
}
