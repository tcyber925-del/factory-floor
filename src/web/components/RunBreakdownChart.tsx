import type { MetricsRunBreakdown } from '../lib/api';

const DIMENSIONS = [
  { key: 'byStatus', label: 'Status' },
  { key: 'byAgentType', label: 'Agent type' },
  { key: 'bySource', label: 'Source' },
  { key: 'byModel', label: 'Model' },
  { key: 'byHarness', label: 'Harness' },
] as const;

const COLORS = [
  'var(--accent)',
  'var(--violet)',
  'var(--success)',
  'var(--amber)',
  'var(--danger)',
  'var(--muted)',
];

function entriesOf(buckets: Record<string, number>): [string, number][] {
  return Object.entries(buckets).sort(
    ([aName, aCount], [bName, bCount]) => bCount - aCount || aName.localeCompare(bName),
  );
}

/** One stacked bar per §18.1 breakdown dimension, with a text legend beside it. */
export default function RunBreakdownChart({ breakdown }: { breakdown: MetricsRunBreakdown }) {
  return (
    <div className="grid gap-4">
      {DIMENSIONS.map(({ key, label }) => {
        const entries = entriesOf(breakdown[key]);
        const total = entries.reduce((sum, [, count]) => sum + count, 0);
        let offset = 0;
        return (
          <div key={key} data-testid={`run-breakdown-${key}`} className="grid gap-2">
            <div className="flex items-baseline justify-between gap-3">
              <h3 className="text-sm font-medium">{label}</h3>
              <span className="mono text-xs text-[var(--muted)]">{total} runs</span>
            </div>
            {total === 0 ? (
              <p className="text-xs text-[var(--muted)]">No runs in range.</p>
            ) : (
              <>
                <svg
                  viewBox="0 0 100 8"
                  preserveAspectRatio="none"
                  role="img"
                  aria-label={`Runs by ${label.toLowerCase()}`}
                  className="h-2.5 w-full overflow-hidden rounded-full"
                >
                  {entries.map(([name, count], index) => {
                    const width = (count / total) * 100;
                    const x = offset;
                    offset += width;
                    return (
                      <rect
                        key={name}
                        x={x}
                        y={0}
                        width={width}
                        height={8}
                        fill={COLORS[index % COLORS.length]}
                      />
                    );
                  })}
                </svg>
                <ul
                  data-testid={`run-breakdown-legend-${key}`}
                  className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-[var(--muted)]"
                >
                  {entries.map(([name, count], index) => (
                    <li key={name} className="inline-flex items-center gap-1.5">
                      <span
                        aria-hidden="true"
                        className="h-2 w-2 rounded-full"
                        style={{ background: COLORS[index % COLORS.length] }}
                      />
                      <span>
                        {name} · {count}
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}
