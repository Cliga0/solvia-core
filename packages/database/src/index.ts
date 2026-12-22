export { DatabaseModule } from './database.module';
export { createDatabaseOptions } from './database-options';
export {
  METADATA_REPOSITORY,
  MetadataPersistenceModule,
} from './metadata/metadata-persistence.module';
export {
  MetadataFieldEntity,
  MetadataObjectEntity,
  MetadataRelationEntity,
} from './metadata/metadata.entities';
export { PostgresMetadataRepository } from './metadata/postgres-metadata.repository';
export {
  createPostgresMetadataTransaction,
  getPostgresMetadataManager,
  PostgresMetadataTransaction,
} from './metadata/postgres-metadata.transaction';
export {
  getPostgresAuthorizationManager,
  PostgresAuthorizationTransaction,
  PostgresAuthorizationTransactionManager,
} from './authorization/postgres-authorization.transaction';
export {
  getPostgresRecordManager,
  PostgresRecordTransaction,
} from './records/postgres-record-transaction';
export { RecordPersistenceModule } from './records/record-persistence.module';
export { IdentityAccessPersistenceModule } from './identity-access/identity-access-persistence.module';
export { AuthenticationPersistenceModule } from './authentication/authentication-persistence.module';
export { PostgresAuthenticationRepository } from './authentication/postgres-authentication.repository';
export { AuthorizationPersistenceModule } from './authorization/authorization-persistence.module';
export {
  AccountEmailEntity,
  AccountEntity,
  OrganizationEntity,
  OrganizationMembershipEntity,
  WorkspaceEntity,
  WorkspaceMembershipEntity,
} from './identity-access/identity-access.entities';
export {
  AuthSessionEntity,
  AccountLifecycleTokenEntity,
  AuthenticationEmailOutboxEntity,
  AuthenticationRateLimitEntity,
  PasswordCredentialEntity,
  RefreshTokenEntity,
} from './identity-access/authentication.entities';
export {
  RECORD_OUTBOX,
  RECORD_REPOSITORY,
  RECORD_TRANSACTION_MANAGER,
} from '@solvia/record-engine';
export {
  assertSafeRecordApiTestDatabaseUrl,
  assertSafeRecordTestDatabaseUrl,
  assertVerifiedRecordTestConnection,
} from './records/record-test-database';
export {
  assertSafeAuthenticationTestDatabaseUrl,
  assertVerifiedAuthenticationTestConnection,
} from './authentication/authentication-test-database';
