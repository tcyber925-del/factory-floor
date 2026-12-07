import { AppError } from '../../shared/errors';

const DEFAULT_TIMEOUT_MS = 30_000;

interface LiveRequestInput {
  url: string;
  method: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  /** Cancels an in-flight request; combined with the timeout signal. */
  signal?: AbortSignal;
}

interface LiveResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

export async function liveRequest(input: LiveRequestInput): Promise<LiveResponse> {
  const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const signal = input.signal ? AbortSignal.any([input.signal, timeoutSignal]) : timeoutSignal;

  try {
    const response = await fetch(input.url, {
      method: input.method,
      headers: input.headers,
      body: input.body,
      signal,
    });
    const body = await response.text();
    const headers: Record<string, string> = {};
    response.headers.forEach((value, name) => {
      headers[name] = value;
    });
    return { status: response.status, headers, body };
  } catch (caught) {
    if (input.signal?.aborted) {
      throw new AppError('resource_unavailable', `Request to ${input.url} was aborted`, 502);
    }
    if (isAbort(caught)) {
      throw new AppError(
        'infrastructure_timeout',
        `Request to ${input.url} timed out after ${timeoutMs}ms`,
        504,
      );
    }
    throw new AppError('resource_unavailable', `Request to ${input.url} failed`, 502);
  }
}

export function readJson<T>(body: string): T {
  try {
    return JSON.parse(body) as T;
  } catch {
    // The body may carry a provider's echoed key, so the message names the shape only.
    const detail = body.trim() === '' ? 'an empty body' : describeBody(body);
    throw new AppError(
      'resource_unavailable',
      `Expected application/json but received ${detail}`,
      502,
    );
  }
}

export function redact(text: string, secrets: Array<string | undefined | null>): string {
  const ordered = secrets
    .filter((secret): secret is string => typeof secret === 'string' && secret.length > 0)
    .sort((left, right) => right.length - left.length);

  let result = text;
  for (const secret of ordered) {
    result = result.split(secret).join('***');
  }
  return result;
}

function isAbort(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('name' in error)) return false;
  return error.name === 'TimeoutError' || error.name === 'AbortError';
}

function describeBody(body: string): string {
  return body.trimStart().startsWith('<') ? 'HTML or XML' : 'non-JSON text';
}
