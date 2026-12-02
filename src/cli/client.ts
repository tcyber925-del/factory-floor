/**
 * HTTP client for the CLI. Every failure is converted into a `CliError` whose
 * `exitCode` is one of the four documented codes, so `main` can return a number
 * instead of letting a stack trace escape.
 */
export const EXIT_OK = 0;
export const EXIT_USAGE = 1;
export const EXIT_VALIDATION = 2;
export const EXIT_CONNECTION = 3;

export class CliError extends Error {
  readonly exitCode: number;
  readonly detail?: string;

  constructor(exitCode: number, message: string, detail?: string) {
    super(message);
    this.name = 'CliError';
    this.exitCode = exitCode;
    if (detail !== undefined) this.detail = detail;
  }
}

export class ConnectionError extends CliError {
  constructor(baseUrl: string) {
    super(EXIT_CONNECTION, `Cannot connect to the API at ${baseUrl}; is the API running?`);
    this.name = 'ConnectionError';
  }
}

export class ApiError extends CliError {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string, detail?: string) {
    // 422 is the definition-apply rejection, the only response that carries
    // validation issues. Every other API error is a usage failure: the command
    // could not be carried out as invoked (missing factory, no permission, …).
    super(status === 422 ? EXIT_VALIDATION : EXIT_USAGE, message, detail);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

interface ErrorEnvelope {
  error?: { code?: unknown; message?: unknown; details?: unknown };
}

function isTimeout(error: unknown): boolean {
  const name = (error as { name?: unknown } | null)?.name;
  return name === 'TimeoutError' || name === 'AbortError';
}

function formatIssue(issue: unknown): string {
  const entry = (issue ?? {}) as Record<string, unknown>;
  const path = typeof entry.path === 'string' ? entry.path : '(unknown)';
  const line = typeof entry.line === 'number' ? `:${entry.line}` : '';
  const column = typeof entry.column === 'number' ? `:${entry.column}` : '';
  const message = typeof entry.message === 'string' ? entry.message : JSON.stringify(issue);
  return `${path}${line}${column} ${message}`;
}

export function formatDetails(details: unknown): string | undefined {
  if (details === undefined || details === null) return undefined;
  if (typeof details === 'object' && 'issues' in details) {
    const issues = (details as { issues?: unknown }).issues;
    if (Array.isArray(issues) && issues.length > 0) {
      return issues.map(formatIssue).join('\n');
    }
  }
  if (typeof details === 'string') return details;
  return JSON.stringify(details);
}

const DEFAULT_TIMEOUT_MS = 30_000;

export interface ClientOptions {
  baseUrl: string;
  apiKey?: string;
  /** The signed `wf_session` cookie value, for a browser-authenticated caller. */
  session?: string;
  /** Per-request deadline. Defaults to 30 seconds. */
  timeoutMs?: number;
}

export class FactoryApiClient {
  readonly baseUrl: string;
  private readonly headers: Record<string, string>;
  private readonly timeoutMs: number;

  constructor(options: ClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.headers = { accept: 'application/json' };
    if (options.apiKey) {
      this.headers.authorization = `Bearer ${options.apiKey}`;
    } else if (options.session) {
      this.headers.cookie = `wf_session=${options.session}`;
    }
  }

  async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers:
          body === undefined
            ? this.headers
            : { ...this.headers, 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      // A transport failure is the only thing that maps to exit 3. A bad HTTP
      // status is a reachable server and must not be reported as unreachable.
      if (isTimeout(error)) {
        throw new CliError(
          EXIT_CONNECTION,
          `Request to ${this.baseUrl} timed out after ${this.timeoutMs}ms`,
        );
      }
      throw new ConnectionError(this.baseUrl);
    }

    const text = await response.text();
    let payload: unknown = null;
    if (text.length > 0) {
      try {
        payload = JSON.parse(text);
      } catch {
        payload = null;
      }
    }

    if (!response.ok) {
      const error = (payload as ErrorEnvelope | null)?.error;
      const code = typeof error?.code === 'string' ? error.code : 'http_error';
      const message =
        typeof error?.message === 'string'
          ? error.message
          : `${method} ${path} failed with HTTP ${response.status}`;
      throw new ApiError(response.status, code, message, formatDetails(error?.details));
    }

    return payload as T;
  }
}
