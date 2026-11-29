import { Link } from 'react-router-dom';
import { formatScore, relativeTime } from '../lib/format';

export interface ScorerCardData {
  scorerUid: string;
  name: string;
  classifications: Record<string, number>;
  total: number;
  passing: number;
  medianScore: number | null;
  latestAt: string | null;
}

const COLORS = [
  'var(--accent)',
  'var(--violet)',
  'var(--success)',
  'var(--amber)',
  'var(--danger)',
] as const;

function colorAt(index: number): string {
  return COLORS[index % COLORS.length] ?? COLORS[0];
}

/** Recent classification distribution for one scorer. */
export default function ScorerCard({ card, href }: { card: ScorerCardData; href?: string }) {
  const entries = Object.entries(card.classifications).sort(
    ([aName, aCount], [bName, bCount]) => bCount - aCount || aName.localeCompare(bName),
  );

  return (
    <article
      data-testid={`scorer-card-${card.scorerUid}`}
      className="rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-5"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          {href ? (
            <Link to={href} className="text-sm font-semibold tracking-tight hover:underline">
              {card.name}
            </Link>
          ) : (
            <h3 className="text-sm font-semibold tracking-tight">{card.name}</h3>
          )}
          <p className="mono mt-1 text-[10px] uppercase tracking-[0.12em] text-[var(--muted)]">
            {card.total} results · {card.passing} passing · median {formatScore(card.medianScore)}
          </p>
        </div>
        {card.latestAt && (
          <span className="mono text-[10px] uppercase tracking-[0.12em] text-[var(--muted)]">
            {relativeTime(card.latestAt)}
          </span>
        )}
      </div>

      {entries.length === 0 ? (
        <p className="mt-3 text-xs text-[var(--muted)]">No results yet.</p>
      ) : (
        <ul className="mt-3 grid gap-1.5">
          {entries.map(([name, count], index) => (
            <li key={name} className="grid gap-1">
              <div className="flex items-baseline justify-between text-xs">
                <span>{name}</span>
                <span className="mono text-[var(--muted)]">{count}</span>
              </div>
              <svg
                viewBox="0 0 100 6"
                preserveAspectRatio="none"
                role="img"
                aria-label={`${name}: ${count} of ${card.total}`}
                className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--canvas)]"
              >
                <rect
                  x={0}
                  y={0}
                  width={card.total > 0 ? (count / card.total) * 100 : 0}
                  height={6}
                  fill={colorAt(index)}
                />
              </svg>
            </li>
          ))}
        </ul>
      )}
    </article>
  );
}
