export { IdentityAccessService } from './application/identity-access.service';
export {
  ACCOUNT_REPOSITORY,
  IDENTITY_ACCESS_TRANSACTION_BRAND,
  IDENTITY_ACCESS_TRANSACTION_MANAGER,
  MEMBERSHIP_REPOSITORY,
  ORGANIZATION_REPOSITORY,
  WORKSPACE_REPOSITORY,
} from './application/identity-access.ports';
export type {
  AccountRepository,
  IdentityAccessTransaction,
  IdentityAccessTransactionManager,
  MembershipRepository,
  OrganizationRepository,
  WorkspaceRepository,
} from './application/identity-access.ports';
export { IdentityAccessError } from './domain/identity-access.error';
export type { IdentityAccessErrorCode } from './domain/identity-access.error';
export {
  Account,
  AccountEmail,
  Organization,
  OrganizationMembership,
  Workspace,
  WorkspaceMembership,
  assertUuid,
  normalizeEmail,
} from './domain/identity-access.types';
export {
  AuthenticationService,
  hashToken,
  isOpaqueToken,
  isTrustedAuthenticatedPrincipal,
} from './authentication/authentication.service';
export {
  AccountLifecycleService,
  hashLifecycleToken,
} from './authentication/account-lifecycle.service';
export { AesGcmEmailOutboxCipher } from './authentication/aes-gcm-email-outbox.cipher';
export { EmailOutboxDispatcher } from './authentication/email-outbox-dispatcher';
export {
  ACCOUNT_LIFECYCLE_STORE,
  EMAIL_DELIVERY_PORT,
  EMAIL_OUTBOX_CIPHER,
  EMAIL_OUTBOX_STORE,
} from './authentication/account-lifecycle.ports';
export type {
  AccountLifecycleStore,
  EmailOutboxStore,
  EmailOutboxCipher,
  EmailDeliveryResult,
  EmailDeliveryPort,
} from './authentication/account-lifecycle.ports';
export type {
  AccountLifecycleOutboxMessage,
  AccountLifecycleRequestResult,
  AccountLifecycleTokenKind,
  AccountLifecycleTokenMaterial,
  ClaimedLifecycleEmail,
  EncryptedLifecycleEmailPayload,
  EmailDeliveryStatus,
  LifecycleOutboxErrorCode,
  LifecycleEmailMessage,
  PendingAccountRegistration,
  PersistedAccountLifecycleToken,
} from './authentication/account-lifecycle.types';
export { Argon2idPasswordHasher } from './authentication/argon2id-password-hasher';
export type { Argon2idPolicy } from './authentication/argon2id-password-hasher';
export {
  AUTHENTICATION_RATE_LIMITER,
  AUTHENTICATION_STORE,
  AUTHENTICATION_TRANSACTION_BRAND,
  AUTHENTICATION_TRANSACTION_MANAGER,
  PASSWORD_HASHER,
} from './authentication/authentication.ports';
export type {
  AuthenticationRateLimiter,
  AuthenticationStore,
  AuthenticationTransaction,
  AuthenticationTransactionManager,
  PasswordHasher,
} from './authentication/authentication.ports';
export type {
  AuthSessionSnapshot,
  AuthenticatedPrincipal,
  IssuedSession,
  ListedSession,
  LoginIdentitySnapshot,
  PasswordCredentialSnapshot,
  PasswordCredentialStatus,
  RefreshTokenSnapshot,
  SessionRevocationReason,
} from './authentication/authentication.types';
export type {
  AccountStatus,
  MembershipStatus,
  OrganizationStatus,
  OrganizationType,
  WorkspaceStatus,
} from './domain/identity-access.types';
