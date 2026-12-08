import type { ArtifactInput } from '../types';
import { redact } from '../../live/http';

const MAX_LOG_CHARS = 100_000;

/** Keep the tail, where the error is, when a long transcript would bloat the artifact. */
function boundLog(content: string): string {
  return content.length > MAX_LOG_CHARS
    ? `[earlier transcript truncated]\n${content.slice(-MAX_LOG_CHARS)}`
    : content;
}

/**
 * A provider error body is evidence of why a run failed, so it is persisted in
 * the LOG artifact — redacted, because the provider is the likeliest place for
 * a key to be echoed back. Redaction runs before the size cap so a truncated
 * secret fragment cannot survive.
 */
export function failureLog(
  transcript: readonly string[],
  message: string,
  secrets: Array<string | undefined>,
): ArtifactInput {
  return {
    kind: 'LOG',
    name: 'agent.log',
    content: boundLog(redact([...transcript, `error: ${message}`].join('\n'), secrets)),
    mime: 'text/plain',
  };
}
