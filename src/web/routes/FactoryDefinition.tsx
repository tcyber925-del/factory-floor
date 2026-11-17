import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, FileCode, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Navigate, useParams } from 'react-router-dom';
import AppShell from '../components/AppShell';
import ConfirmDialog from '../components/ConfirmDialog';
import DefinitionEditor from '../components/DefinitionEditor';
import Button from '../components/ui/Button';
import { Dialog, DialogContent } from '../components/ui/Dialog';
import { FormField, inputClass } from '../components/ui/Field';
import Skeleton from '../components/ui/Skeleton';
import { useToast } from '../components/ui/Toast';
import { ApiError, api, isUnauthorized } from '../lib/api';
import { atLeast } from '../lib/permissions';
import { invalidateFactory, qk, useFactory } from '../lib/queries';
import type { ConfigCheck, DefinitionFile, ValidationIssue } from '../lib/types';

const INVALID_PATH_RE = /^[\\/]|\\|(^|\/)\.\.(\/|$)|(^|\/)\.(\/|$)/;

function pathInvalid(path: string, existing: string[]): string | null {
  const trimmed = path.trim();
  if (!trimmed) return 'A path is required.';
  if (INVALID_PATH_RE.test(trimmed)) return 'Use a relative path without . or .. segments.';
  if (existing.includes(trimmed)) return 'That path already exists.';
  return null;
}

function groupFiles(files: DefinitionFile[]): Array<[string, DefinitionFile[]]> {
  const groups = new Map<string, DefinitionFile[]>();
  for (const file of files) {
    const top = file.path.includes('/') ? file.path.split('/')[0]! : '';
    const bucket = groups.get(top) ?? [];
    bucket.push(file);
    groups.set(top, bucket);
  }
  return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b));
}

export default function FactoryDefinition() {
  const { uid } = useParams();
  const factory = useFactory(uid);
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [draft, setDraft] = useState<DefinitionFile[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [plainText, setPlainText] = useState(false);
  const [issues, setIssues] = useState<ValidationIssue[]>([]);
  const [validNote, setValidNote] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [newPath, setNewPath] = useState('');
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);

  const definition = useQuery({
    queryKey: qk.resource(uid ?? '', 'definition'),
    queryFn: () =>
      api<{ files: DefinitionFile[]; check: ConfigCheck | null }>(
        `/api/app/factories/${uid}/definition`,
      ),
    enabled: Boolean(uid),
  });

  const files = draft ?? definition.data?.files ?? [];
  const currentPath = selected ?? files[0]?.path ?? null;
  const currentFile = files.find((file) => file.path === currentPath) ?? null;
  const canEdit = atLeast(factory.data?.role ?? 'VIEWER', 'EDITOR');

  const setContent = (path: string, content: string) => {
    const base = draft ?? definition.data?.files ?? [];
    setDraft(base.map((file) => (file.path === path ? { ...file, content } : file)));
  };

  const validate = useMutation({
    mutationFn: () =>
      api<{ valid: boolean; issues: ValidationIssue[]; resources: Record<string, number> | null }>(
        `/api/app/factories/${uid}/definition/validate`,
        { method: 'POST', body: JSON.stringify({ files }) },
      ),
    onSuccess: (data) => {
      setIssues(data.issues);
      if (data.valid && data.resources) {
        const counts = Object.entries(data.resources)
          .map(([key, value]) => `${value} ${key}`)
          .join(', ');
        setValidNote(`Definition is valid. ${counts}`);
      } else {
        setValidNote(null);
      }
    },
  });

  const apply = useMutation({
    mutationFn: () =>
      api<{ applied: boolean; files: DefinitionFile[] }>(`/api/app/factories/${uid}/definition`, {
        method: 'PUT',
        body: JSON.stringify({ files }),
      }),
    onSuccess: (data) => {
      setDraft(data.files);
      setIssues([]);
      setValidNote(null);
      invalidateFactory(queryClient, uid!);
      toast('Definition applied');
    },
    onError: (error) => {
      if (error instanceof ApiError && error.status === 422) {
        const details = error.details as { issues?: ValidationIssue[] } | undefined;
        setIssues(details?.issues ?? []);
        setValidNote(null);
      }
    },
  });

  const reset = () => {
    setDraft(null);
    setIssues([]);
    setValidNote(null);
  };

  const download = () => {
    const blob = new Blob([JSON.stringify({ files }, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${uid}-factory-files.json`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const addFile = () => {
    const error = pathInvalid(newPath, files.map((file) => file.path));
    if (error) return;
    const path = newPath.trim();
    setDraft([...(draft ?? definition.data?.files ?? []), { path, content: '' }]);
    setSelected(path);
    setNewPath('');
    setAddOpen(false);
  };

  const deleteFile = (path: string) => {
    setDraft((draft ?? definition.data?.files ?? []).filter((file) => file.path !== path));
    if (selected === path) setSelected(null);
    setPendingDelete(null);
  };

  if (factory.isError && isUnauthorized(factory.error)) {
    return <Navigate to="/login" replace />;
  }

  const addError = addOpen ? pathInvalid(newPath, files.map((file) => file.path)) : null;

  return (
    <AppShell>
      <main className="mx-auto max-w-6xl p-6 sm:p-8">
        <h1 className="text-3xl font-semibold tracking-tight">Definition</h1>
        <p className="mt-1 text-sm text-[var(--muted)]">
          Managed files are regenerated from the database when configuration changes. Automations,
          webhooks, scorers, and benchmarks are preserved for later phases.
        </p>

        {definition.isLoading && (
          <div className="mt-6">
            <Skeleton height={480} />
          </div>
        )}
        {definition.isError && !isUnauthorized(definition.error) && (
          <p className="mt-6 text-sm text-[var(--danger)]">
            {definition.error instanceof ApiError ? definition.error.message : 'Could not load the definition.'}
          </p>
        )}

        {definition.data && (
          <div className="mt-6 grid gap-4 lg:grid-cols-[240px_1fr]">
            <aside className="rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-3">
              {groupFiles(files).map(([group, groupFiles]) => (
                <div key={group || '.'} className="mb-3 last:mb-0">
                  <p className="mono px-2 text-[10px] uppercase tracking-[0.12em] text-[var(--muted)]">
                    {group || 'root'}
                  </p>
                  <ul className="mt-1">
                    {groupFiles.map((file) => (
                      <li key={file.path}>
                        <button
                          type="button"
                          onClick={() => setSelected(file.path)}
                          className={`w-full truncate rounded-lg px-2 py-1 text-left text-sm ${
                            file.path === currentPath
                              ? 'bg-[var(--canvas)] font-medium'
                              : 'text-[var(--muted)] hover:bg-[var(--canvas)]'
                          }`}
                        >
                          {file.path}
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
              {canEdit && (
                <div className="mt-2 flex gap-2 border-t border-[var(--hairline)] pt-3">
                  <Button variant="secondary" size="sm" onClick={() => setAddOpen(true)}>
                    <Plus size={14} aria-hidden="true" /> Add file
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={!currentPath || currentPath === 'factory.yaml'}
                    onClick={() => currentPath && setPendingDelete(currentPath)}
                  >
                    <Trash2 size={14} aria-hidden="true" /> Delete file
                  </Button>
                </div>
              )}
            </aside>

            <section className="rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-4">
              <div className="flex flex-wrap items-center gap-3">
                <span className="mono text-sm">{currentPath ?? 'No file selected'}</span>
                <label className="ml-auto flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={plainText}
                    onChange={(event) => setPlainText(event.target.checked)}
                  />
                  Plain text
                </label>
                <Button variant="secondary" size="sm" onClick={() => validate.mutate()}>
                  Validate
                </Button>
                {canEdit && (
                  <Button variant="primary" size="sm" onClick={() => apply.mutate()}>
                    Apply definition
                  </Button>
                )}
                <Button variant="secondary" size="sm" onClick={reset}>
                  Reset
                </Button>
                <Button variant="secondary" size="sm" onClick={download}>
                  <Download size={14} aria-hidden="true" /> Download
                </Button>
              </div>

              {validNote && <p className="mt-3 text-sm text-[var(--success)]">{validNote}</p>}
              {issues.length > 0 && (
                <div
                  role="alert"
                  className="mt-3 rounded-lg bg-[var(--danger-bg)] px-3 py-2 text-sm text-[var(--danger)]"
                >
                  The definition tree is invalid.
                  <ul className="mt-1 grid gap-1">
                    {issues.map((issue, index) => (
                      <li key={index}>
                        <button
                          type="button"
                          className="mono text-left underline"
                          onClick={() => setSelected(issue.path)}
                        >
                          {issue.path}
                          {issue.line ? `:${issue.line}` : ''}
                          {issue.column ? `:${issue.column}` : ''} — {issue.message}
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="mt-3">
                {currentFile ? (
                  plainText ? (
                    <textarea
                      aria-label="File content"
                      rows={20}
                      className={`${inputClass} mono`}
                      value={currentFile.content}
                      readOnly={!canEdit}
                      onChange={(event) => setContent(currentFile.path, event.target.value)}
                    />
                  ) : (
                    <DefinitionEditor
                      path={currentFile.path}
                      value={currentFile.content}
                      readOnly={!canEdit}
                      onChange={(value) => setContent(currentFile.path, value)}
                    />
                  )
                ) : (
                  <p className="text-sm text-[var(--muted)]">
                    <FileCode size={14} className="mr-1 inline" aria-hidden="true" />
                    Select a file to edit.
                  </p>
                )}
              </div>
            </section>
          </div>
        )}

        <Dialog open={addOpen} onOpenChange={setAddOpen}>
          <DialogContent title="Add file" width="max-w-md">
            <form
              className="grid gap-4"
              onSubmit={(event) => {
                event.preventDefault();
                addFile();
              }}
            >
              <FormField label="Path" htmlFor="definition-new-path" hint="Relative path, e.g. agents/foreman/agent.md.">
                <input
                  id="definition-new-path"
                  className={`${inputClass} mono`}
                  value={newPath}
                  onChange={(event) => setNewPath(event.target.value)}
                />
              </FormField>
              {addError && <p className="text-sm text-[var(--danger)]">{addError}</p>}
              <div className="flex justify-end gap-2">
                <Button type="button" variant="secondary" onClick={() => setAddOpen(false)}>
                  Cancel
                </Button>
                <Button type="submit" variant="primary" disabled={Boolean(addError)}>
                  Add file
                </Button>
              </div>
            </form>
          </DialogContent>
        </Dialog>

        <ConfirmDialog
          open={Boolean(pendingDelete)}
          onOpenChange={(open) => !open && setPendingDelete(null)}
          title="Delete file"
          description={`This removes ${pendingDelete ?? ''} from the definition.`}
          confirmLabel="Delete file"
          tone="danger"
          onConfirm={() => pendingDelete && deleteFile(pendingDelete)}
        />
      </main>
    </AppShell>
  );
}
