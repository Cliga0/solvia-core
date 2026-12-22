export type AuthorizationErrorCode =
  | 'INVALID_REQUEST'
  | 'INVALID_POLICY'
  | 'INVALID_SCOPE'
  | 'UNTRUSTED_PRINCIPAL'
  | 'POLICY_CONFLICT'
  | 'PERSISTENCE_ERROR';

export class AuthorizationError extends Error {
  constructor(
    readonly code: AuthorizationErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'AuthorizationError';
  }
}
