import type { ArtifactInput } from '../types';
import { redact } from '../../live/http';

/**
 * A provider error body is evidence of why a run failed, so it is persisted in
 * the LOG artifact — redacted, because the provider is the likeliest place for
 * a key to be echoed back.
 */
export function failureLog(
  transcript: readonly string[],
  message: string,
  secrets: Array<string | undefined>,
): ArtifactInput {
  return {
    kind: 'LOG',
    name: 'agent.log',
    content: redact([...transcript, `error: ${message}`].join('\n'), secrets),
    mime: 'text/plain',
  };
}
