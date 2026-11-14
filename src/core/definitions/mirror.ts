import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, normalize, sep } from 'node:path';
import type { DefinitionFile } from './types';

export function writeDefinitionMirror(root: string, factoryUid: string, files: DefinitionFile[]): void {
  const target = join(root, factoryUid);
  const temp = `${target}.tmp-${process.pid}-${Date.now()}`;
  rmSync(temp, { recursive: true, force: true });
  mkdirSync(temp, { recursive: true });
  for (const file of files) {
    const path = normalize(file.path);
    if (path.startsWith('..') || path.includes(`..${sep}`) || path.startsWith(sep)) {
      throw new Error(`refusing to mirror unsafe path ${file.path}`);
    }
    const full = join(temp, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, file.content, 'utf8');
  }
  rmSync(target, { recursive: true, force: true });
  renameSync(temp, target);
}
