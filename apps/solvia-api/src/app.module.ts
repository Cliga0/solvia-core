import { DynamicModule, Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { GraphQLModule } from '@nestjs/graphql';

import { YogaDriver, YogaDriverConfig } from '@graphql-yoga/nestjs';
import { HealthService } from '@solvia/core';
import {
  DatabaseModule,
  AuthenticationPersistenceModule,
  AuthorizationPersistenceModule,
  IdentityAccessPersistenceModule,
  METADATA_REPOSITORY,
  MetadataPersistenceModule,
  RecordPersistenceModule,
} from '@solvia/database';
import {
  AUTHORIZATION_ATTRIBUTE_PROVIDER,
  AUTHORIZATION_REPOSITORY,
  AUTHORIZATION_SCOPE_ACCESS,
  AUTHORIZATION_TRANSACTION_MANAGER,
  AuthorizationEngine,
  type AuthorizationRepository,
  type AuthorizationAttributeProvider,
  type AuthorizationScopeAccess,
  type AuthorizationTransactionManager,
} from '@solvia/authorization';
import {
  ACCOUNT_REPOSITORY,
  ACCOUNT_LIFECYCLE_STORE,
  EMAIL_OUTBOX_CIPHER,
  IDENTITY_ACCESS_TRANSACTION_MANAGER,
  MEMBERSHIP_REPOSITORY,
  ORGANIZATION_REPOSITORY,
  IdentityAccessService,
  AuthenticationService,
  AccountLifecycleService,
  Argon2idPasswordHasher,
  AUTHENTICATION_RATE_LIMITER,
  AUTHENTICATION_STORE,
  AUTHENTICATION_TRANSACTION_MANAGER,
  PASSWORD_HASHER,
  AuthenticationRateLimiter,
  AuthenticationStore,
  AccountLifecycleStore,
  EmailOutboxCipher,
  AesGcmEmailOutboxCipher,
  AuthenticationTransactionManager,
  AccountRepository,
  IdentityAccessTransactionManager,
  MembershipRepository,
  OrganizationRepository,
  WorkspaceRepository,
  WORKSPACE_REPOSITORY,
} from '@solvia/identity-access';
import {
  GraphQLJsonScalar,
  HealthResolver,
  RecordResolver,
} from '@solvia/graphql';
import {
  METADATA_AUTHORIZATION,
  MetadataAuthorizationPort,
  MetadataEngine,
  MetadataRepository,
} from '@solvia/metadata-engine';
import {
  MetadataEngineRecordCatalog,
  RecordAuthorizationPort,
  RecordEngine,
  RecordMetadataProvider,
  RecordOutboxPort,
  RecordRepository,
  RECORD_AUTHORIZATION,
  RECORD_METADATA_PROVIDER,
  RECORD_OUTBOX,
  RECORD_REPOSITORY,
} from '@solvia/record-engine';
import {
  HealthController,
  AuthenticationController,
  AuthenticationSessionGuard,
  OptionalAuthenticationSessionGuard,
  AuthorizationController,
  METADATA_ENVIRONMENT,
  MetadataController,
  MetadataWorkspaceScopeGuard,
  RecordController,
} from '@solvia/rest';
import { Environment } from '@solvia/shared';

import { AuthorizationRecordAdapter } from './authorization/authorization-record.adapter';
import { AuthorizationMetadataAdapter } from './authorization/authorization-metadata.adapter';
import { ApiAuthorizationAttributesProvider } from './authorization/api-authorization-attributes.provider';
import { GlobalExceptionFilter } from './global-exception.filter';

@Module({})
export class AppModule {
  static register(environment: Environment): DynamicModule {
    const metadataEnabled = environment.DATABASE_ENABLED;
    const authenticationEnabled = environment.AUTHENTICATION_ENABLED;

    return {
      module: AppModule,
      imports: [
        DatabaseModule.register(environment),
        ...(metadataEnabled
          ? [
              MetadataPersistenceModule,
              RecordPersistenceModule,
              IdentityAccessPersistenceModule,
              AuthorizationPersistenceModule,
            ]
          : []),
        ...(authenticationEnabled ? [AuthenticationPersistenceModule] : []),
        GraphQLModule.forRoot<YogaDriverConfig>({
          driver: YogaDriver,
          autoSchemaFile: true,
          path: '/graphql',
          graphiql: environment.NODE_ENV !== 'production',
          context: ({
            req,
          }: {
            req: {
              headers?: { authorization?: string | string[] };
            };
          }) => ({
            authorization:
              typeof req.headers?.authorization === 'string'
                ? req.headers.authorization
                : undefined,
          }),
        }),
      ],
      controllers: [
        HealthController,
        ...(metadataEnabled
          ? [MetadataController, RecordController, AuthorizationController]
          : []),
        ...(authenticationEnabled ? [AuthenticationController] : []),
      ],
      providers: [
        HealthService,
        HealthResolver,
        AuthenticationSessionGuard,
        OptionalAuthenticationSessionGuard,
        ...(metadataEnabled ? [RecordResolver] : []),
        ...(metadataEnabled ? [GraphQLJsonScalar] : []),
        ...(metadataEnabled
          ? [
              {
                provide: IdentityAccessService,
                useFactory: (
                  transactions: IdentityAccessTransactionManager,
                  accounts: AccountRepository,
                  organizations: OrganizationRepository,
                  workspaces: WorkspaceRepository,
                  memberships: MembershipRepository,
                ) =>
                  new IdentityAccessService(
                    transactions,
                    accounts,
                    organizations,
                    workspaces,
                    memberships,
                  ),
                inject: [
                  IDENTITY_ACCESS_TRANSACTION_MANAGER,
                  ACCOUNT_REPOSITORY,
                  ORGANIZATION_REPOSITORY,
                  WORKSPACE_REPOSITORY,
                  MEMBERSHIP_REPOSITORY,
                ],
              },
              ...(authenticationEnabled
                ? [
                    {
                      provide: PASSWORD_HASHER,
                      useFactory: async () =>
                        await Argon2idPasswordHasher.create({
                          memoryCost:
                            environment.AUTHENTICATION_ARGON2_MEMORY_KIB,
                          timeCost: environment.AUTHENTICATION_ARGON2_TIME_COST,
                          parallelism:
                            environment.AUTHENTICATION_ARGON2_PARALLELISM,
                        }),
                    },
                    {
                      provide: AuthenticationService,
                      useFactory: (
                        transactions: AuthenticationTransactionManager,
                        store: AuthenticationStore,
                        passwordHasher: Argon2idPasswordHasher,
                        rateLimiter: AuthenticationRateLimiter,
                      ) => {
                        const rateLimitHmacKey =
                          environment.AUTHENTICATION_RATE_LIMIT_HMAC_KEY;
                        if (!rateLimitHmacKey) {
                          throw new Error(
                            'Authentication rate-limit HMAC key is required',
                          );
                        }
                        return new AuthenticationService(
                          transactions,
                          store,
                          passwordHasher,
                          rateLimiter,
                          { rateLimitHmacKey },
                        );
                      },
                      inject: [
                        AUTHENTICATION_TRANSACTION_MANAGER,
                        AUTHENTICATION_STORE,
                        PASSWORD_HASHER,
                        AUTHENTICATION_RATE_LIMITER,
                      ],
                    },
                    {
                      provide: AccountLifecycleService,
                      useFactory: (
                        store: AccountLifecycleStore,
                        passwordHasher: Argon2idPasswordHasher,
                        rateLimiter: AuthenticationRateLimiter,
                        outboxCipher: EmailOutboxCipher,
                      ) => {
                        const rateLimitHmacKey =
                          environment.AUTHENTICATION_RATE_LIMIT_HMAC_KEY;
                        if (!rateLimitHmacKey) {
                          throw new Error(
                            'Authentication rate-limit HMAC key is required',
                          );
                        }
                        return new AccountLifecycleService(
                          store,
                          passwordHasher,
                          rateLimiter,
                          outboxCipher,
                          { rateLimitHmacKey },
                        );
                      },
                      inject: [
                        ACCOUNT_LIFECYCLE_STORE,
                        PASSWORD_HASHER,
                        AUTHENTICATION_RATE_LIMITER,
                        EMAIL_OUTBOX_CIPHER,
                      ],
                    },
                    {
                      provide: EMAIL_OUTBOX_CIPHER,
                      useFactory: () => {
                        const keyRing =
                          environment.AUTHENTICATION_OUTBOX_ENCRYPTION_KEYS;
                        const activeKeyId =
                          environment.AUTHENTICATION_OUTBOX_ACTIVE_KEY_ID;
                        if (!keyRing || !activeKeyId) {
                          throw new Error(
                            'Authentication email outbox encryption configuration is required',
                          );
                        }
                        return AesGcmEmailOutboxCipher.fromConfiguration(
                          keyRing,
                          activeKeyId,
                        );
                      },
                    },
                  ]
                : []),
              {
                provide: MetadataEngine,
                useFactory: (
                  repository: MetadataRepository,
                  authorization: MetadataAuthorizationPort,
                ) => new MetadataEngine(repository, authorization),
                inject: [METADATA_REPOSITORY, METADATA_AUTHORIZATION],
              },
              {
                provide: METADATA_AUTHORIZATION,
                useFactory: (
                  authorization: AuthorizationEngine,
                  transactions: AuthorizationTransactionManager,
                ) =>
                  new AuthorizationMetadataAdapter(authorization, transactions),
                inject: [
                  AuthorizationEngine,
                  AUTHORIZATION_TRANSACTION_MANAGER,
                ],
              },
              {
                provide: METADATA_ENVIRONMENT,
                useValue: environment,
              },
              MetadataWorkspaceScopeGuard,
              {
                provide: RECORD_METADATA_PROVIDER,
                useFactory: (metadataEngine: MetadataEngine) =>
                  new MetadataEngineRecordCatalog(metadataEngine),
                inject: [MetadataEngine],
              },
              {
                provide: RECORD_AUTHORIZATION,
                useFactory: (
                  authorization: AuthorizationEngine,
                  transactions: AuthorizationTransactionManager,
                ) =>
                  new AuthorizationRecordAdapter(authorization, transactions),
                inject: [
                  AuthorizationEngine,
                  AUTHORIZATION_TRANSACTION_MANAGER,
                ],
              },
              {
                provide: AuthorizationEngine,
                useFactory: (
                  repository: AuthorizationRepository,
                  scopeAccess: AuthorizationScopeAccess,
                  transactions: AuthorizationTransactionManager,
                  attributes: AuthorizationAttributeProvider,
                ) =>
                  new AuthorizationEngine(
                    repository,
                    scopeAccess,
                    {
                      isRegistered: (action: string, resourceType: string) =>
                        (resourceType === 'object' &&
                          [
                            'record.create',
                            'record.read',
                            'record.update',
                            'record.delete',
                          ].includes(action)) ||
                        (resourceType === 'metadata-object' &&
                          [
                            'metadata.object.list',
                            'metadata.object.create',
                            'metadata.object.read',
                            'metadata.object.update',
                            'metadata.object.delete',
                          ].includes(action)) ||
                        (resourceType === 'metadata-field' &&
                          [
                            'metadata.field.list',
                            'metadata.field.create',
                            'metadata.field.read',
                            'metadata.field.update',
                            'metadata.field.delete',
                          ].includes(action)) ||
                        (resourceType === 'metadata-relation' &&
                          [
                            'metadata.relation.list',
                            'metadata.relation.create',
                            'metadata.relation.read',
                            'metadata.relation.update',
                            'metadata.relation.delete',
                          ].includes(action)) ||
                        (resourceType === 'authorization-resource' &&
                          [
                            'authorization.scope.read',
                            'authorization.role.create',
                            'authorization.role.update',
                            'authorization.role.assign',
                            'authorization.policy.create',
                            'authorization.policy.activate',
                            'authorization.relationship.manage',
                          ].includes(action)),
                    },
                    transactions,
                    attributes,
                  ),
                inject: [
                  AUTHORIZATION_REPOSITORY,
                  AUTHORIZATION_SCOPE_ACCESS,
                  AUTHORIZATION_TRANSACTION_MANAGER,
                  AUTHORIZATION_ATTRIBUTE_PROVIDER,
                ],
              },
              {
                provide: AUTHORIZATION_ATTRIBUTE_PROVIDER,
                useClass: ApiAuthorizationAttributesProvider,
              },
              {
                provide: RecordEngine,
                useFactory: (
                  metadataProvider: RecordMetadataProvider,
                  repository: RecordRepository,
                  authorization: RecordAuthorizationPort,
                  outbox: RecordOutboxPort,
                ) =>
                  new RecordEngine(
                    metadataProvider,
                    repository,
                    authorization,
                    outbox,
                  ),
                inject: [
                  RECORD_METADATA_PROVIDER,
                  RECORD_REPOSITORY,
                  RECORD_AUTHORIZATION,
                  RECORD_OUTBOX,
                ],
              },
            ]
          : []),
        {
          provide: APP_FILTER,
          useClass: GlobalExceptionFilter,
        },
      ],
    };
  }
}
