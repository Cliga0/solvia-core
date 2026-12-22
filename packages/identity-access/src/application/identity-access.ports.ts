import {
  Account,
  AccountEmail,
  Organization,
  OrganizationMembership,
  Workspace,
  WorkspaceMembership,
} from '../domain/identity-access.types';

export const IDENTITY_ACCESS_TRANSACTION_BRAND: unique symbol = Symbol(
  'IDENTITY_ACCESS_TRANSACTION_BRAND',
);
export const ACCOUNT_REPOSITORY = Symbol('ACCOUNT_REPOSITORY');
export const ORGANIZATION_REPOSITORY = Symbol('ORGANIZATION_REPOSITORY');
export const WORKSPACE_REPOSITORY = Symbol('WORKSPACE_REPOSITORY');
export const MEMBERSHIP_REPOSITORY = Symbol('MEMBERSHIP_REPOSITORY');
export const IDENTITY_ACCESS_TRANSACTION_MANAGER = Symbol(
  'IDENTITY_ACCESS_TRANSACTION_MANAGER',
);

export interface IdentityAccessTransaction {
  readonly [IDENTITY_ACCESS_TRANSACTION_BRAND]: true;
}

export interface IdentityAccessTransactionManager {
  transaction<T>(
    work: (transaction: IdentityAccessTransaction) => Promise<T>,
  ): Promise<T>;
}

export interface AccountRepository {
  create(
    transaction: IdentityAccessTransaction,
    account: Account,
    primaryEmail: AccountEmail,
  ): Promise<void>;
  findForUpdate(
    transaction: IdentityAccessTransaction,
    accountId: string,
  ): Promise<Account | null>;
  createEmail(
    transaction: IdentityAccessTransaction,
    email: AccountEmail,
  ): Promise<void>;
  findEmailForUpdate(
    transaction: IdentityAccessTransaction,
    accountId: string,
    emailId: string,
  ): Promise<AccountEmail | null>;
  saveAccount(
    transaction: IdentityAccessTransaction,
    account: Account,
    expectedVersion: number,
  ): Promise<void>;
  saveEmail(
    transaction: IdentityAccessTransaction,
    email: AccountEmail,
    expectedVersion: number,
  ): Promise<void>;
}

export interface OrganizationRepository {
  create(
    transaction: IdentityAccessTransaction,
    organization: Organization,
  ): Promise<void>;
  findForUpdate(
    transaction: IdentityAccessTransaction,
    organizationId: string,
  ): Promise<Organization | null>;
  save(
    transaction: IdentityAccessTransaction,
    organization: Organization,
    expectedVersion: number,
  ): Promise<void>;
}

export interface WorkspaceRepository {
  create(
    transaction: IdentityAccessTransaction,
    workspace: Workspace,
  ): Promise<void>;
  findForUpdate(
    transaction: IdentityAccessTransaction,
    workspaceId: string,
  ): Promise<Workspace | null>;
  save(
    transaction: IdentityAccessTransaction,
    workspace: Workspace,
    expectedVersion: number,
  ): Promise<void>;
}

export interface MembershipRepository {
  createOrganizationMembership(
    transaction: IdentityAccessTransaction,
    membership: OrganizationMembership,
  ): Promise<void>;
  findOrganizationMembership(
    transaction: IdentityAccessTransaction,
    membershipId: string,
  ): Promise<OrganizationMembership | null>;
  findOrganizationMembershipForUpdate(
    transaction: IdentityAccessTransaction,
    membershipId: string,
  ): Promise<OrganizationMembership | null>;
  saveOrganizationMembership(
    transaction: IdentityAccessTransaction,
    membership: OrganizationMembership,
    expectedVersion: number,
  ): Promise<void>;
  createWorkspaceMembership(
    transaction: IdentityAccessTransaction,
    membership: WorkspaceMembership,
  ): Promise<void>;
  findWorkspaceMembership(
    transaction: IdentityAccessTransaction,
    membershipId: string,
  ): Promise<WorkspaceMembership | null>;
  findWorkspaceMembershipForUpdate(
    transaction: IdentityAccessTransaction,
    membershipId: string,
  ): Promise<WorkspaceMembership | null>;
  saveWorkspaceMembership(
    transaction: IdentityAccessTransaction,
    membership: WorkspaceMembership,
    expectedVersion: number,
  ): Promise<void>;
}
