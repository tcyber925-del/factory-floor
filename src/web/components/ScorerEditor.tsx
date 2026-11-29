import { Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import type { Scorer, ScorerInput } from '../lib/api';
import Button from './ui/Button';
import { FormField, inputClass } from './ui/Field';

interface LabelDraft {
  value: string;
  description: string;
  score: string;
}

const DEFAULT_LABELS: LabelDraft[] = [
  { value: 'poor', description: 'The evidence is missing or failing.', score: '0' },
  { value: 'good', description: 'The evidence is complete.', score: '1' },
];

function toDraft(scorer: Scorer | undefined): LabelDraft[] {
  if (!scorer) return DEFAULT_LABELS;
  return scorer.labels.map((label) => ({
    value: label.value,
    description: label.description,
    score: String(label.score),
  }));
}

/**
 * Create or edit form for a scorer. The caller owns the mutation; this only
 * shapes the payload, so the same form serves the list and detail pages.
 */
export default function ScorerEditor({
  initial,
  submitLabel,
  pending = false,
  error,
  onSubmit,
}: {
  initial?: Scorer;
  submitLabel: string;
  pending?: boolean;
  error?: string | null;
  onSubmit: (input: ScorerInput) => void;
}) {
  const [name, setName] = useState(initial?.name ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [agentNames, setAgentNames] = useState((initial?.agentNames ?? []).join(', '));
  const [labels, setLabels] = useState<LabelDraft[]>(toDraft(initial));
  const [passingScore, setPassingScore] = useState(String(initial?.passingScore ?? 0.6));
  const [samplingRate, setSamplingRate] = useState(String(initial?.samplingRate ?? 0));
  const [model, setModel] = useState(initial?.model ?? '');
  const [selfImprovement, setSelfImprovement] = useState(initial?.selfImprovement ?? false);
  const [instructions, setInstructions] = useState(initial?.instructions ?? '');
  const [enabled, setEnabled] = useState(initial?.enabled ?? true);
  const [localError, setLocalError] = useState<string | null>(null);

  function updateLabel(index: number, patch: Partial<LabelDraft>) {
    setLabels((current) =>
      current.map((label, position) => (position === index ? { ...label, ...patch } : label)),
    );
  }

  function submit() {
    const cleaned = labels
      .map((label) => ({
        value: label.value.trim(),
        description: label.description.trim(),
        score: Number(label.score),
      }))
      .filter((label) => label.value.length > 0);
    if (!name.trim()) {
      setLocalError('A scorer needs a name.');
      return;
    }
    if (cleaned.length === 0) {
      setLocalError('A scorer needs at least one label.');
      return;
    }
    if (cleaned.some((label) => !Number.isFinite(label.score) || label.score < 0 || label.score > 1)) {
      setLocalError('Every label score must be between 0 and 1.');
      return;
    }
    const passing = Number(passingScore);
    if (!Number.isFinite(passing) || passing < 0 || passing > 1) {
      setLocalError('The passing score must be between 0 and 1.');
      return;
    }
    const sampling = Number(samplingRate);
    if (!Number.isInteger(sampling) || sampling < 0 || sampling > 100) {
      setLocalError('The sampling rate must be a whole number from 0 to 100.');
      return;
    }
    setLocalError(null);
    onSubmit({
      name: name.trim(),
      description: description.trim(),
      agentNames: agentNames
        .split(',')
        .map((entry) => entry.trim())
        .filter(Boolean),
      labels: cleaned,
      passingScore: passing,
      samplingRate: sampling,
      model: model.trim() ? model.trim() : null,
      selfImprovement,
      instructions: instructions.trim(),
      enabled,
    });
  }

  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <FormField label="Name" htmlFor="scorer-name">
        <input
          id="scorer-name"
          className={inputClass}
          value={name}
          onChange={(event) => setName(event.target.value)}
          required
        />
      </FormField>
      <FormField label="Description" htmlFor="scorer-description">
        <input
          id="scorer-description"
          className={inputClass}
          value={description}
          onChange={(event) => setDescription(event.target.value)}
        />
      </FormField>
      <FormField
        label="Agents"
        htmlFor="scorer-agents"
        hint="Comma-separated agent names. Leave blank to score every agent."
      >
        <input
          id="scorer-agents"
          className={inputClass}
          value={agentNames}
          onChange={(event) => setAgentNames(event.target.value)}
        />
      </FormField>

      <fieldset className="grid gap-2">
        <legend className="text-sm font-medium">Labels</legend>
        {labels.map((label, index) => (
          <div key={index} className="grid gap-2 rounded-lg border border-[var(--hairline)] p-2 sm:grid-cols-[1fr_1.4fr_5rem_auto]">
            <input
              aria-label={`Label ${index + 1} value`}
              className={inputClass}
              placeholder="value"
              value={label.value}
              onChange={(event) => updateLabel(index, { value: event.target.value })}
            />
            <input
              aria-label={`Label ${index + 1} description`}
              className={inputClass}
              placeholder="description"
              value={label.description}
              onChange={(event) => updateLabel(index, { description: event.target.value })}
            />
            <input
              aria-label={`Label ${index + 1} score`}
              className={inputClass}
              type="number"
              min={0}
              max={1}
              step={0.05}
              value={label.score}
              onChange={(event) => updateLabel(index, { score: event.target.value })}
            />
            <Button
              variant="ghost"
              size="sm"
              aria-label={`Remove label ${index + 1}`}
              onClick={() => setLabels((current) => current.filter((_, position) => position !== index))}
              disabled={labels.length === 1}
            >
              <Trash2 size={14} aria-hidden="true" />
            </Button>
          </div>
        ))}
        <Button
          size="sm"
          onClick={() =>
            setLabels((current) => [...current, { value: '', description: '', score: '0.5' }])
          }
        >
          <Plus size={14} aria-hidden="true" /> Add label
        </Button>
      </fieldset>

      <div className="grid gap-4 sm:grid-cols-2">
        <FormField label="Passing score" htmlFor="scorer-passing">
          <input
            id="scorer-passing"
            className={inputClass}
            type="number"
            min={0}
            max={1}
            step={0.05}
            value={passingScore}
            onChange={(event) => setPassingScore(event.target.value)}
          />
        </FormField>
        <FormField
          label="Sampling rate (%)"
          htmlFor="scorer-sampling"
          hint="Automatic scoring after terminal runs."
        >
          <input
            id="scorer-sampling"
            className={inputClass}
            type="number"
            min={0}
            max={100}
            step={1}
            value={samplingRate}
            onChange={(event) => setSamplingRate(event.target.value)}
          />
        </FormField>
      </div>

      <FormField
        label="Judge model"
        htmlFor="scorer-model"
        hint="Recorded and displayed. The demo judge is deterministic."
      >
        <input
          id="scorer-model"
          className={inputClass}
          value={model}
          onChange={(event) => setModel(event.target.value)}
        />
      </FormField>
      <FormField label="Instructions" htmlFor="scorer-instructions">
        <textarea
          id="scorer-instructions"
          className={`${inputClass} min-h-24`}
          value={instructions}
          onChange={(event) => setInstructions(event.target.value)}
        />
      </FormField>

      <div className="flex flex-wrap gap-4">
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={selfImprovement}
            onChange={(event) => setSelfImprovement(event.target.checked)}
          />
          Self-improvement
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(event) => setEnabled(event.target.checked)}
          />
          Enabled
        </label>
      </div>

      {(localError ?? error) && (
        <p role="alert" className="text-sm text-[var(--danger)]">
          {localError ?? error}
        </p>
      )}
      <Button type="submit" variant="primary" disabled={pending}>
        {pending ? 'Saving…' : submitLabel}
      </Button>
    </form>
  );
}
