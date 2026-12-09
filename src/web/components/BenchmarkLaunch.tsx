import { Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import type { LaunchBenchmarkInput, Scorer } from '../lib/api';
import Button from './ui/Button';
import { FormField, inputClass } from './ui/Field';

const HARNESSES = ['demo', 'openai', 'anthropic', 'openhands', 'claude-code', 'codex'] as const;

interface ConfigurationDraft {
  harness: string;
  model: string;
  runner: string;
  label: string;
}

const DEFAULT_CONFIGURATIONS: ConfigurationDraft[] = [
  { harness: 'demo', model: 'gpt-5', runner: 'linux-standard', label: 'demo-gpt-5' },
  { harness: 'openai', model: 'gpt-5', runner: 'linux-standard', label: 'openai-gpt-5' },
];

/** §18.3 launch: 2+ configurations, selected scorers, repetitions. */
export default function BenchmarkLaunch({
  scorers,
  pending = false,
  error,
  onLaunch,
}: {
  scorers: Scorer[];
  pending?: boolean;
  error?: string | null;
  onLaunch: (input: LaunchBenchmarkInput) => void;
}) {
  const [configurations, setConfigurations] = useState<ConfigurationDraft[]>(DEFAULT_CONFIGURATIONS);
  const [scorerIds, setScorerIds] = useState<string[]>([]);
  const [repetitions, setRepetitions] = useState('1');

  function update(index: number, patch: Partial<ConfigurationDraft>) {
    setConfigurations((current) =>
      current.map((config, position) => (position === index ? { ...config, ...patch } : config)),
    );
  }

  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        const count = Number(repetitions);
        onLaunch({
          configurations: configurations.map((config) => ({
            harness: config.harness,
            model: config.model.trim() || null,
            runner: config.runner.trim() || null,
            label: config.label.trim() || config.harness,
          })),
          scorerIds,
          repetitions: Number.isInteger(count) && count >= 1 ? count : 1,
        });
      }}
    >
      <fieldset className="grid gap-2">
        <legend className="text-sm font-medium">Configurations</legend>
        <p className="text-xs text-[var(--muted)]">
          Only the harness changes execution, so configurations must differ by harness.
        </p>
        {configurations.map((config, index) => (
          <div
            key={index}
            className="grid gap-2 rounded-lg border border-[var(--hairline)] p-2 sm:grid-cols-2"
          >
            <label className="grid gap-1 text-xs">
              Harness
              <select
                aria-label={`Configuration ${index + 1} harness`}
                className={inputClass}
                value={config.harness}
                onChange={(event) => update(index, { harness: event.target.value })}
              >
                {HARNESSES.map((harness) => (
                  <option key={harness} value={harness}>
                    {harness}
                  </option>
                ))}
              </select>
            </label>
            <label className="grid gap-1 text-xs">
              Label
              <input
                aria-label={`Configuration ${index + 1} label`}
                className={inputClass}
                value={config.label}
                onChange={(event) => update(index, { label: event.target.value })}
              />
            </label>
            <label className="grid gap-1 text-xs">
              Model
              <input
                aria-label={`Configuration ${index + 1} model`}
                className={inputClass}
                value={config.model}
                onChange={(event) => update(index, { model: event.target.value })}
              />
            </label>
            <label className="grid gap-1 text-xs">
              Runner
              <input
                aria-label={`Configuration ${index + 1} runner`}
                className={inputClass}
                value={config.runner}
                onChange={(event) => update(index, { runner: event.target.value })}
              />
            </label>
            <div className="sm:col-span-2">
              <Button
                size="sm"
                variant="ghost"
                aria-label={`Remove configuration ${index + 1}`}
                disabled={configurations.length <= 2}
                onClick={() =>
                  setConfigurations((current) =>
                    current.filter((_, position) => position !== index),
                  )
                }
              >
                <Trash2 size={14} aria-hidden="true" /> Remove
              </Button>
            </div>
          </div>
        ))}
        <Button
          size="sm"
          disabled={configurations.length >= 8}
          onClick={() =>
            setConfigurations((current) => [
              ...current,
              { harness: 'anthropic', model: 'claude-4.5-sonnet', runner: '', label: 'anthropic' },
            ])
          }
        >
          <Plus size={14} aria-hidden="true" /> Add configuration
        </Button>
      </fieldset>

      <fieldset className="grid gap-2">
        <legend className="text-sm font-medium">Scorers</legend>
        {scorers.length === 0 ? (
          <p className="text-xs text-[var(--muted)]">No scorers yet. Results will be unscored.</p>
        ) : (
          <div className="flex flex-wrap gap-3">
            {scorers.map((scorer) => (
              <label key={scorer.uid} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={scorerIds.includes(scorer.id)}
                  onChange={(event) =>
                    setScorerIds((current) =>
                      event.target.checked
                        ? [...current, scorer.id]
                        : current.filter((id) => id !== scorer.id),
                    )
                  }
                />
                {scorer.name}
              </label>
            ))}
          </div>
        )}
      </fieldset>

      <FormField label="Repetitions" htmlFor="benchmark-repetitions">
        <input
          id="benchmark-repetitions"
          className={inputClass}
          type="number"
          min={1}
          max={20}
          step={1}
          value={repetitions}
          onChange={(event) => setRepetitions(event.target.value)}
        />
      </FormField>

      {error && (
        <p role="alert" className="text-sm text-[var(--danger)]">
          {error}
        </p>
      )}
      <Button type="submit" variant="primary" disabled={pending}>
        {pending ? 'Launching…' : 'Launch benchmark'}
      </Button>
    </form>
  );
}
