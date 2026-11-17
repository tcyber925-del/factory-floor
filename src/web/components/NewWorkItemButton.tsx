import { useComposer } from './AppShell';
import Button from './ui/Button';

/**
 * Opens the shared new-work-item composer.
 *
 * It must live inside the AppShell subtree because the composer context is
 * provided there, so pages render this button instead of calling the hook
 * themselves.
 */
export default function NewWorkItemButton({ label = 'New work item' }: { label?: string }) {
  const { open } = useComposer();
  return (
    <Button variant="primary" onClick={open}>
      {label}
    </Button>
  );
}
