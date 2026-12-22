import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import {
  AUTHORIZATION_REPOSITORY,
  AUTHORIZATION_SCOPE_ACCESS,
  AUTHORIZATION_TRANSACTION_MANAGER,
} from '@solvia/authorization';

import { PostgresAuthorizationRepository } from './postgres-authorization.repository';
import { PostgresAuthorizationScopeAccess } from './postgres-authorization-scope-access';
import { PostgresAuthorizationTransactionManager } from './postgres-authorization.transaction';
import {
  AuthorizationPolicyEntity,
  AuthorizationPolicyRuleEntity,
  AuthorizationRelationshipEntity,
  AuthorizationRoleAssignmentEntity,
  AuthorizationRoleEntity,
  AuthorizationRolePermissionEntity,
  AuthorizationScopeRevisionEntity,
} from './authorization.entities';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      AuthorizationRoleEntity,
      AuthorizationRolePermissionEntity,
      AuthorizationRoleAssignmentEntity,
      AuthorizationPolicyEntity,
      AuthorizationPolicyRuleEntity,
      AuthorizationRelationshipEntity,
      AuthorizationScopeRevisionEntity,
    ]),
  ],
  providers: [
    PostgresAuthorizationRepository,
    PostgresAuthorizationScopeAccess,
    PostgresAuthorizationTransactionManager,
    {
      provide: AUTHORIZATION_REPOSITORY,
      useExisting: PostgresAuthorizationRepository,
    },
    {
      provide: AUTHORIZATION_SCOPE_ACCESS,
      useExisting: PostgresAuthorizationScopeAccess,
    },
    {
      provide: AUTHORIZATION_TRANSACTION_MANAGER,
      useExisting: PostgresAuthorizationTransactionManager,
    },
  ],
  exports: [
    AUTHORIZATION_REPOSITORY,
    AUTHORIZATION_SCOPE_ACCESS,
    AUTHORIZATION_TRANSACTION_MANAGER,
  ],
})
export class AuthorizationPersistenceModule {}
