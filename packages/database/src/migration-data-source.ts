import 'reflect-metadata';
import { config as loadDotEnv } from 'dotenv';
import { DataSource } from 'typeorm';

import { parseEnvironment } from '@solvia/shared';

import { CreateMetadataEngine1710000000000 } from './migrations/1710000000000-CreateMetadataEngine';
import { RemoveRedundantMetadataFieldIndex1710000001000 } from './migrations/1710000001000-RemoveRedundantMetadataFieldIndex';
import { CreateRecordEngineInfrastructure1710000002000 } from './migrations/1710000002000-CreateRecordEngineInfrastructure';
import { ProtectRecordMetadataReferences1710000003000 } from './migrations/1710000003000-ProtectRecordMetadataReferences';
import { CreateIdentityAccessCore1710000004000 } from './migrations/1710000004000-CreateIdentityAccessCore';
import { CreateAuthenticationSessions1710000005000 } from './migrations/1710000005000-CreateAuthenticationSessions';
import { CreateAuthorizationEngine1710000006000 } from './migrations/1710000006000-CreateAuthorizationEngine';
import { AddAuthorizationResourceBindings1710000007000 } from './migrations/1710000007000-AddAuthorizationResourceBindings';
import { BoundAuthenticationRateLimitStorage1710000008000 } from './migrations/1710000008000-BoundAuthenticationRateLimitStorage';
import { CreateAccountLifecycleTokens1710000009000 } from './migrations/1710000009000-CreateAccountLifecycleTokens';
import { CreateAuthenticationEmailOutbox1710000010000 } from './migrations/1710000010000-CreateAuthenticationEmailOutbox';
import {
  AccountEmailEntity,
  AccountEntity,
  OrganizationEntity,
  OrganizationMembershipEntity,
  WorkspaceEntity,
  WorkspaceMembershipEntity,
} from './identity-access/identity-access.entities';
import {
  AuthSessionEntity,
  AuthenticationRateLimitEntity,
  AccountLifecycleTokenEntity,
  AuthenticationEmailOutboxEntity,
  PasswordCredentialEntity,
  RefreshTokenEntity,
} from './identity-access/authentication.entities';
import {
  MetadataFieldEntity,
  MetadataObjectEntity,
  MetadataRelationEntity,
} from './metadata/metadata.entities';
import {
  AuthorizationPolicyEntity,
  AuthorizationPolicyRuleEntity,
  AuthorizationRelationshipEntity,
  AuthorizationRoleAssignmentEntity,
  AuthorizationRoleEntity,
  AuthorizationRolePermissionEntity,
  AuthorizationScopeRevisionEntity,
} from './authorization/authorization.entities';

loadDotEnv();

const environment = parseEnvironment(process.env);

if (!environment.DATABASE_ENABLED || !environment.DATABASE_URL) {
  throw new Error(
    'Set DATABASE_ENABLED=true and DATABASE_URL before running database migrations',
  );
}

export default new DataSource({
  type: 'postgres',
  url: environment.DATABASE_URL,
  entities: [
    MetadataObjectEntity,
    MetadataFieldEntity,
    MetadataRelationEntity,
    AccountEntity,
    AccountEmailEntity,
    OrganizationEntity,
    WorkspaceEntity,
    OrganizationMembershipEntity,
    WorkspaceMembershipEntity,
    PasswordCredentialEntity,
    AuthSessionEntity,
    RefreshTokenEntity,
    AuthenticationRateLimitEntity,
    AccountLifecycleTokenEntity,
    AuthenticationEmailOutboxEntity,
    AuthorizationRoleEntity,
    AuthorizationRolePermissionEntity,
    AuthorizationRoleAssignmentEntity,
    AuthorizationPolicyEntity,
    AuthorizationPolicyRuleEntity,
    AuthorizationRelationshipEntity,
    AuthorizationScopeRevisionEntity,
  ],
  migrations: [
    CreateMetadataEngine1710000000000,
    RemoveRedundantMetadataFieldIndex1710000001000,
    CreateRecordEngineInfrastructure1710000002000,
    ProtectRecordMetadataReferences1710000003000,
    CreateIdentityAccessCore1710000004000,
    CreateAuthenticationSessions1710000005000,
    CreateAuthorizationEngine1710000006000,
    AddAuthorizationResourceBindings1710000007000,
    BoundAuthenticationRateLimitStorage1710000008000,
    CreateAccountLifecycleTokens1710000009000,
    CreateAuthenticationEmailOutbox1710000010000,
  ],
  migrationsTableName: 'solvia_migrations',
  synchronize: false,
  migrationsRun: false,
});
