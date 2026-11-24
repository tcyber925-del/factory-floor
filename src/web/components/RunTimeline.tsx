import { CheckCircle2, CircleDot, Circle, XCircle } from 'lucide-react';
import type { RunEvent } from '../lib/types';
import { formatDateTime } from '../lib/format';

const TONE: Record<string, string> = {
  'run.finished': 'text-[var(--success)]',
  artifact: 'text-[var(--accent)]',
  step: 'text-[var(--muted)]',
};

function iconFor(event: RunEvent) {
  if (event.type === 'run.finished' && /fail/i.test(event.title)) return XCircle;
  if (event.type === 'run.finished') return CheckCircle2;
  if (event.type === 'artifact') return CircleDot;
  return Circle;
}

/** The ordered run timeline. `aria-live` keeps a running run readable. */
export default function RunTimeline({ events }: { events: RunEvent[] }) {
  return (
    <ol aria-label="Run timeline" aria-live="polite" className="grid gap-0">
      {events.map((event, index) => {
        const Icon = iconFor(event);
        const tone = TONE[event.type] ?? 'text-[var(--muted)]';
        const last = index === events.length - 1;
        return (
          <li key={event.id} className="flex gap-3">
            <div className="flex flex-col items-center">
              <Icon size={14} aria-hidden="true" className={`mt-1 shrink-0 ${tone}`} />
              {!last && <span aria-hidden="true" className="w-px flex-1 bg-[var(--hairline)]" />}
            </div>
            <div className={`min-w-0 ${last ? 'pb-0' : 'pb-4'}`}>
              <div className="flex flex-wrap items-baseline gap-2">
                <span className="text-sm font-medium">{event.title}</span>
                <span className="mono text-[10px] uppercase tracking-[0.12em] text-[var(--muted)]">
                  {event.type}
                </span>
                <span className="mono ml-auto text-[11px] text-[var(--muted)]">
                  {formatDateTime(event.createdAt)}
                </span>
              </div>
              {event.detail && (
                <pre className="mono mt-1 max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-[var(--hairline)] bg-[var(--canvas)] p-2 text-[11px] text-[var(--muted)]">
                  {event.detail}
                </pre>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
