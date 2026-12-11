import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, MessageSquare } from 'lucide-react';
import { useState } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import AppShell from '../components/AppShell';
import Markdown from '../components/Markdown';
import StageTimeline from '../components/StageTimeline';
import WorkItemActions from '../components/WorkItemActions';
import Badge from '../components/ui/Badge';
import Button from '../components/ui/Button';
import EmptyState from '../components/ui/EmptyState';
import { inputClass } from '../components/ui/Field';
import Skeleton from '../components/ui/Skeleton';
import StatusPill from '../components/ui/StatusPill';
import { useToast } from '../components/ui/Toast';
import {
  ApiError,
  api,
  isUnauthorized,
  roleLabel,
  type Factory,
  type GateCapabilities,
} from '../lib/api';
import { useFactoryEvents } from '../lib/events';
import { formatDateTime, titleCase } from '../lib/format';
import { atLeast } from '../lib/permissions';
import { qk, useFactoryResource } from '../lib/queries';
import type { Agent, Message, PullRequest, Run, WorkItem } from '../lib/types';

const ROLE_LABELS: Record<string, string> = {
  USER: 'You',
  FOREMAN: 'Foreman',
  AGENT: 'Agent',
  SYSTEM: 'System',
};

const CHECKPOINT_LABELS: Record<string, string> = {
  NONE: 'No checkpoint',
  SPEC_APPROVAL: 'Spec approval',
  QUESTION: 'Question',
  PR_REVIEW: 'PR review',
  MERGE: 'Merge',
};

const CHECKPOINT_CALLOUTS: Record<string, string> = {
  SPEC_APPROVAL: 'This item is waiting for a human to approve the spec.',
  PR_REVIEW: 'This item is waiting for a human to review the pull request.',
  QUESTION: 'An agent asked a question. Answer it to unblock the work.',
  MERGE: 'This item is waiting for a human to merge.',
};

interface Finding {
  message?: unknown;
  severity?: unknown;
}

/** A finding is either a plain string or an object carrying a message and severity. */
function findingText(finding: string | Finding): { message: string; severity: string | null } {
  if (typeof finding === 'string') return { message: finding, severity: null };
  return {
    message: typeof finding.message === 'string' ? finding.message : String(finding.message ?? ''),
    severity: typeof finding.severity === 'string' ? finding.severity : null,
  };
}

function MessageBody({ message, agentName }: { message: Message; agentName?: string }) {
  const kind = message.metadata.kind;
  const findings = Array.isArray(message.metadata.findings) ? message.metadata.findings : null;
  const label = ROLE_LABELS[message.role] ?? message.role;

  const inner = (
    <>
      <div className="flex flex-wrap items-baseline gap-2">
        <span className="text-sm font-semibold">{label}</span>
        {agentName && <span className="text-xs text-[var(--muted)]">{agentName}</span>}
        <span className="mono ml-auto text-[11px] text-[var(--muted)]">
          {formatDateTime(message.createdAt)}
        </span>
      </div>
      <div className="mt-1.5">
        <Markdown>{message.content}</Markdown>
      </div>
      {findings && findings.length > 0 && (
        <div className="mt-3 rounded-lg border border-[var(--hairline)] bg-[var(--canvas)] p-3">
          <p className="mono text-[10px] uppercase tracking-[0.18em] text-[var(--muted)]">Findings</p>
          <ul className="mt-2 grid gap-1.5 text-sm">
            {findings.map((raw, index) => {
              const finding = findingText(raw as string | Finding);
              return (
                <li key={index} className="flex gap-2">
                  <span aria-hidden="true">•</span>
                  <span>
                    {finding.message}
                    {finding.severity && (
                      <span className="mono ml-1.5 text-[10px] uppercase tracking-[0.12em] text-[var(--muted)]">
                        {finding.severity}
                      </span>
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </>
  );

  if (kind === 'spec') {
    return (
      <article
        aria-label={`${label} message`}
        className="rounded-xl border border-[var(--accent)] bg-[var(--panel)] p-4"
      >
        <p className="mono text-[10px] uppercase tracking-[0.18em] text-[var(--accent)]">Spec</p>
        <div className="mt-2">{inner}</div>
      </article>
    );
  }

  if (kind === 'question') {
    return (
      <article
        aria-label={`${label} message`}
        className="rounded-xl border border-[var(--amber)] bg-[var(--amber-bg)] p-4"
      >
        <p className="mono text-[10px] uppercase tracking-[0.18em] text-[var(--amber)]">Question</p>
        <div className="mt-2">{inner}</div>
      </article>
    );
  }

  return (
    <article
      aria-label={`${label} message`}
      className="rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-4"
    >
      {inner}
    </article>
  );
}

export default function WorkItemPage() {
  const { uid } = useParams<{ uid: string }>();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [reply, setReply] = useState('');

  const item = useQuery({
    queryKey: qk.workItem(uid ?? ''),
    queryFn: () =>
      api<{
        workItem: WorkItem;
        factory: Factory;
        role: string;
        capabilities?: GateCapabilities;
        runs: Run[];
        pullRequests: PullRequest[];
        question: { question: string } | null;
      }>(`/api/app/work-items/${uid}`),
    enabled: Boolean(uid),
  });

  const messages = useQuery({
    queryKey: qk.messages(uid ?? ''),
    queryFn: () => api<{ messages: Message[] }>(`/api/app/work-items/${uid}/messages`),
    enabled: Boolean(uid),
  });

  const agents = useFactoryResource<Agent>(item.data?.factory.uid, 'agents');

  const send = useMutation({
    mutationFn: () =>
      api<{
        message: Message;
        outbound?: { id: string; status: string; error: string | null };
      }>(`/api/app/work-items/${uid}/messages`, {
        method: 'POST',
        body: JSON.stringify({ content: reply }),
      }),
    onSuccess: (data) => {
      setReply('');
      void queryClient.invalidateQueries({ queryKey: qk.messages(uid ?? '') });
      void queryClient.invalidateQueries({ queryKey: qk.workItem(uid ?? '') });
      // The reply is saved either way; the toast says what happened to the
      // external copy so a rejected Slack or GitHub post is not read as success.
      if (data.outbound?.status === 'FAILED') {
        toast(`Reply saved, not sent: ${data.outbound.error ?? 'the provider rejected it'}`, 'error');
      } else if (data.outbound?.status === 'SIMULATED') {
        toast('Reply saved (demo mode: nothing sent)');
      } else {
        toast('Reply sent');
      }
    },
  });

  const { live } = useFactoryEvents(item.data?.factory.uid, (event) => {
    if (event.workItemUid !== uid) return;
    if (event.type === 'conversation.message') {
      void queryClient.invalidateQueries({ queryKey: qk.messages(uid ?? '') });
    }
    if (event.type === 'work_item.updated' || event.type === 'work_item.created') {
      void queryClient.invalidateQueries({ queryKey: qk.workItem(uid ?? '') });
      void queryClient.invalidateQueries({ queryKey: ['work-items'] });
    }
  });

  // A 401 means the session is gone: the user belongs on the login page, not
  // in front of a load error that would look like a missing work item.
  if (item.isError && isUnauthorized(item.error)) {
    return <Navigate to="/login" replace />;
  }

  const agentNames = new Map<string, string>();
  for (const agent of agents.data?.agents ?? []) {
    agentNames.set(agent.id, agent.displayName || agent.name);
  }

  const ordered = [...(messages.data?.messages ?? [])].sort(
    (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
  );

  const role = item.data?.role ?? 'VIEWER';
  const canReply = atLeast(role, 'FACTORY_USER');
  const callout = item.data ? CHECKPOINT_CALLOUTS[item.data.workItem.checkpoint] : undefined;
  // The item page links to the newest run; the API returns runs newest-first.
  const latestRun = item.data?.runs.at(0);

  const submit = () => {
    if (!reply.trim() || send.isPending) return;
    send.mutate();
  };

  return (
    <AppShell>
      <main className="mx-auto max-w-5xl p-6 sm:p-8">
        <Link
          to="/"
          className="inline-flex items-center gap-1.5 text-sm text-[var(--muted)] hover:text-[var(--ink)]"
        >
          <ArrowLeft size={14} aria-hidden="true" /> Back to inbox
        </Link>

        {item.isLoading && (
          <div className="mt-4 grid gap-3">
            <Skeleton height={36} />
            <Skeleton height={96} />
          </div>
        )}

        {item.isError && !isUnauthorized(item.error) && (
          <p className="mt-4 text-sm text-[var(--danger)]">
            {item.error instanceof ApiError && item.error.status === 404
              ? 'Work item not found.'
              : 'Could not load this work item.'}
          </p>
        )}

        {item.data && (
          <>
            <header className="mt-4">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="min-w-0">
                  <h1 className="text-3xl font-semibold tracking-tight">
                    {item.data.workItem.title}
                  </h1>
                  <p className="mt-2 text-sm text-[var(--muted)]">
                    <Link
                      to={`/factories/${item.data.factory.uid}`}
                      className="text-[var(--accent)]"
                    >
                      {item.data.factory.name}
                    </Link>
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="mono inline-flex items-center gap-1.5 rounded-full border border-[var(--hairline)] bg-[var(--panel)] px-2.5 py-1 text-[10px] uppercase tracking-[0.12em] text-[var(--muted)]">
                    <span
                      aria-hidden="true"
                      className={`live-dot h-1.5 w-1.5 rounded-full ${live ? 'bg-[var(--success)]' : 'bg-[var(--muted)]'}`}
                    />
                    {live ? 'Live' : 'Reconnecting…'}
                  </span>
                  <span className="mono rounded-full border border-[var(--hairline)] bg-[var(--panel)] px-2.5 py-1 text-[10px] uppercase tracking-[0.12em] text-[var(--muted)]">
                    {roleLabel(role)}
                  </span>
                </div>
              </div>

              <div className="mt-3 flex flex-wrap items-center gap-2">
                <StatusPill status={item.data.workItem.status} />
                <Badge>Stage: {titleCase(item.data.workItem.stage)}</Badge>
                <Badge>Priority: {titleCase(item.data.workItem.priority)}</Badge>
                {item.data.workItem.checkpoint !== 'NONE' && (
                  <Badge>
                    Checkpoint:{' '}
                    {CHECKPOINT_LABELS[item.data.workItem.checkpoint] ??
                      item.data.workItem.checkpoint}
                  </Badge>
                )}
                {item.data.workItem.labels.map((label) => (
                  <Badge key={label}>{label}</Badge>
                ))}
              </div>
            </header>

            <section className="mt-6 rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-semibold tracking-tight">Progress</h2>
                {latestRun && (
                  <Link
                    to={`/runs/${latestRun.uid}`}
                    className="inline-flex items-center gap-1 text-sm text-[var(--accent)]"
                  >
                    View run
                  </Link>
                )}
              </div>
              <div className="mt-3">
                <StageTimeline
                  stage={item.data.workItem.stage}
                  checkpoint={item.data.workItem.checkpoint}
                />
              </div>
              {latestRun && (
                <p className="mono mt-3 text-[10px] uppercase tracking-[0.12em] text-[var(--muted)]">
                  Latest run: {latestRun.stage} · {latestRun.status} · {latestRun.harness}
                </p>
              )}
            </section>

            {callout && (
              <div className="mt-4 flex gap-3 rounded-xl border border-[var(--amber)] bg-[var(--amber-bg)] p-4">
                <span className="mono shrink-0 text-[10px] uppercase tracking-[0.18em] text-[var(--amber)]">
                  Action needed
                </span>
                <p className="text-sm text-[var(--amber)]">{callout}</p>
              </div>
            )}

            <WorkItemActions
              workItem={item.data.workItem}
              pullRequests={item.data.pullRequests}
              question={item.data.question?.question ?? null}
              capabilities={item.data.capabilities}
            />

            <section className="mt-8">
              <h2 className="text-lg font-semibold tracking-tight">Conversation</h2>

              {messages.isLoading && (
                <div className="mt-3 grid gap-3">
                  <Skeleton height={80} />
                  <Skeleton height={80} />
                </div>
              )}

              {messages.isError && !isUnauthorized(messages.error) && (
                <p className="mt-3 text-sm text-[var(--danger)]">
                  {messages.error instanceof ApiError
                    ? messages.error.message
                    : 'Something went wrong'}
                </p>
              )}

              {messages.data && ordered.length === 0 && (
                <div className="mt-3">
                  <EmptyState
                    icon={MessageSquare}
                    title="No messages yet"
                    description="The conversation for this work item starts here."
                  />
                </div>
              )}

              {ordered.length > 0 && (
                <div className="mt-3 grid gap-3">
                  {ordered.map((message) => (
                    <MessageBody
                      key={message.id}
                      message={message}
                      agentName={message.agentId ? agentNames.get(message.agentId) : undefined}
                    />
                  ))}
                </div>
              )}
            </section>

            <section className="mt-8">
              <h2 className="text-lg font-semibold tracking-tight">Reply</h2>
              {canReply ? (
                <form
                  className="mt-3 grid gap-3"
                  onSubmit={(event) => {
                    event.preventDefault();
                    submit();
                  }}
                >
                  <label htmlFor="reply" className="text-sm font-medium">
                    Reply
                  </label>
                  <textarea
                    id="reply"
                    className={inputClass}
                    rows={4}
                    value={reply}
                    onChange={(event) => setReply(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' && !event.shiftKey) {
                        event.preventDefault();
                        submit();
                      }
                    }}
                  />
                  {send.isError && (
                    <p className="text-sm text-[var(--danger)]">
                      {send.error instanceof ApiError ? send.error.message : 'Something went wrong'}
                    </p>
                  )}
                  <div>
                    <Button
                      type="submit"
                      variant="primary"
                      disabled={send.isPending || !reply.trim()}
                    >
                      Send reply
                    </Button>
                  </div>
                </form>
              ) : (
                <p className="mt-3 text-sm text-[var(--muted)]">Viewers can read but not reply.</p>
              )}
            </section>
          </>
        )}
      </main>
    </AppShell>
  );
}
