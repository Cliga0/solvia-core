export type IdentityAccessErrorCode =
  | 'INVALID_INPUT'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'INVALID_STATE'
  | 'UNAUTHENTICATED'
  | 'FORBIDDEN'
  | 'RATE_LIMITED'
  | 'VERSION_CONFLICT'
  | 'PERSISTENCE_ERROR';

export class IdentityAccessError extends Error {
  constructor(
    readonly code: IdentityAccessErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'IdentityAccessError';
  }
}
