import type { MetricsPrCost } from '../lib/api';
import { formatCents } from '../lib/format';

/** §18.1: the ten most expensive PRs opened in the range. */
export default function TopPrsTable({ prs }: { prs: MetricsPrCost[] }) {
  if (prs.length === 0) {
    return <p className="text-sm text-[var(--muted)]">No PRs opened in this range.</p>;
  }
  return (
    <table data-testid="top-prs" className="w-full border-collapse text-sm">
      <thead>
        <tr className="text-left text-[10px] uppercase tracking-[0.12em] text-[var(--muted)]">
          <th className="border-b border-[var(--hairline)] py-2 pr-3 font-medium">PR</th>
          <th className="border-b border-[var(--hairline)] py-2 pr-3 font-medium">Title</th>
          <th className="border-b border-[var(--hairline)] py-2 text-right font-medium">Cost</th>
        </tr>
      </thead>
      <tbody>
        {prs.map((pr) => (
          <tr key={pr.uid}>
            <td className="mono border-b border-[var(--hairline)] py-2 pr-3 text-xs text-[var(--muted)]">
              {`#${pr.number}`}
            </td>
            <td className="border-b border-[var(--hairline)] py-2 pr-3">{pr.title}</td>
            <td className="mono border-b border-[var(--hairline)] py-2 text-right text-xs">
              {formatCents(pr.costCents)}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
