import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Plug, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Navigate, useParams } from 'react-router-dom';
import AppShell from '../components/AppShell';
import ConfirmDialog from '../components/ConfirmDialog';
import McpDialog from '../components/McpDialog';
import Badge from '../components/ui/Badge';
import Button from '../components/ui/Button';
import EmptyState from '../components/ui/EmptyState';
import Skeleton from '../components/ui/Skeleton';
import { useToast } from '../components/ui/Toast';
import { ApiError, api, isUnauthorized } from '../lib/api';
import { atLeast } from '../lib/permissions';
import { invalidateFactory, useFactory, useFactoryResource } from '../lib/queries';
import type { McpServer } from '../lib/types';

function target(server: McpServer): string {
  if (server.transport === 'WARP') return `Warp app: ${server.warpId ?? '—'}`;
  if (server.transport === 'STDIO') return [server.command, ...server.args].filter(Boolean).join(' ');
  return server.url ?? '—';
}

export default function FactoryMcp() {
  const { uid } = useParams();
  const factory = useFactory(uid);
  const servers = useFactoryResource<McpServer>(uid, 'mcp-servers');
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<McpServer | undefined>(undefined);
  const [pendingDelete, setPendingDelete] = useState<McpServer | null>(null);

  const remove = useMutation({
    mutationFn: (server: McpServer) =>
      api<{ ok: boolean }>(`/api/app/factories/${uid}/mcp-servers/${server.id}`, {
        method: 'DELETE',
      }),
    onSuccess: () => {
      invalidateFactory(queryClient, uid!);
      setPendingDelete(null);
      toast('MCP server deleted');
    },
  });

  if (factory.isError && isUnauthorized(factory.error)) {
    return <Navigate to="/login" replace />;
  }

  const canEdit = atLeast(factory.data?.role ?? 'VIEWER', 'EDITOR');
  const list = servers.data?.mcpServers ?? [];

  return (
    <AppShell>
      <main className="mx-auto max-w-5xl p-6 sm:p-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-3xl font-semibold tracking-tight">MCP</h1>
            <p className="mt-1 text-sm text-[var(--muted)]">
              MCP servers agents can call as tools.
            </p>
          </div>
          {canEdit && list.length > 0 && (
            <Button
              variant="primary"
              onClick={() => {
                setEditing(undefined);
                setDialogOpen(true);
              }}
            >
              <Plus size={16} aria-hidden="true" /> Add MCP server
            </Button>
          )}
        </div>

        {servers.isLoading && (
          <div className="mt-6 grid gap-3">
            <Skeleton height={96} />
            <Skeleton height={96} />
          </div>
        )}
        {servers.isError && !isUnauthorized(servers.error) && (
          <p className="mt-6 text-sm text-[var(--danger)]">
            {servers.error instanceof ApiError ? servers.error.message : 'Could not load MCP servers.'}
          </p>
        )}

        {servers.data && list.length === 0 && (
          <div className="mt-6">
            <EmptyState
              icon={Plug}
              title="No MCP servers yet."
              description="Connect a local or remote MCP server for agents to use."
              action={
                canEdit ? (
                  <Button
                    variant="primary"
                    onClick={() => {
                      setEditing(undefined);
                      setDialogOpen(true);
                    }}
                  >
                    <Plus size={16} aria-hidden="true" /> Add MCP server
                  </Button>
                ) : undefined
              }
            />
          </div>
        )}

        {list.length > 0 && (
          <ul className="mt-6 grid gap-3 lg:grid-cols-2">
            {list.map((server) => (
              <li
                key={server.id}
                className="rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-5"
              >
                <div className="flex items-start justify-between gap-3">
                  <p className="mono font-medium">{server.name}</p>
                  <div className="flex gap-1">
                    <Badge>{server.transport}</Badge>
                    {!server.enabled && <Badge>Disabled</Badge>}
                  </div>
                </div>
                <p className="mono mt-2 break-all text-xs text-[var(--muted)]">{target(server)}</p>
                {canEdit && (
                  <div className="mt-4 flex gap-2">
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        setEditing(server);
                        setDialogOpen(true);
                      }}
                    >
                      Edit {server.name}
                    </Button>
                    <Button variant="danger" size="sm" onClick={() => setPendingDelete(server)}>
                      <Trash2 size={14} aria-hidden="true" /> Delete {server.name}
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}

        <McpDialog uid={uid!} open={dialogOpen} onOpenChange={setDialogOpen} server={editing} />
        <ConfirmDialog
          open={Boolean(pendingDelete)}
          onOpenChange={(open) => !open && setPendingDelete(null)}
          title="Delete MCP server"
          description={`This permanently deletes the ${pendingDelete?.name ?? ''} MCP server.`}
          confirmLabel="Delete MCP server"
          tone="danger"
          pending={remove.isPending}
          onConfirm={() => pendingDelete && remove.mutate(pendingDelete)}
        />
      </main>
    </AppShell>
  );
}
