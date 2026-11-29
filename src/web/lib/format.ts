export function relativeTime(iso: string, now = Date.now()): string {
  const diff = new Date(iso).getTime() - now;
  const abs = Math.abs(diff);
  const units: Array<[Intl.RelativeTimeFormatUnit, number]> = [
    ['year', 31_536_000_000],
    ['month', 2_592_000_000],
    ['week', 604_800_000],
    ['day', 86_400_000],
    ['hour', 3_600_000],
    ['minute', 60_000],
  ];
  const formatter = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
  for (const [unit, ms] of units) {
    if (abs >= ms) return formatter.format(Math.round(diff / ms), unit);
  }
  return 'just now';
}

export function formatDateTime(iso: string): string {
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(
    new Date(iso),
  );
}

export function titleCase(value: string): string {
  return value
    .toLowerCase()
    .replace(/(^|[-_ ])\w/g, (character) => character.toUpperCase())
    .replace(/[-_]/g, ' ');
}

/** Integer cents in, a fixed two-decimal dollar string out. `null` is "No data". */
export function formatCents(cents: number | null): string {
  if (cents === null) return 'No data';
  return `$${(cents / 100).toFixed(2)}`;
}

/** Minutes as a compact duration. `null` is "No data", never "0 min". */
export function formatMinutes(minutes: number | null): string {
  if (minutes === null) return 'No data';
  if (minutes < 60) return `${Math.round(minutes)} min`;
  if (minutes < 1440) return `${(minutes / 60).toFixed(1)} h`;
  return `${(minutes / 1440).toFixed(1)} d`;
}

/** A 0..1 ratio as a whole percentage. `null` is "No data", never "0%". */
export function formatPercent(value: number | null): string {
  if (value === null) return 'No data';
  return `${Math.round(value * 100)}%`;
}

export function formatScore(value: number | null): string {
  if (value === null) return 'No data';
  return value.toFixed(2);
}

/**
 * A benchmark configuration's display name. Seeded rows carry the harness as
 * their label, so the composed harness/model/runner string is the only way to
 * tell three `demo` configurations apart.
 */
export function configurationLabel(config: {
  harness: string;
  model: string | null;
  runner: string | null;
  label?: string;
}): string {
  const detail = [
    config.harness,
    config.model ?? 'default model',
    config.runner ?? 'default runner',
  ].join(' · ');
  return config.label && config.label !== config.harness ? `${config.label} (${detail})` : detail;
}
