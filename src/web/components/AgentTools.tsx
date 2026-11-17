import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { invalidateFactory, qk } from '../lib/queries';
import type { McpServer, SecretSummary } from '../lib/types';
import Button from './ui/Button';
import { useToast } from './ui/Toast';

export default function AgentTools({
  factoryUid,
  agentId,
  canEdit,
}: {
  factoryUid: string;
  agentId: string;
  canEdit: boolean;
}) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [secretIds, setSecretIds] = useState<string[] | null>(null);
  const [mcpServerIds, setMcpServerIds] = useState<string[] | null>(null);

  const attachedSecrets = useQuery({
    queryKey: qk.resource(factoryUid, `agents/${agentId}/secrets`),
    queryFn: () =>
      api<{ secrets: SecretSummary[] }>(
        `/api/app/factories/${factoryUid}/agents/${agentId}/secrets`,
      ),
  });
  const attachedServers = useQuery({
    queryKey: qk.resource(factoryUid, `agents/${agentId}/mcp-servers`),
    queryFn: () =>
      api<{ mcpServers: McpServer[] }>(
        `/api/app/factories/${factoryUid}/agents/${agentId}/mcp-servers`,
      ),
  });
  const availableSecrets = useQuery({
    queryKey: qk.resource(factoryUid, 'secrets'),
    queryFn: () => api<{ secrets: SecretSummary[] }>(`/api/app/factories/${factoryUid}/secrets`),
    enabled: canEdit,
  });
  const availableServers = useQuery({
    queryKey: qk.resource(factoryUid, 'mcp-servers'),
    queryFn: () => api<{ mcpServers: McpServer[] }>(`/api/app/factories/${factoryUid}/mcp-servers`),
    enabled: canEdit,
  });

  const currentSecretIds =
    secretIds ?? (attachedSecrets.data?.secrets ?? []).map((secret) => secret.id);
  const currentServerIds =
    mcpServerIds ?? (attachedServers.data?.mcpServers ?? []).map((server) => server.id);

  const toggle = (list: string[], id: string, checked: boolean) =>
    checked ? [...list, id] : list.filter((entry) => entry !== id);

  const save = useMutation({
    mutationFn: async () => {
      await api(`/api/app/factories/${factoryUid}/agents/${agentId}/secrets`, {
        method: 'PUT',
        body: JSON.stringify({ secretIds: currentSecretIds }),
      });
      await api(`/api/app/factories/${factoryUid}/agents/${agentId}/mcp-servers`, {
        method: 'PUT',
        body: JSON.stringify({ mcpServerIds: currentServerIds }),
      });
    },
    onSuccess: () => {
      invalidateFactory(queryClient, factoryUid);
      toast('Tools updated');
    },
  });

  const secretList = availableSecrets.data?.secrets ?? attachedSecrets.data?.secrets ?? [];
  const serverList = availableServers.data?.mcpServers ?? attachedServers.data?.mcpServers ?? [];

  return (
    <div className="grid gap-8">
      <section>
        <h2 className="text-lg font-semibold tracking-tight">Secrets</h2>
        <p className="mt-1 text-sm text-[var(--muted)]">
          Secret values are managed on the{' '}
          <Link to={`/factories/${factoryUid}/secrets`} className="text-[var(--accent)]">
            Secrets page
          </Link>
          .
        </p>
        {canEdit ? (
          <ul className="mt-3 grid gap-2">
            {secretList.map((secret) => (
              <li key={secret.id} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  aria-label={`Attach ${secret.name}`}
                  checked={currentSecretIds.includes(secret.id)}
                  onChange={(event) =>
                    setSecretIds(toggle(currentSecretIds, secret.id, event.target.checked))
                  }
                />
                <span className="mono">{secret.name}</span>
              </li>
            ))}
            {secretList.length === 0 && (
              <li className="text-sm text-[var(--muted)]">No secrets are available.</li>
            )}
          </ul>
        ) : (
          <ul className="mt-3 flex flex-wrap gap-2">
            {(attachedSecrets.data?.secrets ?? []).map((secret) => (
              <li
                key={secret.id}
                className="mono rounded-full border border-[var(--hairline)] px-2 py-0.5 text-xs"
              >
                {secret.name}
              </li>
            ))}
            {(attachedSecrets.data?.secrets ?? []).length === 0 && (
              <li className="text-sm text-[var(--muted)]">No secrets attached.</li>
            )}
          </ul>
        )}
      </section>

      <section>
        <h2 className="text-lg font-semibold tracking-tight">MCP servers</h2>
        {canEdit ? (
          <ul className="mt-3 grid gap-2">
            {serverList.map((server) => (
              <li key={server.id} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  aria-label={`Attach ${server.name}`}
                  checked={currentServerIds.includes(server.id)}
                  onChange={(event) =>
                    setMcpServerIds(toggle(currentServerIds, server.id, event.target.checked))
                  }
                />
                <span className="mono">{server.name}</span>
              </li>
            ))}
            {serverList.length === 0 && (
              <li className="text-sm text-[var(--muted)]">No MCP servers are available.</li>
            )}
          </ul>
        ) : (
          <ul className="mt-3 flex flex-wrap gap-2">
            {(attachedServers.data?.mcpServers ?? []).map((server) => (
              <li
                key={server.id}
                className="mono rounded-full border border-[var(--hairline)] px-2 py-0.5 text-xs"
              >
                {server.name}
              </li>
            ))}
            {(attachedServers.data?.mcpServers ?? []).length === 0 && (
              <li className="text-sm text-[var(--muted)]">No MCP servers attached.</li>
            )}
          </ul>
        )}
      </section>

      {canEdit && (
        <div>
          <Button variant="primary" onClick={() => save.mutate()} disabled={save.isPending}>
            Save tools
          </Button>
        </div>
      )}
    </div>
  );
}
