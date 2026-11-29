import { Link } from 'react-router-dom';
import type { BenchmarkTrial } from '../lib/api';
import { configurationLabel, formatCents, formatScore } from '../lib/format';
import Badge from './ui/Badge';

/** One trial, collapsed to its verdict and expandable to its error and run. */
export default function TrialRow({ trial }: { trial: BenchmarkTrial }) {
  return (
    <details className="rounded-lg border border-[var(--hairline)] bg-[var(--panel)] px-3 py-2">
      <summary className="flex cursor-pointer flex-wrap items-center gap-2 text-sm">
        <Badge>{trial.status}</Badge>
        <span className="font-medium">{trial.taskName ?? trial.taskId}</span>
        <span className="text-[var(--muted)]">
          {configurationLabel(trial.configuration)}
        </span>
        <span className="mono ml-auto text-xs text-[var(--muted)]">
          score {formatScore(trial.score)} · {formatCents(trial.costCents)}
        </span>
      </summary>
      <div className="mt-2 grid gap-1 text-xs text-[var(--muted)]">
        {trial.error && <p className="text-[var(--danger)]">{trial.error}</p>}
        {trial.runUid ? (
          <Link to={`/runs/${trial.runUid}`} className="text-[var(--accent)] hover:underline">
            Open trial run
          </Link>
        ) : (
          <p>No run was created for this trial.</p>
        )}
      </div>
    </details>
  );
}
