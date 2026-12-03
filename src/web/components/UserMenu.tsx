import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, LogOut } from 'lucide-react';
import { ApiError, api, roleLabel, type User } from '../lib/api';
import { demoUsers } from '../lib/demo-users';
import { useToast } from './ui/Toast';

export default function UserMenu({
  user,
  role,
  onLogout,
}: {
  user: User;
  role: string;
  onLogout: () => void;
}) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const switchUser = useMutation({
    mutationFn: (email: string) =>
      api<{ user: User }>('/api/app/switch-user', {
        method: 'POST',
        body: JSON.stringify({ email }),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries();
    },
    onError: (error) => {
      toast(error instanceof ApiError ? error.message : 'Something went wrong', 'error');
    },
  });

  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          aria-label={`Account menu for ${user.name} ${roleLabel(role)}`}
          className="flex items-center gap-2 rounded-lg border border-[var(--hairline)] px-2.5 py-1.5 text-sm hover:bg-[var(--canvas)]"
        >
          <span className="hidden sm:inline">{user.name}</span>{' '}
          <span className="mono rounded-full border border-[var(--hairline)] px-2 py-0.5 text-[10px] uppercase tracking-[0.12em] text-[var(--muted)]">
            {roleLabel(role)}
          </span>
          <ChevronDown size={14} />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={6}
          className="z-50 min-w-[220px] rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-1 shadow-lg"
        >
          <DropdownMenu.Label className="mono px-3 py-2 text-[10px] uppercase tracking-[0.15em] text-[var(--muted)]">
            Switch demo user
          </DropdownMenu.Label>
          {demoUsers.map((candidate) => (
            <DropdownMenu.Item
              key={candidate.email}
              onSelect={() => switchUser.mutate(candidate.email)}
              className="cursor-pointer rounded-lg px-3 py-2 text-sm outline-none data-[highlighted]:bg-[var(--canvas)]"
            >
              Switch to {candidate.name}
            </DropdownMenu.Item>
          ))}
          <DropdownMenu.Separator className="my-1 h-px bg-[var(--hairline)]" />
          <DropdownMenu.Item
            onSelect={onLogout}
            className="flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-sm outline-none data-[highlighted]:bg-[var(--canvas)]"
          >
            <LogOut size={14} /> Log out
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
