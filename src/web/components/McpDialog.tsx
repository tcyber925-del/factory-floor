import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { ApiError, api } from '../lib/api';
import { invalidateFactory } from '../lib/queries';
import type { McpServer } from '../lib/types';
import Button from './ui/Button';
import { Dialog, DialogContent } from './ui/Dialog';
import { FormField, inputClass } from './ui/Field';
import { useToast } from './ui/Toast';

const TRANSPORTS = ['WARP', 'STDIO', 'HTTP'] as const;
type Transport = (typeof TRANSPORTS)[number];

interface McpDraft {
  name: string;
  transport: Transport;
  warpId: string;
  command: string;
  args: string;
  url: string;
  headers: Array<{ name: string; value: string }>;
  enabled: boolean;
}

const EMPTY: McpDraft = {
  name: '',
  transport: 'STDIO',
  warpId: '',
  command: '',
  args: '',
  url: '',
  headers: [],
  enabled: true,
};

function draftFrom(server: McpServer): McpDraft {
  return {
    name: server.name,
    transport: server.transport,
    warpId: server.warpId ?? '',
    command: server.command ?? '',
    args: server.args.join('\n'),
    url: server.url ?? '',
    headers: Object.entries(server.headers).map(([name, value]) => ({ name, value })),
    enabled: server.enabled,
  };
}

export default function McpDialog({
  uid,
  open,
  onOpenChange,
  server,
}: {
  uid: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  server?: McpServer;
}) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [draft, setDraft] = useState<McpDraft>(EMPTY);

  useEffect(() => {
    if (open) setDraft(server ? draftFrom(server) : EMPTY);
  }, [open, server]);

  const update = <K extends keyof McpDraft>(key: K, value: McpDraft[K]) =>
    setDraft((current) => ({ ...current, [key]: value }));

  const mutation = useMutation({
    mutationFn: () => {
      const headers = Object.fromEntries(
        draft.headers.filter((row) => row.name.trim()).map((row) => [row.name.trim(), row.value]),
      );
      const payload = {
        name: draft.name.trim(),
        transport: draft.transport,
        warpId: draft.transport === 'WARP' ? draft.warpId.trim() || undefined : undefined,
        command: draft.transport === 'STDIO' ? draft.command.trim() || undefined : undefined,
        args: draft.transport === 'STDIO' ? draft.args.split('\n').map((line) => line.trim()).filter(Boolean) : [],
        url: draft.transport === 'HTTP' ? draft.url.trim() || undefined : undefined,
        headers: draft.transport === 'HTTP' ? headers : {},
        enabled: draft.enabled,
      };
      if (server) {
        return api<{ mcpServer: McpServer }>(
          `/api/app/factories/${uid}/mcp-servers/${server.id}`,
          { method: 'PATCH', body: JSON.stringify(payload) },
        );
      }
      return api<{ mcpServer: McpServer }>(`/api/app/factories/${uid}/mcp-servers`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    },
    onSuccess: () => {
      invalidateFactory(queryClient, uid);
      toast(server ? 'MCP server updated' : 'MCP server created');
      onOpenChange(false);
    },
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={server ? 'Edit MCP server' : 'Add MCP server'} width="max-w-2xl">
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (draft.name.trim()) mutation.mutate();
          }}
        >
          <FormField label="Name" htmlFor="mcp-name" hint="Lowercase letters, digits, and hyphens.">
            <input
              id="mcp-name"
              className={inputClass}
              value={draft.name}
              onChange={(event) => update('name', event.target.value)}
            />
          </FormField>
          <FormField label="Transport" htmlFor="mcp-transport">
            <select
              id="mcp-transport"
              className={inputClass}
              value={draft.transport}
              onChange={(event) => update('transport', event.target.value as Transport)}
            >
              {TRANSPORTS.map((transport) => (
                <option key={transport} value={transport}>
                  {transport}
                </option>
              ))}
            </select>
          </FormField>
          {draft.transport === 'WARP' && (
            <FormField label="Warp ID" htmlFor="mcp-warp-id">
              <input
                id="mcp-warp-id"
                className={inputClass}
                value={draft.warpId}
                onChange={(event) => update('warpId', event.target.value)}
              />
            </FormField>
          )}
          {draft.transport === 'STDIO' && (
            <>
              <FormField label="Command" htmlFor="mcp-command">
                <input
                  id="mcp-command"
                  className={`${inputClass} mono`}
                  value={draft.command}
                  onChange={(event) => update('command', event.target.value)}
                />
              </FormField>
              <FormField label="Arguments" htmlFor="mcp-args" hint="One argument per line.">
                <textarea
                  id="mcp-args"
                  rows={3}
                  className={`${inputClass} mono`}
                  value={draft.args}
                  onChange={(event) => update('args', event.target.value)}
                />
              </FormField>
            </>
          )}
          {draft.transport === 'HTTP' && (
            <>
              <FormField label="URL" htmlFor="mcp-url">
                <input
                  id="mcp-url"
                  className={`${inputClass} mono`}
                  value={draft.url}
                  onChange={(event) => update('url', event.target.value)}
                />
              </FormField>
              <p className="rounded-lg bg-[var(--amber-bg)] px-3 py-2 text-xs text-[var(--amber)]">
                Remote MCP servers can reach internal networks. Only connect servers you trust.
              </p>
              <div className="grid gap-2">
                {draft.headers.map((row, index) => (
                  <div key={index} className="flex items-end gap-2">
                    <FormField label={`Header name ${index + 1}`} htmlFor={`mcp-header-name-${index}`}>
                      <input
                        id={`mcp-header-name-${index}`}
                        className={inputClass}
                        value={row.name}
                        onChange={(event) =>
                          update(
                            'headers',
                            draft.headers.map((entry, position) =>
                              position === index ? { ...entry, name: event.target.value } : entry,
                            ),
                          )
                        }
                      />
                    </FormField>
                    <FormField label={`Header value ${index + 1}`} htmlFor={`mcp-header-value-${index}`}>
                      <input
                        id={`mcp-header-value-${index}`}
                        className={inputClass}
                        value={row.value}
                        onChange={(event) =>
                          update(
                            'headers',
                            draft.headers.map((entry, position) =>
                              position === index ? { ...entry, value: event.target.value } : entry,
                            ),
                          )
                        }
                      />
                    </FormField>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => update('headers', draft.headers.filter((_, position) => position !== index))}
                    >
                      Remove header {index + 1}
                    </Button>
                  </div>
                ))}
                <div>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => update('headers', [...draft.headers, { name: '', value: '' }])}
                  >
                    Add header
                  </Button>
                </div>
              </div>
            </>
          )}
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={draft.enabled}
              onChange={(event) => update('enabled', event.target.checked)}
            />
            Enabled
          </label>
          {mutation.isError && (
            <p className="text-sm text-[var(--danger)]">
              {mutation.error instanceof ApiError ? mutation.error.message : 'Could not save the MCP server.'}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={!draft.name.trim() || mutation.isPending}>
              {server ? 'Save MCP server' : 'Create MCP server'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
