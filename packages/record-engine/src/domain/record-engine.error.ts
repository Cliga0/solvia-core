export type RecordEngineErrorCode =
  | 'INVALID_INPUT'
  | 'NOT_FOUND'
  | 'FORBIDDEN'
  | 'CONFLICT'
  | 'VERSION_CONFLICT'
  | 'UNIQUE_CONFLICT'
  | 'INVALID_RELATION'
  | 'RELATION_RESTRICTED'
  | 'UNSUPPORTED_DELETE_POLICY'
  | 'SCHEMA_CHANGED'
  | 'SCHEMA_MIGRATION_REQUIRED'
  | 'INVALID_METADATA'
  | 'PERSISTENCE_ERROR';

export class RecordEngineError extends Error {
  constructor(
    readonly code: RecordEngineErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'RecordEngineError';
  }
}
