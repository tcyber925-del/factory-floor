export * from './types';
export { definitionDocuments, schemaDocumentJson, validateDocument } from './schema';
export { isDefinitionPath, parseDefinitionTree } from './parse';
export {
  definitionLimitIssues,
  MAX_DEFINITION_CONTENT_LENGTH,
  MAX_DEFINITION_PATH_LENGTH,
  MAX_DEFINITION_TOTAL_BYTES,
  type DefinitionLimitIssue,
} from './limits';
export { buildDefinitionFiles, isManagedPath, officialHarness, treeDigest } from './build';
export {
  applyDefinition,
  applyDefinitionTx,
  exportDefinition,
  syncFactoryFiles,
  type ApplyDefinitionInput,
  type ApplyDefinitionResult,
} from './apply';
export { writeDefinitionMirror } from './mirror';

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { DefinitionFile } from './types';

export function readDefinitionDir(dir: string): DefinitionFile[] {
  const files: DefinitionFile[] = [];
  const walk = (current: string) => {
    for (const entry of readdirSync(current)) {
      const full = join(current, entry);
      if (statSync(full).isDirectory()) walk(full);
      else {
        const path = relative(dir, full).split('\\').join('/');
        files.push({ path, content: readFileSync(full, 'utf8') });
      }
    }
  };
  walk(dir);
  return files.sort((a, b) => a.path.localeCompare(b.path));
}
