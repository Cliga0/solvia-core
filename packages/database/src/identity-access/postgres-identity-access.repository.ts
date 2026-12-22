import { Injectable } from '@nestjs/common';
import {
  Account,
  AccountEmail,
  AccountRepository,
  IdentityAccessError,
  IdentityAccessTransaction,
  MembershipRepository,
  Organization,
  OrganizationMembership,
  OrganizationRepository,
  Workspace,
  WorkspaceMembership,
  WorkspaceRepository,
} from '@solvia/identity-access';
import { FindOptionsWhere, Repository } from 'typeorm';
import { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';

import {
  AccountEmailEntity,
  AccountEntity,
  OrganizationEntity,
  OrganizationMembershipEntity,
  WorkspaceEntity,
  WorkspaceMembershipEntity,
} from './identity-access.entities';
import {
  getPostgresIdentityAccessManager,
  mapIdentityPersistenceError,
} from './postgres-identity-access.transaction';

@Injectable()
export class PostgresAccountRepository implements AccountRepository {
  async create(
    transaction: IdentityAccessTransaction,
    account: Account,
    primaryEmail: AccountEmail,
  ): Promise<void> {
    await this.run(async () => {
      if (
        primaryEmail.accountId !== account.id ||
        primaryEmail.id !== account.primaryEmailId
      ) {
        throw new IdentityAccessError(
          'INVALID_INPUT',
          'The primary email must belong to the account',
        );
      }
      const manager = getPostgresIdentityAccessManager(transaction);
      await manager.getRepository(AccountEntity).insert(toAccountRow(account));
      await manager
        .getRepository(AccountEmailEntity)
        .insert(toAccountEmailRow(primaryEmail));
    });
  }

  async findForUpdate(
    transaction: IdentityAccessTransaction,
    accountId: string,
  ): Promise<Account | null> {
    return await this.run(async () => {
      const row = await getPostgresIdentityAccessManager(transaction)
        .getRepository(AccountEntity)
        .findOne({
          where: { id: accountId },
          lock: { mode: 'pessimistic_write' },
        });
      return row ? Account.rehydrate(row) : null;
    });
  }

  async createEmail(
    transaction: IdentityAccessTransaction,
    email: AccountEmail,
  ): Promise<void> {
    await this.run(async () => {
      await getPostgresIdentityAccessManager(transaction)
        .getRepository(AccountEmailEntity)
        .insert(toAccountEmailRow(email));
    });
  }

  async findEmailForUpdate(
    transaction: IdentityAccessTransaction,
    accountId: string,
    emailId: string,
  ): Promise<AccountEmail | null> {
    return await this.run(async () => {
      const row = await getPostgresIdentityAccessManager(transaction)
        .getRepository(AccountEmailEntity)
        .findOne({
          where: { id: emailId, accountId },
          lock: { mode: 'pessimistic_write' },
        });
      return row ? AccountEmail.rehydrate(row) : null;
    });
  }

  async saveAccount(
    transaction: IdentityAccessTransaction,
    account: Account,
    expectedVersion: number,
  ): Promise<void> {
    await this.run(async () => {
      await updateVersioned(
        getPostgresIdentityAccessManager(transaction).getRepository(
          AccountEntity,
        ),
        account.id,
        expectedVersion,
        account.version,
        {
          primaryEmailId: account.primaryEmailId,
          status: account.status,
          deactivatedAt: account.deactivatedAt,
          updatedAt: account.updatedAt,
        },
      );
    });
  }

  async saveEmail(
    transaction: IdentityAccessTransaction,
    email: AccountEmail,
    expectedVersion: number,
  ): Promise<void> {
    await this.run(async () => {
      await updateVersioned(
        getPostgresIdentityAccessManager(transaction).getRepository(
          AccountEmailEntity,
        ),
        email.id,
        expectedVersion,
        email.version,
        { verifiedAt: email.verifiedAt, updatedAt: email.updatedAt },
      );
    });
  }

  private async run<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      throw mapIdentityPersistenceError(error);
    }
  }
}

@Injectable()
export class PostgresOrganizationRepository implements OrganizationRepository {
  async create(
    transaction: IdentityAccessTransaction,
    organization: Organization,
  ): Promise<void> {
    await this.run(async () => {
      await getPostgresIdentityAccessManager(transaction)
        .getRepository(OrganizationEntity)
        .insert(toOrganizationRow(organization));
    });
  }

  async findForUpdate(
    transaction: IdentityAccessTransaction,
    organizationId: string,
  ): Promise<Organization | null> {
    return await this.run(async () => {
      const row = await getPostgresIdentityAccessManager(transaction)
        .getRepository(OrganizationEntity)
        .findOne({
          where: { id: organizationId },
          lock: { mode: 'pessimistic_write' },
        });
      return row ? Organization.rehydrate(row) : null;
    });
  }

  async save(
    transaction: IdentityAccessTransaction,
    organization: Organization,
    expectedVersion: number,
  ): Promise<void> {
    await this.run(async () => {
      await updateVersioned(
        getPostgresIdentityAccessManager(transaction).getRepository(
          OrganizationEntity,
        ),
        organization.id,
        expectedVersion,
        organization.version,
        {
          name: organization.name,
          type: organization.type,
          status: organization.status,
          updatedAt: organization.updatedAt,
        },
      );
    });
  }

  private async run<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      throw mapIdentityPersistenceError(error);
    }
  }
}

@Injectable()
export class PostgresWorkspaceRepository implements WorkspaceRepository {
  async create(
    transaction: IdentityAccessTransaction,
    workspace: Workspace,
  ): Promise<void> {
    await this.run(async () => {
      await getPostgresIdentityAccessManager(transaction)
        .getRepository(WorkspaceEntity)
        .insert(toWorkspaceRow(workspace));
    });
  }

  async findForUpdate(
    transaction: IdentityAccessTransaction,
    workspaceId: string,
  ): Promise<Workspace | null> {
    return await this.run(async () => {
      const row = await getPostgresIdentityAccessManager(transaction)
        .getRepository(WorkspaceEntity)
        .findOne({
          where: { id: workspaceId },
          lock: { mode: 'pessimistic_write' },
        });
      return row ? Workspace.rehydrate(row) : null;
    });
  }

  async save(
    transaction: IdentityAccessTransaction,
    workspace: Workspace,
    expectedVersion: number,
  ): Promise<void> {
    await this.run(async () => {
      await updateVersioned(
        getPostgresIdentityAccessManager(transaction).getRepository(
          WorkspaceEntity,
        ),
        workspace.id,
        expectedVersion,
        workspace.version,
        {
          organizationId: workspace.organizationId,
          name: workspace.name,
          status: workspace.status,
          updatedAt: workspace.updatedAt,
        },
      );
    });
  }

  private async run<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      throw mapIdentityPersistenceError(error);
    }
  }
}

@Injectable()
export class PostgresMembershipRepository implements MembershipRepository {
  async createOrganizationMembership(
    transaction: IdentityAccessTransaction,
    membership: OrganizationMembership,
  ): Promise<void> {
    await this.run(async () => {
      await getPostgresIdentityAccessManager(transaction)
        .getRepository(OrganizationMembershipEntity)
        .insert(toOrganizationMembershipRow(membership));
    });
  }

  async findOrganizationMembership(
    transaction: IdentityAccessTransaction,
    membershipId: string,
  ): Promise<OrganizationMembership | null> {
    return await this.run(async () => {
      const row = await getPostgresIdentityAccessManager(transaction)
        .getRepository(OrganizationMembershipEntity)
        .findOneBy({ id: membershipId });
      return row ? OrganizationMembership.rehydrate(row) : null;
    });
  }

  async findOrganizationMembershipForUpdate(
    transaction: IdentityAccessTransaction,
    membershipId: string,
  ): Promise<OrganizationMembership | null> {
    return await this.run(async () => {
      const row = await getPostgresIdentityAccessManager(transaction)
        .getRepository(OrganizationMembershipEntity)
        .findOne({
          where: { id: membershipId },
          lock: { mode: 'pessimistic_write' },
        });
      return row ? OrganizationMembership.rehydrate(row) : null;
    });
  }

  async saveOrganizationMembership(
    transaction: IdentityAccessTransaction,
    membership: OrganizationMembership,
    expectedVersion: number,
  ): Promise<void> {
    await this.run(async () => {
      await updateVersioned(
        getPostgresIdentityAccessManager(transaction).getRepository(
          OrganizationMembershipEntity,
        ),
        membership.id,
        expectedVersion,
        membership.version,
        { status: membership.status, updatedAt: membership.updatedAt },
      );
    });
  }

  async createWorkspaceMembership(
    transaction: IdentityAccessTransaction,
    membership: WorkspaceMembership,
  ): Promise<void> {
    await this.run(async () => {
      await getPostgresIdentityAccessManager(transaction)
        .getRepository(WorkspaceMembershipEntity)
        .insert(toWorkspaceMembershipRow(membership));
    });
  }

  async findWorkspaceMembership(
    transaction: IdentityAccessTransaction,
    membershipId: string,
  ): Promise<WorkspaceMembership | null> {
    return await this.run(async () => {
      const row = await getPostgresIdentityAccessManager(transaction)
        .getRepository(WorkspaceMembershipEntity)
        .findOneBy({ id: membershipId });
      return row ? WorkspaceMembership.rehydrate(row) : null;
    });
  }

  async findWorkspaceMembershipForUpdate(
    transaction: IdentityAccessTransaction,
    membershipId: string,
  ): Promise<WorkspaceMembership | null> {
    return await this.run(async () => {
      const row = await getPostgresIdentityAccessManager(transaction)
        .getRepository(WorkspaceMembershipEntity)
        .findOne({
          where: { id: membershipId },
          lock: { mode: 'pessimistic_write' },
        });
      return row ? WorkspaceMembership.rehydrate(row) : null;
    });
  }

  async saveWorkspaceMembership(
    transaction: IdentityAccessTransaction,
    membership: WorkspaceMembership,
    expectedVersion: number,
  ): Promise<void> {
    await this.run(async () => {
      await updateVersioned(
        getPostgresIdentityAccessManager(transaction).getRepository(
          WorkspaceMembershipEntity,
        ),
        membership.id,
        expectedVersion,
        membership.version,
        { status: membership.status, updatedAt: membership.updatedAt },
      );
    });
  }

  private async run<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      throw mapIdentityPersistenceError(error);
    }
  }
}

async function updateVersioned<T extends { id: string; version: number }>(
  repository: Repository<T>,
  id: string,
  expectedVersion: number,
  nextVersion: number,
  changes: QueryDeepPartialEntity<T>,
): Promise<void> {
  if (
    !Number.isSafeInteger(expectedVersion) ||
    expectedVersion < 1 ||
    nextVersion !== expectedVersion + 1
  ) {
    throw new IdentityAccessError(
      'PERSISTENCE_ERROR',
      'Version update does not match the expected transition',
    );
  }
  const result = await repository.update(
    { id, version: expectedVersion } as FindOptionsWhere<T>,
    { ...changes, version: nextVersion } as QueryDeepPartialEntity<T>,
  );
  if (result.affected !== 1) {
    throw new IdentityAccessError(
      'VERSION_CONFLICT',
      'The identity or tenancy record changed concurrently',
    );
  }
}

function toAccountRow(account: Account): Partial<AccountEntity> {
  return {
    id: account.id,
    primaryEmailId: account.primaryEmailId,
    status: account.status,
    deactivatedAt: account.deactivatedAt,
    version: account.version,
    createdAt: account.createdAt,
    updatedAt: account.updatedAt,
  };
}

function toAccountEmailRow(email: AccountEmail): Partial<AccountEmailEntity> {
  return {
    id: email.id,
    accountId: email.accountId,
    normalizedEmail: email.normalizedEmail,
    verifiedAt: email.verifiedAt,
    version: email.version,
    createdAt: email.createdAt,
    updatedAt: email.updatedAt,
  };
}

function toOrganizationRow(
  organization: Organization,
): Partial<OrganizationEntity> {
  return {
    id: organization.id,
    name: organization.name,
    type: organization.type,
    status: organization.status,
    version: organization.version,
    createdAt: organization.createdAt,
    updatedAt: organization.updatedAt,
  };
}

function toWorkspaceRow(workspace: Workspace): Partial<WorkspaceEntity> {
  return {
    id: workspace.id,
    organizationId: workspace.organizationId,
    name: workspace.name,
    status: workspace.status,
    version: workspace.version,
    createdAt: workspace.createdAt,
    updatedAt: workspace.updatedAt,
  };
}

function toOrganizationMembershipRow(
  membership: OrganizationMembership,
): Partial<OrganizationMembershipEntity> {
  return {
    id: membership.id,
    accountId: membership.accountId,
    organizationId: membership.organizationId,
    status: membership.status,
    version: membership.version,
    createdAt: membership.createdAt,
    updatedAt: membership.updatedAt,
  };
}

function toWorkspaceMembershipRow(
  membership: WorkspaceMembership,
): Partial<WorkspaceMembershipEntity> {
  return {
    id: membership.id,
    accountId: membership.accountId,
    workspaceId: membership.workspaceId,
    status: membership.status,
    version: membership.version,
    createdAt: membership.createdAt,
    updatedAt: membership.updatedAt,
  };
}
