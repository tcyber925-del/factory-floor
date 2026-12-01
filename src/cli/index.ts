#!/usr/bin/env tsx
import { Command, CommanderError } from 'commander';
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readDefinitionDir } from '../core/definitions';
import { parseDefinitionTree } from '../core/definitions/parse';
import type { DefinitionFile } from '../core/definitions/types';
import {
  CliError,
  EXIT_OK,
  EXIT_USAGE,
  EXIT_VALIDATION,
  FactoryApiClient,
  formatDetails,
} from './client';

const DEFAULT_BASE_URL = 'http://localhost:3001';

interface Credential {
  apiKey?: string;
  session?: string;
}

interface TaskRow {
  uid: string;
  stage: string;
  status: string;
  title: string;
}

interface RunRow {
  uid: string;
  stage: string;
  status: string;
  title: string;
  createdAt: string;
}

interface Page<T> {
  data: T[];
  next_cursor: string | null;
}

interface RunOptions {
  factory: string;
  prompt: string;
  title?: string;
}

interface RunsOptions {
  state?: string;
  source?: string;
  limit: string;
  cursor?: string;
}

interface TasksListOptions {
  factory: string;
  limit: string;
  cursor?: string;
}

interface ImportOptions {
  factory: string;
}

interface ExportOptions {
  factory: string;
  out: string;
}

function out(line: string): void {
  process.stdout.write(`${line}\n`);
}

function err(line: string): void {
  process.stderr.write(`${line}\n`);
}

function baseUrl(): string {
  return process.env.FACTORY_BASE_URL?.trim() || DEFAULT_BASE_URL;
}

function credential(): Credential {
  const apiKey = process.env.FACTORY_API_KEY?.trim();
  if (apiKey) return { apiKey };
  const session = process.env.FACTORY_SESSION?.trim();
  if (session) return { session };
  return {};
}

/**
 * A server command needs a credential before it tries the network, so a missing
 * key reports exit 1 even when the API is also unreachable.
 */
function requireClient(): FactoryApiClient {
  const found = credential();
  if (!found.apiKey && !found.session) {
    throw new CliError(
      EXIT_USAGE,
      'No credential. Set FACTORY_API_KEY (sent as Authorization: Bearer) or FACTORY_SESSION (a signed wf_session cookie) before running this command.',
    );
  }
  return new FactoryApiClient({ baseUrl: baseUrl(), ...found });
}

function pageSize(raw: string): number {
  const limit = Number(raw);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new CliError(EXIT_USAGE, `--limit must be an integer between 1 and 100, got '${raw}'`);
  }
  return limit;
}

function queryString(values: Record<string, string | undefined>): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined && value !== '') query.set(key, value);
  }
  const rendered = query.toString();
  return rendered ? `?${rendered}` : '';
}

function formatTable(headers: string[], rows: string[][]): string {
  const widths = headers.map((header, index) =>
    Math.max(header.length, ...rows.map((row) => (row[index] ?? '').length)),
  );
  const line = (cells: string[]) =>
    cells.map((cell, index) => cell.padEnd(widths[index] ?? 0)).join('  ').trimEnd();
  return [line(headers), ...rows.map(line)].join('\n');
}

function definitionFiles(path: string): DefinitionFile[] {
  const target = resolve(path);
  if (!existsSync(target)) {
    throw new CliError(EXIT_USAGE, `No such file or directory: ${path}`);
  }
  if (statSync(target).isDirectory()) return readDefinitionDir(target);
  return [{ path: basename(target), content: readFileSync(target, 'utf8') }];
}

function safeOutputPath(outDir: string, filePath: string): string {
  const segments = filePath.split('/');
  if (
    filePath.startsWith('/') ||
    filePath.includes('\\') ||
    segments.some((segment) => segment === '' || segment === '.' || segment === '..')
  ) {
    throw new CliError(EXIT_USAGE, `Refusing to write an unsafe path from the API: ${filePath}`);
  }
  const target = join(outDir, ...segments);
  if (!target.startsWith(`${outDir}${sep}`)) {
    throw new CliError(EXIT_USAGE, `Refusing to write outside --out: ${filePath}`);
  }
  return target;
}

function buildProgram(onExit: (code: number) => void): Command {
  const program = new Command();
  program
    .name('factory')
    .description('Command line client for the Factory Floor HTTP API')
    .option('--verbose', 'print a stack trace when a command fails')
    .exitOverride()
    .showHelpAfterError();

  program
    .command('run')
    .description('Create a work item and start its triage run')
    .requiredOption('--factory <uid>', 'factory uid')
    .requiredOption('--prompt <text>', 'the task prompt')
    .option('--title <title>', 'task title (defaults to the first line of the prompt)')
    .action(async (options: RunOptions) => {
      const client = requireClient();
      const payload = options.title
        ? { prompt: options.prompt, title: options.title }
        : { prompt: options.prompt };
      const result = await client.request<{ run: { uid: string }; work_item_uid: string }>(
        'POST',
        `/api/v1/factory/${encodeURIComponent(options.factory)}/runs`,
        payload,
      );
      out(result.run.uid);
    });

  program
    .command('runs')
    .description('List runs the caller can see')
    .option('--state <state>', 'only runs in this status')
    .option('--source <source>', 'only runs with this source')
    .option('--limit <n>', 'page size (1-100)', '20')
    .option('--cursor <cursor>', 'cursor returned by a previous page')
    .action(async (options: RunsOptions) => {
      const client = requireClient();
      const query = queryString({
        state: options.state,
        source: options.source,
        limit: String(pageSize(options.limit)),
        cursor: options.cursor,
      });
      const page = await client.request<Page<RunRow>>('GET', `/api/v1/agent/runs${query}`);
      const rows = page.data.map((run) => [run.uid, run.stage, run.status, run.title, run.createdAt]);
      out(formatTable(['UID', 'STAGE', 'STATUS', 'TITLE', 'CREATED'], rows));
      if (page.next_cursor) out(`next cursor: ${page.next_cursor}`);
    });

  const tasks = program.command('tasks').description('Work with tasks');
  tasks
    .command('list')
    .description('List the tasks of a factory')
    .requiredOption('--factory <uid>', 'factory uid')
    .option('--limit <n>', 'page size (1-100)', '20')
    .option('--cursor <cursor>', 'cursor returned by a previous page')
    .action(async (options: TasksListOptions) => {
      const client = requireClient();
      const query = queryString({
        limit: String(pageSize(options.limit)),
        cursor: options.cursor,
      });
      const page = await client.request<Page<TaskRow>>(
        'GET',
        `/api/v1/factory/${encodeURIComponent(options.factory)}/tasks${query}`,
      );
      const rows = page.data.map((task) => [task.uid, task.stage, task.status, task.title]);
      out(formatTable(['UID', 'STAGE', 'STATUS', 'TITLE'], rows));
      if (page.next_cursor) out(`next cursor: ${page.next_cursor}`);
    });

  program
    .command('validate')
    .description('Validate a definition directory (or one definition file) without applying it')
    .argument('<path>', 'definition directory or file')
    .action((path: string) => {
      const result = parseDefinitionTree(definitionFiles(path));
      if (result.ok) {
        const { agents, repositories, routers, runners, skills } = result.definition;
        out(
          `Valid definition tree: ${agents.length} agents, ${repositories.length} repositories, ${routers.length} routers, ${runners.length} runners, ${skills.length} skills`,
        );
        return;
      }
      err(formatDetails({ issues: result.issues }) ?? 'Definition tree is invalid');
      onExit(EXIT_VALIDATION);
    });

  program
    .command('import')
    .description('Apply a definition directory to a factory')
    .argument('<dir>', 'definition directory')
    .requiredOption('--factory <uid>', 'factory uid')
    .action(async (dir: string, options: ImportOptions) => {
      const client = requireClient();
      const files = definitionFiles(dir);
      await client.request(
        'PUT',
        `/api/app/factories/${encodeURIComponent(options.factory)}/definition`,
        { files },
      );
      out(`Imported ${files.length} files into ${options.factory}`);
    });

  program
    .command('export')
    .description('Write the definition of a factory to a directory')
    .requiredOption('--factory <uid>', 'factory uid')
    .requiredOption('--out <dir>', 'directory to write the definition tree into')
    .action(async (options: ExportOptions) => {
      const client = requireClient();
      const result = await client.request<{ files: DefinitionFile[] }>(
        'GET',
        `/api/app/factories/${encodeURIComponent(options.factory)}/definition/export`,
      );
      const outDir = resolve(options.out);
      mkdirSync(outDir, { recursive: true });
      for (const file of result.files) {
        const target = safeOutputPath(outDir, file.path);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, file.content);
      }
      out(`Exported ${result.files.length} files to ${outDir}`);
    });

  program
    .command('mcp')
    .description('Start the Factory MCP server on stdio')
    .action(async () => {
      // Imported lazily so the other commands never load the MCP SDK, and so
      // this module stays importable by the tests without starting a server.
      const { main: runStdio } = await import('../mcp/stdio');
      await runStdio();
      onExit(typeof process.exitCode === 'number' ? process.exitCode : EXIT_OK);
    });

  return program;
}

/**
 * Runs one command and returns its exit code. Tests call this directly; the
 * entry-point guard at the bottom of the file is the only place that assigns
 * `process.exitCode`.
 */
export async function main(argv: string[]): Promise<number> {
  let exitCode = EXIT_OK;
  const verbose = argv.includes('--verbose');
  const program = buildProgram((code) => {
    exitCode = code;
  });

  try {
    await program.parseAsync(argv, { from: 'user' });
    return exitCode;
  } catch (error) {
    if (error instanceof CommanderError) {
      // `--help` and `--version` are successful exits; every other commander
      // error (unknown command, missing required option) is a usage error.
      return error.code === 'commander.helpDisplayed' || error.code === 'commander.version'
        ? EXIT_OK
        : EXIT_USAGE;
    }
    if (error instanceof CliError) {
      err(error.message);
      if (error.detail) err(error.detail);
      if (verbose && error.stack) err(error.stack);
      return error.exitCode;
    }
    const unexpected = error as Error;
    err(`Unexpected error: ${unexpected.message}`);
    if (verbose && unexpected.stack) err(unexpected.stack);
    return EXIT_USAGE;
  }
}

function isEntryPoint(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      process.stderr.write(`Unexpected error: ${(error as Error).message}\n`);
      process.exitCode = EXIT_USAGE;
    },
  );
}
