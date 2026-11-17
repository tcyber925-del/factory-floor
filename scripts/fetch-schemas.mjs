#!/usr/bin/env node
// Refreshes the vendored v1alpha1 Factory file schemas. Run `npm run schemas:fetch`
// and re-run the definition tests whenever upstream schemas change.
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DOCUMENTS = [
  'factory',
  'agent',
  'automation',
  'scorer',
  'runner',
  'router',
  'webhook',
  'benchmark_suite',
  'benchmark_suite_task',
  'common',
];

const base = 'https://app.warp.dev/api/v1/factory-files/schemas/v1alpha1';
const targetDir = fileURLToPath(new URL('../schemas/warp/v1alpha1', import.meta.url));

async function fetchDocument(doc) {
  const url = `${base}/${doc}.schema.json`;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const response = await fetch(url);
    if (response.ok) {
      const body = await response.text();
      JSON.parse(body);
      return body;
    }
    if (attempt === 2) throw new Error(`Failed to fetch ${url}: HTTP ${response.status}`);
  }
  throw new Error(`Failed to fetch ${url}`);
}

await mkdir(targetDir, { recursive: true });
for (const doc of DOCUMENTS) {
  const body = await fetchDocument(doc);
  const file = join(targetDir, `${doc}.schema.json`);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, body);
  console.log(`wrote ${file}`);
}
