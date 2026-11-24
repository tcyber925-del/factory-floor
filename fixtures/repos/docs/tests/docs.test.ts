import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const docsDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'docs');

function markdownFiles(): string[] {
  return readdirSync(docsDir).filter((name) => name.endsWith('.md'));
}

test('every relative link points at a file that exists', () => {
  const broken: string[] = [];
  for (const file of markdownFiles()) {
    const body = readFileSync(join(docsDir, file), 'utf8');
    for (const match of body.matchAll(/\]\((\.\/[^)#]+)\)/g)) {
      const target = join(docsDir, match[1]!.replace('./', ''));
      if (!existsSync(target)) broken.push(`${file} -> ${match[1]}`);
    }
  }
  assert.deepEqual(broken, []);
});

test('every document has a level-one heading', () => {
  const missing = markdownFiles().filter((file) => !/^# /m.test(readFileSync(join(docsDir, file), 'utf8')));
  assert.deepEqual(missing, []);
});
