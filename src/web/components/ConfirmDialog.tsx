import { useRef } from 'react';
import Button from './ui/Button';
import { Dialog, DialogContent } from './ui/Dialog';

/**
 * A confirmation gate for destructive actions.
 *
 * Destructive dialogs put initial focus on Cancel so a stray Enter cannot
 * trigger the irreversible button.
 */
export default function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  tone = 'default',
  onConfirm,
  pending = false,
  error,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  confirmLabel: string;
  tone?: 'danger' | 'default';
  onConfirm: () => void;
  pending?: boolean;
  error?: string | null;
}) {
  const cancelRef = useRef<HTMLButtonElement>(null);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={title}
        description={description}
        onOpenAutoFocus={
          tone === 'danger'
            ? (event) => {
                event.preventDefault();
                cancelRef.current?.focus();
              }
            : undefined
        }
        footer={
          <>
            <Button
              ref={cancelRef}
              variant="secondary"
              onClick={() => onOpenChange(false)}
              disabled={pending}
            >
              Cancel
            </Button>
            <Button
              variant={tone === 'danger' ? 'danger' : 'primary'}
              onClick={onConfirm}
              disabled={pending}
            >
              {confirmLabel}
            </Button>
          </>
        }
      >
        {error && (
          <p role="alert" className="text-sm text-[var(--danger)]">
            {error}
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}
