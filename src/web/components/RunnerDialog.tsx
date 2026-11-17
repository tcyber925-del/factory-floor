import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { ApiError, api } from '../lib/api';
import { invalidateFactory } from '../lib/queries';
import type { Runner } from '../lib/types';
import Button from './ui/Button';
import { Dialog, DialogContent } from './ui/Dialog';
import { FormField, inputClass } from './ui/Field';
import { useToast } from './ui/Toast';

type Os = 'linux' | 'macos' | 'windows';

const ARCH_BY_OS: Record<Os, string[]> = {
  linux: ['x86_64', 'aarch64'],
  macos: ['aarch64'],
  windows: ['x86_64'],
};

const MACOS_VERSIONS = ['14', '15', '26', '27'];

interface RunnerDraft {
  name: string;
  description: string;
  os: Os;
  arch: string;
  vcpus: string;
  memoryGb: string;
  dockerImage: string;
  macosVersion: string;
  setupCommands: string;
  enabled: boolean;
}

const EMPTY: RunnerDraft = {
  name: '',
  description: '',
  os: 'linux',
  arch: 'x86_64',
  vcpus: '2',
  memoryGb: '4',
  dockerImage: '',
  macosVersion: '14',
  setupCommands: '',
  enabled: true,
};

function draftFrom(runner: Runner): RunnerDraft {
  return {
    name: runner.name,
    description: runner.description,
    os: runner.os,
    arch: runner.arch,
    vcpus: String(runner.vcpus),
    memoryGb: String(runner.memoryGb),
    dockerImage: runner.dockerImage ?? '',
    macosVersion: runner.macosVersion ?? '14',
    setupCommands: runner.setupCommands.join('\n'),
    enabled: runner.enabled,
  };
}

export default function RunnerDialog({
  uid,
  open,
  onOpenChange,
  runner,
}: {
  uid: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  runner?: Runner;
}) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [draft, setDraft] = useState<RunnerDraft>(EMPTY);

  useEffect(() => {
    if (open) setDraft(runner ? draftFrom(runner) : EMPTY);
  }, [open, runner]);

  const update = <K extends keyof RunnerDraft>(key: K, value: RunnerDraft[K]) =>
    setDraft((current) => ({ ...current, [key]: value }));

  const setOs = (os: Os) => {
    setDraft((current) => ({
      ...current,
      os,
      arch: ARCH_BY_OS[os].includes(current.arch) ? current.arch : ARCH_BY_OS[os][0]!,
    }));
  };

  const mutation = useMutation({
    mutationFn: () => {
      const setupCommands = draft.setupCommands
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean);
      const payload = {
        name: draft.name.trim(),
        description: draft.description.trim() || undefined,
        os: draft.os,
        arch: draft.arch,
        vcpus: Number(draft.vcpus),
        memoryGb: Number(draft.memoryGb),
        dockerImage: draft.os === 'linux' ? draft.dockerImage.trim() || undefined : undefined,
        macosVersion: draft.os === 'macos' ? draft.macosVersion : undefined,
        setupCommands,
        enabled: draft.enabled,
      };
      if (runner) {
        return api<{ runner: Runner }>(`/api/app/factories/${uid}/runners/${runner.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
      }
      return api<{ runner: Runner }>(`/api/app/factories/${uid}/runners`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    },
    onSuccess: () => {
      invalidateFactory(queryClient, uid);
      toast(runner ? 'Runner updated' : 'Runner created');
      onOpenChange(false);
    },
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={runner ? 'Edit runner' : 'Add runner'} width="max-w-2xl">
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (draft.name.trim()) mutation.mutate();
          }}
        >
          <FormField label="Name" htmlFor="runner-name">
            <input
              id="runner-name"
              className={inputClass}
              value={draft.name}
              readOnly={Boolean(runner)}
              onChange={(event) => update('name', event.target.value)}
            />
          </FormField>
          <FormField label="Description" htmlFor="runner-description">
            <input
              id="runner-description"
              className={inputClass}
              value={draft.description}
              onChange={(event) => update('description', event.target.value)}
            />
          </FormField>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="Operating system" htmlFor="runner-os">
              <select
                id="runner-os"
                className={inputClass}
                value={draft.os}
                onChange={(event) => setOs(event.target.value as Os)}
              >
                <option value="linux">linux</option>
                <option value="macos">macos</option>
                <option value="windows">windows</option>
              </select>
            </FormField>
            <FormField label="Architecture" htmlFor="runner-arch">
              <select
                id="runner-arch"
                className={inputClass}
                value={draft.arch}
                onChange={(event) => update('arch', event.target.value)}
              >
                {ARCH_BY_OS[draft.os].map((arch) => (
                  <option key={arch} value={arch}>
                    {arch}
                  </option>
                ))}
              </select>
            </FormField>
            <FormField label="vCPUs" htmlFor="runner-vcpus">
              <input
                id="runner-vcpus"
                type="number"
                min={1}
                max={64}
                className={inputClass}
                value={draft.vcpus}
                onChange={(event) => update('vcpus', event.target.value)}
              />
            </FormField>
            <FormField label="Memory (GB)" htmlFor="runner-memory">
              <input
                id="runner-memory"
                type="number"
                min={1}
                max={256}
                className={inputClass}
                value={draft.memoryGb}
                onChange={(event) => update('memoryGb', event.target.value)}
              />
            </FormField>
          </div>

          {draft.os === 'linux' && (
            <FormField label="Docker image" htmlFor="runner-docker-image">
              <input
                id="runner-docker-image"
                className={inputClass}
                value={draft.dockerImage}
                onChange={(event) => update('dockerImage', event.target.value)}
              />
            </FormField>
          )}
          {draft.os === 'macos' && (
            <FormField label="macOS version" htmlFor="runner-macos-version">
              <select
                id="runner-macos-version"
                className={inputClass}
                value={draft.macosVersion}
                onChange={(event) => update('macosVersion', event.target.value)}
              >
                {MACOS_VERSIONS.map((version) => (
                  <option key={version} value={version}>
                    {version}
                  </option>
                ))}
              </select>
            </FormField>
          )}

          <FormField label="Setup commands" htmlFor="runner-setup" hint="One command per line.">
            <textarea
              id="runner-setup"
              rows={4}
              className={inputClass}
              value={draft.setupCommands}
              onChange={(event) => update('setupCommands', event.target.value)}
            />
          </FormField>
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
              {mutation.error instanceof ApiError ? mutation.error.message : 'Something went wrong'}
            </p>
          )}
          <div className="flex justify-end">
            <Button type="submit" variant="primary" disabled={mutation.isPending || !draft.name.trim()}>
              {runner ? 'Save runner' : 'Create runner'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
