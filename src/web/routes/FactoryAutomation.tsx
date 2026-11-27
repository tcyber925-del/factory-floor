import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Pause, Play, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import AppShell from '../components/AppShell';
import AutomationDetail from '../components/AutomationDetail';
import FactoryNav from '../components/FactoryNav';
import ScheduleForm from '../components/ScheduleForm';
import Button from '../components/ui/Button';
import ConfirmDialog from '../components/ConfirmDialog';
import Skeleton from '../components/ui/Skeleton';
import { useToast } from '../components/ui/Toast';
import { ApiError, api, isUnauthorized } from '../lib/api';
import { atLeast } from '../lib/permissions';
import { invalidateIntake, useAutomation, useFactory } from '../lib/queries';
import type { AutomationScheduleSummary, AutomationSummary } from '../lib/types';

export default function FactoryAutomation() {
  const { uid, automationUid } = useParams();
  const factory = useFactory(uid);
  const detail = useAutomation(uid, automationUid);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { toast } = useToast();

  const [cron, setCron] = useState('0 9 * * *');
  const [confirmDelete, setConfirmDelete] = useState(false);

  const schedule = detail.data?.schedule ?? null;
  useEffect(() => {
    if (schedule !== null) setCron(schedule.cron);
  }, [schedule]);

  const refresh = () => {
    if (uid) invalidateIntake(queryClient, uid);
    void detail.refetch?.();
  };

  const saveSchedule = useMutation({
    mutationFn: () =>
      api<{ schedule: AutomationScheduleSummary }>(
        `/api/app/factories/${uid}/automations/${automationUid}/schedule`,
        {
          method: schedule === null ? 'POST' : 'PATCH',
          body: JSON.stringify({ cron }),
        },
      ),
    onSuccess: () => {
      refresh();
      toast('Schedule saved');
    },
  });

  const togglePause = useMutation({
    mutationFn: (paused: boolean) =>
      api<{ schedule: AutomationScheduleSummary }>(
        `/api/app/factories/${uid}/automations/${automationUid}/schedule`,
        { method: 'PATCH', body: JSON.stringify({ paused }) },
      ),
    onSuccess: (_data, paused) => {
      refresh();
      toast(paused ? 'Schedule paused' : 'Schedule resumed');
    },
  });

  const toggleEnabled = useMutation({
    mutationFn: (enabled: boolean) =>
      api<{ automation: AutomationSummary }>(
        `/api/app/factories/${uid}/automations/${automationUid}`,
        { method: 'PATCH', body: JSON.stringify({ enabled }) },
      ),
    onSuccess: (_data, enabled) => {
      refresh();
      toast(enabled ? 'Automation enabled' : 'Automation disabled');
    },
  });

  const remove = useMutation({
    mutationFn: () =>
      api<null>(`/api/app/factories/${uid}/automations/${automationUid}`, { method: 'DELETE' }),
    onSuccess: () => {
      if (uid) invalidateIntake(queryClient, uid);
      toast('Automation deleted');
      navigate(`/factories/${uid}/automations`);
    },
  });

  if (factory.isError && isUnauthorized(factory.error)) {
    return <Navigate to="/login" replace />;
  }
  if (detail.isError && isUnauthorized(detail.error)) {
    return <Navigate to="/login" replace />;
  }

  const canEdit = atLeast(factory.data?.role ?? 'VIEWER', 'EDITOR');
  const automation = detail.data?.automation;
  const mutationError =
    [saveSchedule.error, togglePause.error, toggleEnabled.error, remove.error].find(
      (error) => error instanceof ApiError,
    ) ?? null;

  return (
    <AppShell>
      <FactoryNav uid={uid ?? ''} />
      <main className="mx-auto max-w-4xl p-6 sm:p-8">
        <Link
          to={`/factories/${uid}/automations`}
          className="inline-flex items-center gap-1 text-sm text-[var(--muted)] hover:underline"
        >
          <ArrowLeft size={14} aria-hidden="true" /> Automations
        </Link>

        {detail.isLoading && (
          <div className="mt-4 grid gap-3">
            <Skeleton height={140} />
            <Skeleton height={120} />
          </div>
        )}
        {detail.isError && !isUnauthorized(detail.error) && (
          <p className="mt-4 text-sm text-[var(--danger)]">
            {detail.error instanceof ApiError ? detail.error.message : 'Could not load automation.'}
          </p>
        )}

        {automation && (
          <>
            <div className="mt-4 flex flex-wrap items-start justify-between gap-3">
              <h1 className="text-3xl font-semibold tracking-tight">{automation.name}</h1>
              {canEdit && (
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="secondary"
                    onClick={() => toggleEnabled.mutate(!automation.enabled)}
                    disabled={toggleEnabled.isPending}
                  >
                    {automation.enabled ? 'Disable' : 'Enable'}
                  </Button>
                  {automation.source !== 'DEFINITION' && (
                    <Button variant="danger" onClick={() => setConfirmDelete(true)}>
                      <Trash2 size={14} aria-hidden="true" /> Delete
                    </Button>
                  )}
                </div>
              )}
            </div>

            <div className="mt-6">
              <AutomationDetail automation={automation} schedule={schedule} />
            </div>

            {canEdit && (
              <section className="mt-5 rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-5">
                <h2 className="text-sm font-medium">
                  {schedule === null ? 'Add a schedule' : 'Edit the schedule'}
                </h2>
                <div className="mt-3">
                  <ScheduleForm schedule={schedule} cron={cron} onCronChange={setCron} />
                </div>
                <div className="mt-4 flex flex-wrap gap-2">
                  <Button
                    variant="primary"
                    onClick={() => saveSchedule.mutate()}
                    disabled={saveSchedule.isPending}
                  >
                    {schedule === null ? 'Create schedule' : 'Save schedule'}
                  </Button>
                  {schedule !== null && (
                    <Button
                      variant="secondary"
                      onClick={() => togglePause.mutate(!schedule.paused)}
                      disabled={togglePause.isPending}
                    >
                      {schedule.paused ? (
                        <>
                          <Play size={14} aria-hidden="true" /> Resume
                        </>
                      ) : (
                        <>
                          <Pause size={14} aria-hidden="true" /> Pause
                        </>
                      )}
                    </Button>
                  )}
                </div>
                {mutationError && (
                  <p role="alert" className="mt-3 text-sm text-[var(--danger)]">
                    {(mutationError as ApiError).message}
                  </p>
                )}
              </section>
            )}
          </>
        )}

        <ConfirmDialog
          open={confirmDelete}
          onOpenChange={setConfirmDelete}
          title="Delete this automation?"
          description="Its schedule is removed with it. Work items it already created are kept."
          confirmLabel="Delete"
          tone="danger"
          onConfirm={() => remove.mutate()}
        />
      </main>
    </AppShell>
  );
}
