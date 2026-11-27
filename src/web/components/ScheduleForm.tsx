import { CronExpressionParser } from 'cron-parser';
import { useMemo, useState } from 'react';
import { FormField, inputClass } from './ui/Field';
import type { AutomationScheduleSummary } from '../lib/types';

const DESCRIPTORS = new Set([
  '@annually', '@yearly', '@monthly', '@weekly', '@daily', '@midnight', '@hourly',
]);

function parseEvery(expression: string, from: Date): Date | null {
  const match = /^@every\s+(\d+)([smhd])$/i.exec(expression.trim());
  if (match === null) return null;
  const amount = Number(match[1]);
  const units = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 } as const;
  const unit = units[match[2]?.toLowerCase() as keyof typeof units];
  if (!Number.isFinite(amount) || amount <= 0 || unit === undefined) return null;
  return new Date(from.getTime() + amount * unit);
}

/**
 * Preview only. The server remains the authority: this mirrors §11.4's rules so
 * an obviously wrong expression is caught before the request, not after it.
 */
function previewNext(cron: string): { value: string | null; error: string | null } {
  const trimmed = cron.trim();
  if (trimmed === '') return { value: null, error: null };
  if (/CRON_TZ=|(^|\s)TZ=/i.test(trimmed)) {
    return { value: null, error: 'Cron expressions are always UTC; drop the timezone prefix.' };
  }
  if (trimmed.startsWith('@every')) {
    const next = parseEvery(trimmed, new Date());
    return next === null
      ? { value: null, error: 'Expected e.g. "@every 1h".' }
      : { value: next.toISOString(), error: null };
  }
  try {
    const expression = trimmed.startsWith('@') ? trimmed.toLowerCase() : trimmed;
    if (expression.startsWith('@') && !DESCRIPTORS.has(expression)) {
      return { value: null, error: `Unknown descriptor: ${trimmed}` };
    }
    if (!expression.startsWith('@') && expression.split(/\s+/).length !== 5) {
      return { value: null, error: 'Expected five fields: minute hour day month weekday.' };
    }
    const next = CronExpressionParser.parse(expression, { currentDate: new Date() });
    return { value: next.next().toDate().toISOString(), error: null };
  } catch (error) {
    return { value: null, error: error instanceof Error ? error.message : 'Invalid cron' };
  }
}

const PRESETS = [
  ['Every 15 minutes', '*/15 * * * *'],
  ['Hourly', '0 * * * *'],
  ['Daily at 09:00', '0 9 * * *'],
  ['Weekdays at 09:00', '0 9 * * 1-5'],
  ['Weekly on Monday', '0 9 * * 1'],
] as const;

export default function ScheduleForm({
  schedule,
  cron,
  onCronChange,
  disabled = false,
}: {
  schedule?: AutomationScheduleSummary | null;
  cron: string;
  onCronChange: (value: string) => void;
  disabled?: boolean;
}) {
  const [touched, setTouched] = useState(false);
  const preview = useMemo(() => previewNext(cron), [cron]);

  return (
    <div className="grid gap-3">
      <FormField
        label="Cron expression (UTC)"
        htmlFor="schedule-cron"
        hint="Five fields: minute hour day-of-month month day-of-week. A six-field or TZ-prefixed form is rejected."
      >
        <input
          id="schedule-cron"
          className={inputClass}
          value={cron}
          disabled={disabled}
          placeholder="0 9 * * *"
          onChange={(event) => {
            setTouched(true);
            onCronChange(event.target.value);
          }}
        />
      </FormField>

      <div className="flex flex-wrap gap-2">
        {PRESETS.map(([label, expression]) => (
          <button
            key={expression}
            type="button"
            disabled={disabled}
            onClick={() => {
              setTouched(true);
              onCronChange(expression);
            }}
            className="mono rounded-full border border-[var(--hairline)] bg-[var(--canvas)] px-2.5 py-1 text-[11px] text-[var(--muted)] transition hover:border-[var(--accent)] disabled:opacity-50"
          >
            {label}
          </button>
        ))}
      </div>

      {touched && preview.error && (
        <p role="alert" className="text-sm text-[var(--danger)]">
          {preview.error}
        </p>
      )}
      {preview.value && schedule?.paused !== true && (
        <p className="text-xs text-[var(--muted)]">
          Next run: <span className="mono">{new Date(preview.value).toLocaleString()}</span>
        </p>
      )}
      {schedule?.paused === true && (
        <p className="text-xs text-[var(--muted)]">This schedule is paused and will not fire.</p>
      )}
    </div>
  );
}
