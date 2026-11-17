import { useMutation, useQueryClient } from '@tanstack/react-query';
import { GitBranch, Plus, Star } from 'lucide-react';
import { useState } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router-dom';
import AppShell from '../components/AppShell';
import ConfirmDialog from '../components/ConfirmDialog';
import RepositoryDialog from '../components/RepositoryDialog';
import Badge from '../components/ui/Badge';
import Button from '../components/ui/Button';
import EmptyState from '../components/ui/EmptyState';
import { FormField, inputClass } from '../components/ui/Field';
import Skeleton from '../components/ui/Skeleton';
import { useToast } from '../components/ui/Toast';
import { ApiError, api, isUnauthorized, roleLabel } from '../lib/api';
import { atLeast } from '../lib/permissions';
import { invalidateFactory, qk, useFactory, useFactoryAccess, useFactoryResource } from '../lib/queries';
import type { AccessMember, FactoryDetail, Repository, Role } from '../lib/types';

const ROLES: Role[] = ['ADMIN', 'EDITOR', 'FACTORY_USER', 'VIEWER'];

const SPEC_APPROVAL_OPTIONS = [
  ['required', 'Required'],
  ['auto', 'Automatic'],
  ['never', 'Never'],
] as const;

interface IdentityDraft {
  name: string;
  alias: string;
  description: string;
  avatar: string;
  analysisModel: string;
  specApproval: string;
  prAuthorName: string;
  prAuthorEmail: string;
  restrictFollowupsToStarter: boolean;
}

function settingString(factory: FactoryDetail, key: string): string {
  const value = factory.settings[key];
  return typeof value === 'string' ? value : '';
}

function IdentityPanel({
  uid,
  factory,
  canEdit,
}: {
  uid: string;
  factory: FactoryDetail;
  canEdit: boolean;
}) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [draft, setDraft] = useState<IdentityDraft>(() => ({
    name: factory.name,
    alias: factory.alias,
    description: factory.description,
    avatar: factory.avatar,
    analysisModel: factory.analysisModel ?? '',
    specApproval: settingString(factory, 'specApproval') || 'required',
    prAuthorName: settingString(factory, 'prAuthorName'),
    prAuthorEmail: settingString(factory, 'prAuthorEmail'),
    restrictFollowupsToStarter: factory.settings.restrictFollowupsToStarter === true,
  }));

  const save = useMutation({
    mutationFn: () =>
      api<{ factory: FactoryDetail; role: string }>(`/api/app/factories/${uid}`, {
        method: 'PATCH',
        body: JSON.stringify({
          ...(draft.name.trim() ? { name: draft.name.trim() } : {}),
          ...(draft.alias.trim() ? { alias: draft.alias.trim() } : {}),
          ...(draft.description.trim() ? { description: draft.description.trim() } : {}),
          ...(draft.avatar.trim() ? { avatar: draft.avatar.trim() } : {}),
          ...(draft.analysisModel.trim() ? { analysisModel: draft.analysisModel.trim() } : {}),
          settings: {
            specApproval: draft.specApproval,
            ...(draft.prAuthorName.trim() ? { prAuthorName: draft.prAuthorName.trim() } : {}),
            ...(draft.prAuthorEmail.trim() ? { prAuthorEmail: draft.prAuthorEmail.trim() } : {}),
            restrictFollowupsToStarter: draft.restrictFollowupsToStarter,
          },
        }),
      }),
    onSuccess: () => {
      invalidateFactory(queryClient, uid);
      toast('Factory updated');
    },
  });

  const update = <K extends keyof IdentityDraft>(key: K, value: IdentityDraft[K]) =>
    setDraft((current) => ({ ...current, [key]: value }));

  return (
    <section className="rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-5">
      <h2 className="text-base font-semibold tracking-tight">Identity</h2>
      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <FormField label="Factory name" htmlFor="settings-name">
          <input
            id="settings-name"
            className={inputClass}
            value={draft.name}
            disabled={!canEdit}
            onChange={(event) => update('name', event.target.value)}
          />
        </FormField>
        <FormField label="Alias" htmlFor="settings-alias">
          <input
            id="settings-alias"
            className={inputClass}
            value={draft.alias}
            disabled={!canEdit}
            onChange={(event) => update('alias', event.target.value)}
          />
        </FormField>
        <div className="sm:col-span-2">
          <FormField label="Description" htmlFor="settings-description">
            <textarea
              id="settings-description"
              rows={3}
              className={inputClass}
              value={draft.description}
              disabled={!canEdit}
              onChange={(event) => update('description', event.target.value)}
            />
          </FormField>
        </div>
        <FormField label="Avatar" htmlFor="settings-avatar" hint="A short emoji or initials.">
          <input
            id="settings-avatar"
            className={inputClass}
            value={draft.avatar}
            disabled={!canEdit}
            onChange={(event) => update('avatar', event.target.value)}
          />
        </FormField>
        <FormField label="Analysis model" htmlFor="settings-analysis-model">
          <input
            id="settings-analysis-model"
            className={inputClass}
            value={draft.analysisModel}
            disabled={!canEdit}
            onChange={(event) => update('analysisModel', event.target.value)}
          />
        </FormField>
        <FormField label="Spec approval" htmlFor="settings-spec-approval">
          <select
            id="settings-spec-approval"
            className={inputClass}
            value={draft.specApproval}
            disabled={!canEdit}
            onChange={(event) => update('specApproval', event.target.value)}
          >
            {SPEC_APPROVAL_OPTIONS.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </FormField>
        <FormField label="Pull request author name" htmlFor="settings-pr-author-name">
          <input
            id="settings-pr-author-name"
            className={inputClass}
            value={draft.prAuthorName}
            disabled={!canEdit}
            onChange={(event) => update('prAuthorName', event.target.value)}
          />
        </FormField>
        <FormField label="Pull request author email" htmlFor="settings-pr-author-email">
          <input
            id="settings-pr-author-email"
            className={inputClass}
            value={draft.prAuthorEmail}
            disabled={!canEdit}
            onChange={(event) => update('prAuthorEmail', event.target.value)}
          />
        </FormField>
      </div>
      <label htmlFor="settings-restrict-followups" className="mt-4 flex items-center gap-2 text-sm">
        <input
          id="settings-restrict-followups"
          type="checkbox"
          checked={draft.restrictFollowupsToStarter}
          disabled={!canEdit}
          onChange={(event) => update('restrictFollowupsToStarter', event.target.checked)}
        />
        Restrict follow-ups to starter
      </label>
      {save.isError && (
        <p className="mt-4 text-sm text-[var(--danger)]">
          {save.error instanceof ApiError ? save.error.message : 'Something went wrong'}
        </p>
      )}
      {canEdit && (
        <div className="mt-5">
          <Button variant="primary" onClick={() => save.mutate()} disabled={save.isPending}>
            Save changes
          </Button>
        </div>
      )}
    </section>
  );
}

function RepositoriesPanel({
  uid,
  repositories,
  canEdit,
  onAdd,
  onEdit,
}: {
  uid: string;
  repositories: Repository[];
  canEdit: boolean;
  onAdd: () => void;
  onEdit: (repository: Repository) => void;
}) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [pendingDelete, setPendingDelete] = useState<Repository | null>(null);

  const remove = useMutation({
    mutationFn: (repository: Repository) =>
      api<{ ok: boolean }>(`/api/app/factories/${uid}/repositories/${repository.id}`, {
        method: 'DELETE',
      }),
    onSuccess: () => {
      invalidateFactory(queryClient, uid);
      setPendingDelete(null);
      toast('Repository deleted');
    },
  });

  const makePrimary = useMutation({
    mutationFn: (repository: Repository) =>
      api<{ repository: Repository }>(
        `/api/app/factories/${uid}/repositories/${repository.id}`,
        { method: 'PATCH', body: JSON.stringify({ isPrimary: true }) },
      ),
    onSuccess: () => {
      invalidateFactory(queryClient, uid);
      toast('Primary repository updated');
    },
  });

  return (
    <section className="rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-5">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-base font-semibold tracking-tight">Repositories</h2>
        {canEdit && repositories.length > 0 && (
          <Button variant="secondary" onClick={onAdd}>
            <Plus size={14} aria-hidden="true" /> Add repository
          </Button>
        )}
      </div>

      {repositories.length === 0 ? (
        <div className="mt-4">
          <EmptyState
            icon={GitBranch}
            title="No repositories yet."
            description="Add a repository so the factory can read code and open pull requests."
            action={
              canEdit ? (
                <Button variant="secondary" onClick={onAdd}>
                  <Plus size={14} aria-hidden="true" /> Add repository
                </Button>
              ) : undefined
            }
          />
        </div>
      ) : (
        <ul className="mt-4 grid gap-3">
          {repositories.map((repository) => (
            <li
              key={repository.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--hairline)] p-4"
            >
              <div>
                <p className="mono text-sm">{`${repository.owner}/${repository.name}`}</p>
                <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-[var(--muted)]">
                  <Badge>{repository.codeForge}</Badge>
                  <span>{repository.defaultBranch}</span>
                  {repository.isPrimary && <Badge>Primary</Badge>}
                </p>
              </div>
              {canEdit && (
                <div className="flex gap-2">
                  {!repository.isPrimary && (
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={`Make primary ${repository.owner}/${repository.name}`}
                      onClick={() => makePrimary.mutate(repository)}
                      disabled={makePrimary.isPending}
                    >
                      <Star size={14} aria-hidden="true" /> Make primary
                    </Button>
                  )}
                  <Button
                    variant="secondary"
                    size="sm"
                    aria-label={`Edit repository ${repository.owner}/${repository.name}`}
                    onClick={() => onEdit(repository)}
                  >
                    Edit
                  </Button>
                  <Button
                    variant="danger"
                    size="sm"
                    aria-label={`Delete repository ${repository.owner}/${repository.name}`}
                    onClick={() => setPendingDelete(repository)}
                  >
                    Delete
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {(remove.isError || makePrimary.isError) && (
        <p className="mt-3 text-sm text-[var(--danger)]">
          {(() => {
            const error = remove.error ?? makePrimary.error;
            return error instanceof ApiError ? error.message : 'Something went wrong';
          })()}
        </p>
      )}

      <ConfirmDialog
        open={Boolean(pendingDelete)}
        onOpenChange={(open) => {
          if (!open) setPendingDelete(null);
        }}
        title="Delete repository"
        description={
          pendingDelete
            ? `This removes ${pendingDelete.owner}/${pendingDelete.name} from the factory.`
            : ''
        }
        confirmLabel="Delete repository"
        tone="danger"
        pending={remove.isPending}
        onConfirm={() => pendingDelete && remove.mutate(pendingDelete)}
      />
    </section>
  );
}

function AccessPanel({
  uid,
  members,
  isAdmin,
}: {
  uid: string;
  members: AccessMember[];
  isAdmin: boolean;
}) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const accessKey = qk.resource(uid, 'access');
  const [draftRoles, setDraftRoles] = useState<Record<string, Role>>({});

  const grant = useMutation({
    mutationFn: ({ userId, role }: { userId: string; role: Role }) =>
      api<{ members: AccessMember[] }>(`/api/app/factories/${uid}/access/${userId}`, {
        method: 'PUT',
        body: JSON.stringify({ role }),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: accessKey });
      toast('Access updated');
    },
  });

  const revoke = useMutation({
    mutationFn: (userId: string) =>
      api<{ members: AccessMember[] }>(`/api/app/factories/${uid}/access/${userId}`, {
        method: 'DELETE',
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: accessKey });
      toast('Access updated');
    },
  });

  return (
    <section className="rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-5">
      <h2 className="text-base font-semibold tracking-tight">Access</h2>
      {members.length === 0 ? (
        <p className="mt-3 text-sm text-[var(--muted)]">No one has access yet.</p>
      ) : (
        <ul className="mt-4 grid gap-3">
          {members.map((member) => {
            const role = draftRoles[member.userId] ?? member.role;
            return (
              <li
                key={member.userId}
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--hairline)] p-4"
              >
                <div>
                  <p className="text-sm font-medium">{member.name}</p>
                  <p className="mono mt-0.5 text-xs text-[var(--muted)]">{member.email}</p>
                  <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-[var(--muted)]">
                    <span>{roleLabel(member.role)}</span>
                    {member.teamRole && <Badge>Team role</Badge>}
                    {member.explicit && <Badge>Explicit override</Badge>}
                  </p>
                </div>
                {isAdmin && (
                  <div className="flex flex-wrap items-end gap-2">
                    <div className="grid gap-1">
                      <label htmlFor={`access-role-${member.userId}`} className="text-xs font-medium">
                        {`Role for ${member.name}`}
                      </label>
                      <select
                        id={`access-role-${member.userId}`}
                        className={inputClass}
                        value={role}
                        onChange={(event) =>
                          setDraftRoles((current) => ({
                            ...current,
                            [member.userId]: event.target.value as Role,
                          }))
                        }
                      >
                        {ROLES.map((value) => (
                          <option key={value} value={value}>
                            {roleLabel(value)}
                          </option>
                        ))}
                      </select>
                    </div>
                    <Button
                      variant="secondary"
                      size="sm"
                      aria-label={`Update role for ${member.name}`}
                      onClick={() => grant.mutate({ userId: member.userId, role })}
                      disabled={grant.isPending}
                    >
                      Update role
                    </Button>
                    {member.explicit && (
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label={`Remove override for ${member.name}`}
                        onClick={() => revoke.mutate(member.userId)}
                        disabled={revoke.isPending}
                      >
                        Remove override
                      </Button>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {(grant.isError || revoke.isError) && (
        <p className="mt-3 text-sm text-[var(--danger)]">
          {(() => {
            const error = grant.error ?? revoke.error;
            return error instanceof ApiError ? error.message : 'Something went wrong';
          })()}
        </p>
      )}
    </section>
  );
}

export default function FactorySettings() {
  const { uid } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const factory = useFactory(uid);
  const repositories = useFactoryResource<Repository>(uid, 'repositories');
  const access = useFactoryAccess(uid);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<Repository | undefined>(undefined);
  const [deleteOpen, setDeleteOpen] = useState(false);

  const removeFactory = useMutation({
    mutationFn: () => api<{ ok: boolean }>(`/api/app/factories/${uid}`, { method: 'DELETE' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: qk.factories });
      toast('Factory deleted');
      navigate('/');
    },
  });

  if (factory.isError && isUnauthorized(factory.error)) {
    return <Navigate to="/login" replace />;
  }

  const role = factory.data?.role ?? 'VIEWER';
  const canEdit = atLeast(role, 'EDITOR');
  const isAdmin = atLeast(role, 'ADMIN');

  return (
    <AppShell>
      <main className="mx-auto max-w-4xl p-6 sm:p-8">
        {factory.isLoading && (
          <div className="grid gap-3">
            <Skeleton height={36} />
            <Skeleton height={140} />
          </div>
        )}

        {factory.isError && !isUnauthorized(factory.error) && (
          <p className="text-sm text-[var(--danger)]">
            {factory.error instanceof ApiError ? factory.error.message : 'Factory not found or unavailable.'}
          </p>
        )}

        {factory.data && (
          <>
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <p className="mono text-xs uppercase tracking-[0.2em] text-[var(--muted)]">
                  Factory settings
                </p>
                <h1 className="mt-2 text-3xl font-semibold tracking-tight">
                  {factory.data.factory.name}
                </h1>
                <p className="mono mt-1 text-xs text-[var(--muted)]">
                  @{factory.data.factory.alias}
                </p>
              </div>
              <div className="flex flex-col items-end gap-2">
                <Badge>{roleLabel(role)}</Badge>
                {!canEdit && (
                  <p className="text-sm text-[var(--muted)]">Read only — ask an editor for changes.</p>
                )}
              </div>
            </div>

            <div className="mt-6 grid gap-4">
              <IdentityPanel key={uid} uid={uid!} factory={factory.data.factory} canEdit={canEdit} />

              <RepositoriesPanel
                uid={uid!}
                repositories={repositories.data?.repositories ?? []}
                canEdit={canEdit}
                onAdd={() => {
                  setEditing(undefined);
                  setDialogOpen(true);
                }}
                onEdit={(repository) => {
                  setEditing(repository);
                  setDialogOpen(true);
                }}
              />
              {repositories.isLoading && <Skeleton height={64} />}
              {repositories.isError && !isUnauthorized(repositories.error) && (
                <p className="text-sm text-[var(--danger)]">
                  {repositories.error instanceof ApiError
                    ? repositories.error.message
                    : 'Could not load repositories.'}
                </p>
              )}

              {access.isLoading && <Skeleton height={96} />}
              {access.isError && !isUnauthorized(access.error) && (
                <p className="text-sm text-[var(--danger)]">
                  {access.error instanceof ApiError ? access.error.message : 'Could not load access.'}
                </p>
              )}
              {access.data && <AccessPanel uid={uid!} members={access.data.members} isAdmin={isAdmin} />}

              {isAdmin && (
                <section className="rounded-xl border border-[var(--danger)] bg-[var(--danger-bg)] p-5">
                  <h2 className="text-base font-semibold tracking-tight text-[var(--danger)]">
                    Danger zone
                  </h2>
                  <p className="mt-2 text-sm text-[var(--muted)]">
                    Deleting a factory cannot be undone.
                  </p>
                  <div className="mt-4">
                    <Button variant="danger" onClick={() => setDeleteOpen(true)}>
                      Delete factory
                    </Button>
                  </div>
                  {removeFactory.isError && (
                    <p className="mt-3 text-sm text-[var(--danger)]">
                      {removeFactory.error instanceof ApiError
                        ? removeFactory.error.message
                        : 'Something went wrong'}
                    </p>
                  )}
                </section>
              )}
            </div>

            <RepositoryDialog
              uid={uid!}
              open={dialogOpen}
              onOpenChange={setDialogOpen}
              repository={editing}
            />
            <ConfirmDialog
              open={deleteOpen}
              onOpenChange={setDeleteOpen}
              title="Delete factory"
              description={`This permanently deletes ${factory.data.factory.name}, its work items, conversations, configuration, and definition files.`}
              confirmLabel="Delete permanently"
              tone="danger"
              pending={removeFactory.isPending}
              onConfirm={() => removeFactory.mutate()}
            />
          </>
        )}
      </main>
    </AppShell>
  );
}
