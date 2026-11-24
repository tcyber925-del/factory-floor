import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import Button from './ui/Button';
import { inputClass } from './ui/Field';
import { useToast } from './ui/Toast';
import { ApiError, api } from '../lib/api';
import { qk } from '../lib/queries';

/**
 * Answers the pending question for a work item. The question text comes from
 * the item response so this component needs no fetch of its own.
 */
export default function QuestionForm({
  workItemUid,
  question,
}: {
  workItemUid: string;
  question: string;
}) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [answer, setAnswer] = useState('');

  const submit = useMutation({
    mutationFn: () =>
      api(`/api/app/work-items/${workItemUid}/answer`, {
        method: 'POST',
        body: JSON.stringify({ answer }),
      }),
    onSuccess: () => {
      setAnswer('');
      void queryClient.invalidateQueries({ queryKey: qk.workItem(workItemUid) });
      void queryClient.invalidateQueries({ queryKey: ['work-items'] });
      toast('Answer sent');
    },
    onError: (error) =>
      toast(error instanceof ApiError ? error.message : 'The answer failed', 'error'),
  });

  return (
    <form
      aria-label="Answer question"
      className="mt-3 grid gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (answer.trim() && !submit.isPending) submit.mutate();
      }}
    >
      <p className="text-sm text-[var(--amber)]">{question}</p>
      <label htmlFor="question-answer" className="text-sm font-medium">
        Answer
      </label>
      <textarea
        id="question-answer"
        className={inputClass}
        rows={3}
        value={answer}
        onChange={(event) => setAnswer(event.target.value)}
      />
      <div>
        <Button type="submit" variant="primary" disabled={submit.isPending || !answer.trim()}>
          Send answer
        </Button>
      </div>
    </form>
  );
}
