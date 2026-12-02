import type { DefinitionFile } from './types';

/**
 * The apply route's transport limits. `factory validate` and the MCP validator
 * must reject with the same limits, otherwise a tree that validates locally can
 * still fail `import` with a 400 or 413.
 */
export const MAX_DEFINITION_PATH_LENGTH = 512;
export const MAX_DEFINITION_CONTENT_LENGTH = 200_000;
export const MAX_DEFINITION_TOTAL_BYTES = 2_000_000;

export interface DefinitionLimitIssue {
  path: string;
  message: string;
  /** The status the apply route uses: 400 for a per-file limit, 413 for the tree. */
  status: 400 | 413;
}

export function definitionLimitIssues(
  files: ReadonlyArray<Pick<DefinitionFile, 'path' | 'content'>>,
): DefinitionLimitIssue[] {
  const issues: DefinitionLimitIssue[] = [];
  let totalBytes = 0;
  for (const file of files) {
    if (file.path.length > MAX_DEFINITION_PATH_LENGTH) {
      issues.push({
        path: file.path,
        message: `Definition path exceeds ${MAX_DEFINITION_PATH_LENGTH} characters`,
        status: 400,
      });
    }
    if (file.content.length > MAX_DEFINITION_CONTENT_LENGTH) {
      issues.push({
        path: file.path,
        message: `Definition file content exceeds ${MAX_DEFINITION_CONTENT_LENGTH} characters`,
        status: 400,
      });
    }
    totalBytes += Buffer.byteLength(file.content, 'utf8');
  }
  if (totalBytes > MAX_DEFINITION_TOTAL_BYTES) {
    issues.push({
      path: '(definition tree)',
      message: `Definition tree is too large: ${totalBytes} bytes exceeds ${MAX_DEFINITION_TOTAL_BYTES}`,
      status: 413,
    });
  }
  return issues;
}
