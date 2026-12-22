export { MetadataEngine } from './application/metadata-engine';
export {
  METADATA_AUTHORIZATION,
  type MetadataAuthorizationAction,
  type MetadataAuthorizationPort,
  type MetadataAuthorizationRequest,
  type MetadataAuthorizationResourceType,
} from './application/metadata-authorization';
export type {
  CreateFieldRecord,
  CreateObjectRecord,
  CreateRelationRecord,
  MetadataRepository,
  MetadataTransaction,
} from './application/metadata.repository';
export { METADATA_TRANSACTION_BRAND } from './application/metadata.repository';
export { MetadataEngineError } from './domain/metadata-engine.error';
export type { MetadataEngineErrorCode } from './domain/metadata-engine.error';
export * from './domain/metadata.types';
