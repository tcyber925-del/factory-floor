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

/**
 * The vendored schemas are generated upstream and a hand edit is reverted by
 * the drift test, so our additions are applied here instead of in the file.
 * These are the provider signature schemes this clone implements on top of the
 * vendored `signatureScheme` enum; the DB CHECK in migration 0004 accepts the
 * same set, so a definition must not be rejected here that the schema allows.
 */
const EXTRA_SIGNATURE_SCHEMES = ['slack', 'linear', 'gitlab', 'teams', 'jira', 'azure_devops'];

function applyExtensions(name: SchemaDocument, document: Record<string, unknown>): Record<string, unknown> {
  if (name !== 'webhook.schema.json') return document;
  const properties = document.properties as Record<string, unknown> | undefined;
  const scheme = properties?.signatureScheme as { enum?: unknown[] } | undefined;
  if (scheme === undefined || !Array.isArray(scheme.enum)) return document;
  for (const extra of EXTRA_SIGNATURE_SCHEMES) {
    if (!scheme.enum.includes(extra)) scheme.enum.push(extra);
  }
  return document;
}

let registry: Ajv2020 | null = null;

function compiled(): Ajv2020 {
  if (registry) return registry;
  const ajv = new Ajv2020({ allErrors: true, strict: false, validateFormats: true });
  addFormats(ajv);
  // common.schema.json is registered first so every relative $ref resolves.
  ajv.addSchema(JSON.parse(readFileSync(join(schemaDir, 'common.schema.json'), 'utf8')));
  for (const name of definitionDocuments) {
    if (name === 'common.schema.json') continue;
    const document = JSON.parse(readFileSync(join(schemaDir, name), 'utf8')) as Record<string, unknown>;
    ajv.addSchema(applyExtensions(name, document));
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
