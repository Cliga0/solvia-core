import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import {
  ACCOUNT_REPOSITORY,
  IDENTITY_ACCESS_TRANSACTION_MANAGER,
  MEMBERSHIP_REPOSITORY,
  ORGANIZATION_REPOSITORY,
  WORKSPACE_REPOSITORY,
} from '@solvia/identity-access';

import {
  AccountEmailEntity,
  AccountEntity,
  OrganizationEntity,
  OrganizationMembershipEntity,
  WorkspaceEntity,
  WorkspaceMembershipEntity,
} from './identity-access.entities';
import {
  PostgresAccountRepository,
  PostgresMembershipRepository,
  PostgresOrganizationRepository,
  PostgresWorkspaceRepository,
} from './postgres-identity-access.repository';
import { PostgresIdentityAccessTransactionManager } from './postgres-identity-access.transaction';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      AccountEntity,
      AccountEmailEntity,
      OrganizationEntity,
      WorkspaceEntity,
      OrganizationMembershipEntity,
      WorkspaceMembershipEntity,
    ]),
  ],
  providers: [
    PostgresAccountRepository,
    PostgresOrganizationRepository,
    PostgresWorkspaceRepository,
    PostgresMembershipRepository,
    PostgresIdentityAccessTransactionManager,
    { provide: ACCOUNT_REPOSITORY, useExisting: PostgresAccountRepository },
    {
      provide: ORGANIZATION_REPOSITORY,
      useExisting: PostgresOrganizationRepository,
    },
    { provide: WORKSPACE_REPOSITORY, useExisting: PostgresWorkspaceRepository },
    {
      provide: MEMBERSHIP_REPOSITORY,
      useExisting: PostgresMembershipRepository,
    },
    {
      provide: IDENTITY_ACCESS_TRANSACTION_MANAGER,
      useExisting: PostgresIdentityAccessTransactionManager,
    },
  ],
  exports: [
    ACCOUNT_REPOSITORY,
    ORGANIZATION_REPOSITORY,
    WORKSPACE_REPOSITORY,
    MEMBERSHIP_REPOSITORY,
    IDENTITY_ACCESS_TRANSACTION_MANAGER,
  ],
})
export class IdentityAccessPersistenceModule {}
