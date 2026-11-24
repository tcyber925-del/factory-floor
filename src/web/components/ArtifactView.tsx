import { useState } from 'react';
import type { Artifact } from '../lib/types';
import { titleCase } from '../lib/format';

const TAB_ORDER: Artifact['kind'][] = [
  'FINDINGS',
  'SPEC',
  'DIFF',
  'TEST_OUTPUT',
  'REVIEW',
  'SCREENSHOT',
  'PR',
  'LOG',
];

const TAB_LABELS: Record<string, string> = {
  FINDINGS: 'Findings',
  SPEC: 'Spec',
  DIFF: 'Diff',
  TEST_OUTPUT: 'Tests',
  REVIEW: 'Review',
  SCREENSHOT: 'Screenshots',
  PR: 'Pull request',
  LOG: 'Log',
};

/** Groups artifacts by kind and shows one tab per kind that has content. */
export default function ArtifactView({ artifacts }: { artifacts: Artifact[] }) {
  const groups = new Map<Artifact['kind'], Artifact[]>();
  for (const artifact of artifacts) {
    const list = groups.get(artifact.kind) ?? [];
    list.push(artifact);
    groups.set(artifact.kind, list);
  }
  const kinds = TAB_ORDER.filter((kind) => groups.has(kind));
  const [active, setActive] = useState<Artifact['kind'] | undefined>(kinds[0]);
  const current = active && groups.has(active) ? active : kinds[0];

  if (kinds.length === 0) {
    return <p className="text-sm text-[var(--muted)]">This run has no artifacts yet.</p>;
  }

  const shown = current ? (groups.get(current) ?? []) : [];

  return (
    <div>
      <div role="tablist" aria-label="Artifacts" className="flex flex-wrap gap-1.5">
        {kinds.map((kind) => {
          const selected = kind === current;
          return (
            <button
              key={kind}
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => setActive(kind)}
              className={`mono rounded-full border px-2.5 py-1 text-[10px] uppercase tracking-[0.12em] ${
                selected
                  ? 'border-[var(--accent)] bg-[var(--canvas)] text-[var(--ink)]'
                  : 'border-[var(--hairline)] text-[var(--muted)] hover:text-[var(--ink)]'
              }`}
            >
              {TAB_LABELS[kind] ?? titleCase(kind)}
            </button>
          );
        })}
      </div>
      <div className="mt-3 grid gap-3">
        {shown.map((artifact) => (
          <div key={artifact.id}>
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-sm font-medium">{artifact.name}</span>
              <span className="mono text-[10px] uppercase tracking-[0.12em] text-[var(--muted)]">
                {artifact.mime}
              </span>
            </div>
            <pre
              data-testid="artifact-content"
              className="mono mt-1 max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-[var(--hairline)] bg-[var(--canvas)] p-3 text-[11px]"
            >
              {artifact.content ?? '(binary or empty)'}
            </pre>
          </div>
        ))}
      </div>
    </div>
  );
}
