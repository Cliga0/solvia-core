export type MetadataEngineErrorCode =
  | 'INVALID_INPUT'
  | 'NOT_FOUND'
  | 'NAME_CONFLICT'
  | 'STALE_VERSION'
  | 'SYSTEM_METADATA_PROTECTED'
  | 'METADATA_REFERENCED'
  | 'METADATA_LIMIT_REACHED'
  | 'PERSISTENCE_CONFLICT'
  | 'FORBIDDEN'
  | 'AUTHORIZATION_UNAVAILABLE';

export class MetadataEngineError extends Error {
  constructor(
    readonly code: MetadataEngineErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'MetadataEngineError';
  }
}
