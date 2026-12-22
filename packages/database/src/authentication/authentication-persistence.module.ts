import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import {
  ACCOUNT_LIFECYCLE_STORE,
  AUTHENTICATION_RATE_LIMITER,
  AUTHENTICATION_STORE,
  AUTHENTICATION_TRANSACTION_MANAGER,
  EMAIL_OUTBOX_STORE,
} from '@solvia/identity-access';

import {
  AuthSessionEntity,
  AccountLifecycleTokenEntity,
  AuthenticationRateLimitEntity,
  PasswordCredentialEntity,
  RefreshTokenEntity,
} from '../identity-access/authentication.entities';
import { PostgresAuthenticationRepository } from './postgres-authentication.repository';
import { PostgresAuthenticationTransactionManager } from './postgres-authentication.transaction';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      PasswordCredentialEntity,
      AuthSessionEntity,
      RefreshTokenEntity,
      AuthenticationRateLimitEntity,
      AccountLifecycleTokenEntity,
    ]),
  ],
  providers: [
    PostgresAuthenticationRepository,
    PostgresAuthenticationTransactionManager,
    {
      provide: AUTHENTICATION_STORE,
      useExisting: PostgresAuthenticationRepository,
    },
    {
      provide: ACCOUNT_LIFECYCLE_STORE,
      useExisting: PostgresAuthenticationRepository,
    },
    {
      provide: EMAIL_OUTBOX_STORE,
      useExisting: PostgresAuthenticationRepository,
    },
    {
      provide: AUTHENTICATION_RATE_LIMITER,
      useExisting: PostgresAuthenticationRepository,
    },
    {
      provide: AUTHENTICATION_TRANSACTION_MANAGER,
      useExisting: PostgresAuthenticationTransactionManager,
    },
  ],
  exports: [
    AUTHENTICATION_STORE,
    ACCOUNT_LIFECYCLE_STORE,
    EMAIL_OUTBOX_STORE,
    AUTHENTICATION_RATE_LIMITER,
    AUTHENTICATION_TRANSACTION_MANAGER,
  ],
})
export class AuthenticationPersistenceModule {}
