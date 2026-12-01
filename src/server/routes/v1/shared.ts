/**
 * Helpers shared by the v1 route modules that are not part of the list
 * envelope in `envelope.ts`.
 */

/**
 * The default title for a work item created from a prompt: its first line,
 * trimmed and capped at 200 characters. A blank prompt yields a blank title
 * rather than throwing; every caller validates `prompt` before reaching here.
 */
export function deriveTitle(prompt: string): string {
  const firstLine = prompt.split('\n')[0]?.trim() ?? '';
  return (firstLine || prompt.trim()).slice(0, 200);
}
