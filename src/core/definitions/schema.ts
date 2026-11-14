import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';

export const definitionDocuments = [
  'factory.schema.json',
  'agent.schema.json',
  'automation.schema.json',
  'scorer.schema.json',
  'runner.schema.json',
  'router.schema.json',
  'webhook.schema.json',
  'benchmark_suite.schema.json',
  'benchmark_suite_task.schema.json',
  'common.schema.json',
] as const;
export type SchemaDocument = (typeof definitionDocuments)[number];

const schemaDir = fileURLToPath(new URL('../../../schemas/warp/v1alpha1', import.meta.url));
let registry: Ajv2020 | null = null;

function compiled(): Ajv2020 {
  if (registry) return registry;
  const ajv = new Ajv2020({ allErrors: true, strict: false, validateFormats: true });
  addFormats(ajv);
  // common.schema.json is registered first so every relative $ref resolves.
  ajv.addSchema(JSON.parse(readFileSync(join(schemaDir, 'common.schema.json'), 'utf8')));
  for (const name of definitionDocuments) {
    if (name === 'common.schema.json') continue;
    ajv.addSchema(JSON.parse(readFileSync(join(schemaDir, name), 'utf8')));
  }
  registry = ajv;
  return ajv;
}

export function validateDocument(document: SchemaDocument, value: unknown): string[] {
  const validate = compiled().getSchema(document);
  if (!validate) throw new Error(`unknown schema ${document}`);
  if (validate(value)) return [];
  return (validate.errors ?? []).map((error) => {
    const where = error.instancePath || '/';
    const allowed = error.params && 'allowedValues' in error.params
      ? ` (${(error.params as { allowedValues: unknown[] }).allowedValues.join(', ')})`
      : '';
    return `${where} ${error.message}${allowed}`;
  });
}

export function schemaDocumentJson(document: SchemaDocument): unknown {
  return JSON.parse(readFileSync(join(schemaDir, document), 'utf8'));
}
