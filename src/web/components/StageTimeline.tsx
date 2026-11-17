import { Check } from 'lucide-react';
import { titleCase } from '../lib/format';
import type { Checkpoint, WorkItemStage } from '../lib/types';

const STEPS: WorkItemStage[] = ['TRIAGE', 'SPEC', 'IMPLEMENT', 'REVIEW', 'COMPLETE'];

const CHECKPOINT_LABELS: Record<Checkpoint, string | null> = {
  NONE: null,
  SPEC_APPROVAL: 'Spec approval',
  QUESTION: 'Open question',
  PR_REVIEW: 'Pull request review',
  MERGE: 'Merge approval',
};

export default function StageTimeline({
  stage,
  checkpoint,
}: {
  stage: WorkItemStage;
  checkpoint: Checkpoint;
}) {
  if (stage === 'CANCELLED') {
    return (
      <div className="flex items-center gap-2 text-sm text-[var(--muted)]">
        <span className="mono rounded-full bg-[var(--triage-bg)] px-2.5 py-1 text-[10px] uppercase tracking-[0.12em]">
          Cancelled
        </span>
        <span>This work item was cancelled.</span>
      </div>
    );
  }

  const currentIndex = STEPS.indexOf(stage);
  const checkpointLabel = CHECKPOINT_LABELS[checkpoint];

  return (
    <ol aria-label="Stage timeline" className="flex flex-wrap items-center gap-x-2 gap-y-2">
      {STEPS.map((step, index) => {
        const done = index < currentIndex;
        const active = index === currentIndex;
        const stateLabel = done ? 'done' : active ? 'current' : 'pending';
        return (
          <li key={step} className="flex items-center gap-2">
            <span className="flex flex-col items-center gap-1">
              <span
                className={`mono flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[10px] uppercase tracking-[0.12em] ${
                  done
                    ? 'border-[var(--success)] bg-[var(--success-bg)] text-[var(--success)]'
                    : active
                      ? 'border-[var(--accent)] bg-[var(--violet-bg)] text-[var(--accent)]'
                      : 'border-[var(--hairline)] bg-[var(--triage-bg)] text-[var(--muted)]'
                }`}
              >
                {done && <Check size={11} aria-hidden="true" />}
                {titleCase(step)}
                <span className="sr-only"> ({stateLabel})</span>
              </span>
              {active && checkpointLabel && (
                <span className="text-xs text-[var(--muted)]">{checkpointLabel}</span>
              )}
            </span>
            {index < STEPS.length - 1 && (
              <span aria-hidden="true" className="text-[var(--muted)]">
                →
              </span>
            )}
          </li>
        );
      })}
    </ol>
  );
}
