import { randomUUID } from 'node:crypto';

import { IdentityAccessError } from '../domain/identity-access.error';
import {
  Account,
  AccountEmail,
  MembershipStatus,
  Organization,
  OrganizationMembership,
  OrganizationType,
  Workspace,
  WorkspaceMembership,
  assertUuid,
  normalizeEmail,
} from '../domain/identity-access.types';
import {
  AccountRepository,
  IdentityAccessTransactionManager,
  MembershipRepository,
  OrganizationRepository,
  WorkspaceRepository,
} from './identity-access.ports';

export class IdentityAccessService {
  constructor(
    private readonly transactions: IdentityAccessTransactionManager,
    private readonly accounts: AccountRepository,
    private readonly organizations: OrganizationRepository,
    private readonly workspaces: WorkspaceRepository,
    private readonly memberships: MembershipRepository,
  ) {}

  async createAccount(emailAddress: string): Promise<Account> {
    const now = new Date();
    const accountId = randomUUID();
    const email = AccountEmail.create({
      id: randomUUID(),
      accountId,
      email: normalizeEmail(emailAddress),
      now,
    });
    const account = Account.create({
      id: accountId,
      primaryEmailId: email.id,
      now,
    });

    await this.transactions.transaction(async (transaction) => {
      await this.accounts.create(transaction, account, email);
    });

    return account;
  }

  async addAccountEmail(
    accountId: string,
    emailAddress: string,
  ): Promise<AccountEmail> {
    assertUuid(accountId, 'accountId');
    const now = new Date();
    const email = AccountEmail.create({
      id: randomUUID(),
      accountId,
      email: normalizeEmail(emailAddress),
      now,
    });

    await this.transactions.transaction(async (transaction) => {
      const account = await this.requireAccountForUpdate(
        transaction,
        accountId,
      );
      account.assertCanAddEmail();
      await this.accounts.createEmail(transaction, email);
    });

    return email;
  }

  async verifyAccountEmail(
    accountId: string,
    emailId: string,
  ): Promise<Account> {
    assertUuid(accountId, 'accountId');
    assertUuid(emailId, 'emailId');

    return await this.transactions.transaction(async (transaction) => {
      const account = await this.requireAccountForUpdate(
        transaction,
        accountId,
      );
      const email = await this.accounts.findEmailForUpdate(
        transaction,
        accountId,
        emailId,
      );
      if (!email) {
        throw new IdentityAccessError(
          'NOT_FOUND',
          'Account email was not found',
        );
      }

      const verifiedEmail = email.verify(new Date());
      if (verifiedEmail !== email) {
        await this.accounts.saveEmail(
          transaction,
          verifiedEmail,
          email.version,
        );
      }

      const updatedAccount = account.verifyEmail(
        email.id,
        verifiedEmail.verifiedAt!,
      );
      if (updatedAccount !== account) {
        await this.accounts.saveAccount(
          transaction,
          updatedAccount,
          account.version,
        );
      }

      return updatedAccount;
    });
  }

  async suspendAccount(accountId: string): Promise<Account> {
    assertUuid(accountId, 'accountId');

    return await this.transactions.transaction(async (transaction) => {
      const account = await this.requireAccountForUpdate(
        transaction,
        accountId,
      );
      const suspended = account.suspend(new Date());
      await this.accounts.saveAccount(transaction, suspended, account.version);
      return suspended;
    });
  }

  async reactivateAccount(accountId: string): Promise<Account> {
    assertUuid(accountId, 'accountId');

    return await this.transactions.transaction(async (transaction) => {
      const account = await this.requireAccountForUpdate(
        transaction,
        accountId,
      );
      const reactivated = account.reactivate(new Date());
      await this.accounts.saveAccount(
        transaction,
        reactivated,
        account.version,
      );
      return reactivated;
    });
  }

  async disableAccount(accountId: string): Promise<Account> {
    assertUuid(accountId, 'accountId');

    return await this.transactions.transaction(async (transaction) => {
      const account = await this.requireAccountForUpdate(
        transaction,
        accountId,
      );
      const disabled = account.disable(new Date());
      if (disabled !== account) {
        await this.accounts.saveAccount(transaction, disabled, account.version);
      }
      return disabled;
    });
  }

  async createOrganization(
    name: string,
    type: OrganizationType = 'STANDARD',
  ): Promise<Organization> {
    const organization = Organization.create({
      id: randomUUID(),
      name,
      type,
      now: new Date(),
    });

    await this.transactions.transaction(async (transaction) => {
      await this.organizations.create(transaction, organization);
    });

    return organization;
  }

  async transitionOrganization(
    organizationId: string,
    status: 'ACTIVE' | 'SUSPENDED' | 'ARCHIVED',
  ): Promise<Organization> {
    assertUuid(organizationId, 'organizationId');

    return await this.transactions.transaction(async (transaction) => {
      const organization = await this.requireOrganizationForUpdate(
        transaction,
        organizationId,
      );
      const updated = organization.transition(status, new Date());
      if (updated !== organization) {
        await this.organizations.save(
          transaction,
          updated,
          organization.version,
        );
      }
      return updated;
    });
  }

  async createWorkspace(
    organizationId: string,
    name: string,
  ): Promise<Workspace> {
    assertUuid(organizationId, 'organizationId');

    return await this.transactions.transaction(async (transaction) => {
      const organization = await this.requireOrganizationForUpdate(
        transaction,
        organizationId,
      );
      if (organization.status !== 'ACTIVE') {
        throw new IdentityAccessError(
          'INVALID_STATE',
          'A workspace can only be created in an active organization',
        );
      }

      const workspace = Workspace.create({
        id: randomUUID(),
        organizationId,
        name,
        now: new Date(),
      });
      await this.workspaces.create(transaction, workspace);
      return workspace;
    });
  }

  async transitionWorkspace(
    workspaceId: string,
    status: 'ACTIVE' | 'SUSPENDED' | 'ARCHIVED',
  ): Promise<Workspace> {
    assertUuid(workspaceId, 'workspaceId');

    return await this.transactions.transaction(async (transaction) => {
      const workspace = await this.requireWorkspaceForUpdate(
        transaction,
        workspaceId,
      );
      const organization = await this.requireOrganizationForUpdate(
        transaction,
        workspace.organizationId,
      );
      if (status === 'ACTIVE' && organization.status !== 'ACTIVE') {
        throw new IdentityAccessError(
          'INVALID_STATE',
          'A workspace cannot be reactivated while its organization is inactive',
        );
      }

      const updated = workspace.transition(status, new Date());
      if (updated !== workspace) {
        await this.workspaces.save(transaction, updated, workspace.version);
      }
      return updated;
    });
  }

  async addOrganizationMembership(
    accountId: string,
    organizationId: string,
  ): Promise<OrganizationMembership> {
    assertUuid(accountId, 'accountId');
    assertUuid(organizationId, 'organizationId');

    return await this.transactions.transaction(async (transaction) => {
      const account = await this.requireAccountForUpdate(
        transaction,
        accountId,
      );
      account.assertCanJoinTenancy();
      const organization = await this.requireOrganizationForUpdate(
        transaction,
        organizationId,
      );
      if (organization.status !== 'ACTIVE') {
        throw new IdentityAccessError(
          'INVALID_STATE',
          'Only an active organization can accept a membership',
        );
      }

      const membership = OrganizationMembership.create({
        id: randomUUID(),
        accountId,
        organizationId,
        now: new Date(),
      });
      await this.memberships.createOrganizationMembership(
        transaction,
        membership,
      );
      return membership;
    });
  }

  async addWorkspaceMembership(
    accountId: string,
    workspaceId: string,
  ): Promise<WorkspaceMembership> {
    assertUuid(accountId, 'accountId');
    assertUuid(workspaceId, 'workspaceId');

    return await this.transactions.transaction(async (transaction) => {
      const account = await this.requireAccountForUpdate(
        transaction,
        accountId,
      );
      account.assertCanJoinTenancy();
      const workspace = await this.requireWorkspaceForUpdate(
        transaction,
        workspaceId,
      );
      const organization = await this.requireOrganizationForUpdate(
        transaction,
        workspace.organizationId,
      );
      if (workspace.status !== 'ACTIVE' || organization.status !== 'ACTIVE') {
        throw new IdentityAccessError(
          'INVALID_STATE',
          'Only an active workspace in an active organization can accept a membership',
        );
      }

      const membership = WorkspaceMembership.create({
        id: randomUUID(),
        accountId,
        workspaceId,
        now: new Date(),
      });
      await this.memberships.createWorkspaceMembership(transaction, membership);
      return membership;
    });
  }

  async transitionOrganizationMembership(
    membershipId: string,
    status: MembershipStatus,
  ): Promise<OrganizationMembership> {
    assertUuid(membershipId, 'membershipId');

    return await this.transactions.transaction(async (transaction) => {
      const current = await this.memberships.findOrganizationMembership(
        transaction,
        membershipId,
      );
      if (!current) {
        throw new IdentityAccessError(
          'NOT_FOUND',
          'Organization membership was not found',
        );
      }
      const account = await this.requireAccountForUpdate(
        transaction,
        current.accountId,
      );
      const organization = await this.requireOrganizationForUpdate(
        transaction,
        current.organizationId,
      );
      const membership =
        await this.memberships.findOrganizationMembershipForUpdate(
          transaction,
          membershipId,
        );
      if (!membership) {
        throw new IdentityAccessError(
          'NOT_FOUND',
          'Organization membership was not found',
        );
      }
      if (
        status === 'ACTIVE' &&
        (account.status !== 'ACTIVE' || organization.status !== 'ACTIVE')
      ) {
        throw new IdentityAccessError(
          'INVALID_STATE',
          'Membership cannot be reactivated while its account or organization is inactive',
        );
      }

      const updated = membership.transition(status, new Date());
      if (updated !== membership) {
        await this.memberships.saveOrganizationMembership(
          transaction,
          updated,
          membership.version,
        );
      }
      return updated;
    });
  }

  async transitionWorkspaceMembership(
    membershipId: string,
    status: MembershipStatus,
  ): Promise<WorkspaceMembership> {
    assertUuid(membershipId, 'membershipId');

    return await this.transactions.transaction(async (transaction) => {
      const current = await this.memberships.findWorkspaceMembership(
        transaction,
        membershipId,
      );
      if (!current) {
        throw new IdentityAccessError(
          'NOT_FOUND',
          'Workspace membership was not found',
        );
      }
      const account = await this.requireAccountForUpdate(
        transaction,
        current.accountId,
      );
      const workspace = await this.requireWorkspaceForUpdate(
        transaction,
        current.workspaceId,
      );
      const organization = await this.requireOrganizationForUpdate(
        transaction,
        workspace.organizationId,
      );
      const membership =
        await this.memberships.findWorkspaceMembershipForUpdate(
          transaction,
          membershipId,
        );
      if (!membership) {
        throw new IdentityAccessError(
          'NOT_FOUND',
          'Workspace membership was not found',
        );
      }
      if (
        status === 'ACTIVE' &&
        (account.status !== 'ACTIVE' ||
          workspace.status !== 'ACTIVE' ||
          organization.status !== 'ACTIVE')
      ) {
        throw new IdentityAccessError(
          'INVALID_STATE',
          'Membership cannot be reactivated while its account or tenancy is inactive',
        );
      }

      const updated = membership.transition(status, new Date());
      if (updated !== membership) {
        await this.memberships.saveWorkspaceMembership(
          transaction,
          updated,
          membership.version,
        );
      }
      return updated;
    });
  }

  private async requireAccountForUpdate(
    transaction: Parameters<AccountRepository['findForUpdate']>[0],
    accountId: string,
  ): Promise<Account> {
    const account = await this.accounts.findForUpdate(transaction, accountId);
    if (!account) {
      throw new IdentityAccessError('NOT_FOUND', 'Account was not found');
    }
    return account;
  }

  private async requireOrganizationForUpdate(
    transaction: Parameters<OrganizationRepository['findForUpdate']>[0],
    organizationId: string,
  ): Promise<Organization> {
    const organization = await this.organizations.findForUpdate(
      transaction,
      organizationId,
    );
    if (!organization) {
      throw new IdentityAccessError('NOT_FOUND', 'Organization was not found');
    }
    return organization;
  }

  private async requireWorkspaceForUpdate(
    transaction: Parameters<WorkspaceRepository['findForUpdate']>[0],
    workspaceId: string,
  ): Promise<Workspace> {
    const workspace = await this.workspaces.findForUpdate(
      transaction,
      workspaceId,
    );
    if (!workspace) {
      throw new IdentityAccessError('NOT_FOUND', 'Workspace was not found');
    }
    return workspace;
  }
}
