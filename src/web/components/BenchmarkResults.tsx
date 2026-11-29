import type { BenchmarkResults, ConfigurationSummary } from '../lib/api';
import { configurationLabel, formatCents, formatPercent, formatScore } from '../lib/format';
import TrialRow from './TrialRow';

function SummaryCard({
  label,
  summary,
  detail,
  testId,
}: {
  label: string;
  summary: ConfigurationSummary | null;
  detail: (summary: ConfigurationSummary) => string;
  testId: string;
}) {
  return (
    <div className="rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-5">
      <p className="mono text-[10px] uppercase tracking-[0.18em] text-[var(--muted)]">{label}</p>
      <p data-testid={testId} className="mt-2 text-sm font-semibold tracking-tight">
        {summary ? configurationLabel(summary.configuration) : 'No data'}
      </p>
      <p className="mt-1 text-xs text-[var(--muted)]">
        {summary ? detail(summary) : 'No configuration qualifies.'}
      </p>
    </div>
  );
}

/**
 * §18.3 result summary: recommendation, most efficient, lowest cost, a
 * comparison chart, per-task grids, and expandable trials.
 */
export default function BenchmarkResults({ results }: { results: BenchmarkResults }) {
  const scored = results.configurations.filter((config) => config.meanScore !== null);
  const maxScore = Math.max(0.01, ...scored.map((config) => config.meanScore ?? 0));
  const firstTaskCells = results.tasks[0]?.configurations ?? [];
  const headerLabels = firstTaskCells.map((cell, index) => {
    const duplicates = firstTaskCells.filter((entry) => entry.label === cell.label).length;
    return duplicates > 1 ? `${cell.label} ${index + 1}` : cell.label;
  });

  return (
    <div className="grid gap-5">
      <section className="grid gap-3 sm:grid-cols-3">
        <SummaryCard
          label="Recommendation"
          summary={results.recommendation}
          detail={(summary) =>
            `mean ${formatScore(summary.meanScore)} · coverage ${formatPercent(summary.coverage)}`
          }
          testId="benchmark-recommendation"
        />
        <SummaryCard
          label="Most efficient"
          summary={results.mostEfficient}
          detail={(summary) => `effective score per cent ${formatScore(summary.scorePerCent)}`}
          testId="benchmark-most-efficient"
        />
        <SummaryCard
          label="Lowest cost"
          summary={results.lowestCost}
          detail={(summary) => `${formatCents(summary.totalCostCents)} across ${summary.trials} trials`}
          testId="benchmark-lowest-cost"
        />
      </section>

      <p className="text-xs text-[var(--muted)]">
        {results.totals.completed} of {results.totals.trials} trials completed ·{' '}
        {results.totals.passing} passing · {formatCents(results.totals.totalCostCents)} spent
      </p>

      <section className="rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-5">
        <h2 className="text-sm font-semibold tracking-tight">Comparison</h2>
        {results.configurations.length === 0 ? (
          <p className="mt-3 text-sm text-[var(--muted)]">No configurations recorded.</p>
        ) : (
          <div data-testid="benchmark-comparison" className="mt-3 grid gap-3">
            {results.configurations.map((config) => (
              <div
                key={`${config.label}|${config.configuration.harness}|${config.configuration.model ?? ''}|${config.configuration.runner ?? ''}`}
                className="grid gap-1"
              >
                <div className="flex items-baseline justify-between gap-3 text-xs">
                  <span>{configurationLabel(config.configuration)}</span>
                  <span className="mono text-[var(--muted)]">
                    {formatScore(config.meanScore)} · {formatCents(config.totalCostCents)}
                  </span>
                </div>
                <svg
                  viewBox="0 0 100 8"
                  preserveAspectRatio="none"
                  role="img"
                  aria-label={`${configurationLabel(config.configuration)} mean score ${formatScore(config.meanScore)}`}
                  className="h-2 w-full overflow-hidden rounded-full bg-[var(--canvas)]"
                >
                  <rect
                    x={0}
                    y={0}
                    width={((config.meanScore ?? 0) / maxScore) * 100}
                    height={8}
                    fill="var(--accent)"
                  />
                </svg>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-5">
        <h2 className="text-sm font-semibold tracking-tight">Per-task scores</h2>
        {results.tasks.length === 0 ? (
          <p className="mt-3 text-sm text-[var(--muted)]">No tasks recorded.</p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table data-testid="benchmark-task-grid" className="w-full border-collapse text-sm">
              <thead>
                <tr className="text-left text-[10px] uppercase tracking-[0.12em] text-[var(--muted)]">
                  <th className="border-b border-[var(--hairline)] py-2 pr-3 font-medium">Task</th>
                  {headerLabels.map((label, index) => (
                    <th
                      key={`${label}-${index}`}
                      className="border-b border-[var(--hairline)] py-2 pr-3 font-medium"
                    >
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {results.tasks.map((task) => (
                  <tr key={task.taskId}>
                    <td className="border-b border-[var(--hairline)] py-2 pr-3">{task.taskName}</td>
                    {task.configurations.map((config, index) => (
                      <td
                        key={`${config.label}-${index}`}
                        className="mono border-b border-[var(--hairline)] py-2 pr-3 text-xs"
                      >
                        {formatScore(config.meanScore)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="grid gap-2">
        <h2 className="text-sm font-semibold tracking-tight">Trials</h2>
        {results.trials.length === 0 ? (
          <p className="text-sm text-[var(--muted)]">No trials yet.</p>
        ) : (
          <div className="grid gap-2">
            {results.trials.map((trial) => (
              <TrialRow key={trial.id} trial={trial} />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
