import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import Button from './ui/Button';
import QuestionForm from './QuestionForm';
import { useToast } from './ui/Toast';
import { ApiError, api, type GateCapabilities } from '../lib/api';
import { qk } from '../lib/queries';
import type { PullRequest, WorkItem } from '../lib/types';

interface Props {
  workItem: WorkItem;
  pullRequests: PullRequest[];
  question: string | null;
  capabilities?: GateCapabilities;
}

const NO_GATE_CAPABILITIES: GateCapabilities = {
  approveSpec: false,
  merge: false,
  answer: false,
  cancel: false,
};

/**
 * The human gates for one work item. Every control is shown only when the
 * checkpoint calls for it and the server-computed capability permits it. The
 * server re-checks the same decision, so hiding a button is a courtesy, not
 * the enforcement; keeping the computation server-side means demo mode and
 * live mode cannot disagree with the UI.
 */
export default function WorkItemActions({
  workItem,
  pullRequests,
  question,
  capabilities,
}: Props) {
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: qk.workItem(workItem.uid) });
    void queryClient.invalidateQueries({ queryKey: ['work-items'] });
  };

  const gate = useMutation({
    mutationFn: ({ path, body }: { path: string; body?: unknown }) =>
      api(`/api/app/work-items/${workItem.uid}/${path}`, {
        method: 'POST',
        body: JSON.stringify(body ?? {}),
      }),
    onSuccess: (_data, variables) => {
      refresh();
      toast(`Done: ${variables.path.replace(/-/g, ' ')}`);
    },
    onError: (error) => {
      toast(error instanceof ApiError ? error.message : 'The action failed');
    },
  });

  // The server accepts an optional note with a change request, so the button
  // opens a field rather than sending an empty body.
  const [changesOpen, setChangesOpen] = useState(false);
  const [comment, setComment] = useState('');

  const caps = capabilities ?? NO_GATE_CAPABILITIES;
  const canApprove = caps.approveSpec;
  const canCancel = caps.cancel;
  const openPr = pullRequests.find((pr) => pr.status === 'OPEN');
  const run = (path: string, body?: unknown) => gate.mutate({ path, body });

  const buttons = [];

  if (canApprove && workItem.checkpoint === 'SPEC_APPROVAL') {
    buttons.push(
      <Button key="approve" variant="primary" disabled={gate.isPending} onClick={() => run('approve-spec')}>
        Approve spec
      </Button>,
      <Button
        key="changes"
        disabled={gate.isPending}
        onClick={() => setChangesOpen((open) => !open)}
      >
        Request changes
      </Button>,
    );
  }

  if (caps.merge && workItem.checkpoint === 'PR_REVIEW' && openPr) {
    buttons.push(
      <Button key="merge" variant="primary" disabled={gate.isPending} onClick={() => run('merge')}>
        Merge pull request
      </Button>,
    );
  }

  if (canCancel && workItem.status !== 'COMPLETE' && workItem.status !== 'CANCELLED') {
    buttons.push(
      <Button key="cancel" variant="danger" disabled={gate.isPending} onClick={() => run('cancel')}>
        Cancel work item
      </Button>,
    );
  }

  const answering = caps.answer && workItem.checkpoint === 'QUESTION';

  if (buttons.length === 0 && !answering) return null;

  return (
    <section
      aria-label="Work item actions"
      className="mt-4 rounded-xl border border-[var(--amber)] bg-[var(--amber-bg)] p-4"
    >
      <p className="mono text-[10px] uppercase tracking-[0.18em] text-[var(--amber)]">
        Action needed
      </p>
      {answering && question && (
        <QuestionForm workItemUid={workItem.uid} question={question} />
      )}
      {buttons.length > 0 && <div className="mt-3 flex flex-wrap gap-2">{buttons}</div>}
      {canApprove && workItem.checkpoint === 'SPEC_APPROVAL' && changesOpen && (
        <form
          className="mt-3 space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            const note = comment.trim();
            gate.mutate(
              { path: 'request-spec-changes', body: note ? { comment: note } : {} },
              {
                onSuccess: () => {
                  setChangesOpen(false);
                  setComment('');
                },
              },
            );
          }}
        >
          <label className="block text-sm" htmlFor="spec-changes-comment">
            What needs to change?
          </label>
          <textarea
            id="spec-changes-comment"
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] p-2 text-sm"
            rows={3}
            value={comment}
            onChange={(event) => setComment(event.target.value)}
            placeholder="Optional: describe the change you want"
          />
          <Button type="submit" variant="primary" disabled={gate.isPending}>
            Send change request
          </Button>
        </form>
      )}
      {gate.isError && (
        <p className="mt-2 text-sm text-[var(--danger)]">
          {gate.error instanceof ApiError ? gate.error.message : 'The action failed'}
        </p>
      )}
    </section>
  );
}
