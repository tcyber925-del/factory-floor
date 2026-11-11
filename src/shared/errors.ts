export const ERROR_CODES = [
  'invalid_request',
  'authentication_required',
  'not_authorized',
  'resource_not_found',
  'conflict',
  'feature_not_available',
  'internal_error',
  'budget_exceeded',
  'integration_not_configured',
  'integration_disabled',
  'operation_not_supported',
  'environment_setup_failed',
  'infrastructure_timeout',
  'agent_process_failed',
  'insufficient_credits',
  'content_policy_violation',
  'external_authentication_required',
  'resource_unavailable',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export class AppError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
    public readonly statusCode = 400,
    public readonly details: unknown = {},
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export function errorResponse(error: AppError) {
  return {
    error: {
      code: error.code,
      message: error.message,
      details: error.details,
    },
  };
}
