import Badge from './ui/Badge';
import { providerLabel } from './AutomationList';
import type { AutomationScheduleSummary, AutomationSummary } from '../lib/types';

function formatDate(value: string | null): string {
  return value === null ? '—' : new Date(value).toLocaleString();
}

export default function AutomationDetail({
  automation,
  schedule,
}: {
  automation: AutomationSummary;
  schedule: AutomationScheduleSummary | null;
}) {
  const filters = Object.entries(automation.filters);

  return (
    <div className="grid gap-5">
      <section className="rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-5">
        <div className="flex flex-wrap items-center gap-2">
          <Badge>{providerLabel(automation.provider)}</Badge>
          <Badge>{automation.event}</Badge>
          <Badge>{automation.enabled ? 'Enabled' : 'Disabled'}</Badge>
          <Badge>{automation.source}</Badge>
        </div>
        <h2 className="mt-4 text-sm font-medium">Prompt</h2>
        <p className="mt-1 whitespace-pre-wrap text-sm text-[var(--muted)]">{automation.prompt}</p>
      </section>

      <section className="rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-5">
        <h2 className="text-sm font-medium">Filters</h2>
        {filters.length === 0 ? (
          <p className="mt-1 text-sm text-[var(--muted)]">
            No filters. Every event from this provider starts a work item.
          </p>
        ) : (
          <dl className="mono mt-2 grid gap-1 text-xs">
            {filters.map(([key, value]) => (
              <div key={key} className="flex flex-wrap gap-2">
                <dt className="text-[var(--muted)]">{key}</dt>
                <dd className="break-all">{JSON.stringify(value)}</dd>
              </div>
            ))}
          </dl>
        )}
      </section>

      <section className="rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-5">
        <h2 className="text-sm font-medium">Schedule</h2>
        {schedule === null ? (
          <p className="mt-1 text-sm text-[var(--muted)]">
            {automation.provider === 'schedule'
              ? 'No schedule yet. Add one to fire this automation on a timer.'
              : 'This automation is event-driven and has no schedule.'}
          </p>
        ) : (
          <dl className="mt-2 grid gap-1 text-xs">
            <div className="flex gap-2">
              <dt className="text-[var(--muted)]">Cron</dt>
              <dd className="mono">{schedule.cron}</dd>
            </div>
            <div className="flex gap-2">
              <dt className="text-[var(--muted)]">Next run</dt>
              <dd className="mono">{formatDate(schedule.nextRunAt)}</dd>
            </div>
            <div className="flex gap-2">
              <dt className="text-[var(--muted)]">Last run</dt>
              <dd className="mono">{formatDate(schedule.lastRunAt)}</dd>
            </div>
            <div className="flex gap-2">
              <dt className="text-[var(--muted)]">State</dt>
              <dd className="mono">{schedule.paused ? 'Paused' : 'Active'}</dd>
            </div>
          </dl>
        )}
      </section>
    </div>
  );
}
