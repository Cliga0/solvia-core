import {
  Account,
  AccountEmail,
  Organization,
  Workspace,
  WorkspaceMembership,
} from '../domain/identity-access.types';
import { IdentityAccessService } from './identity-access.service';
import {
  IDENTITY_ACCESS_TRANSACTION_BRAND,
  AccountRepository,
  IdentityAccessTransaction,
  IdentityAccessTransactionManager,
  MembershipRepository,
  OrganizationRepository,
  WorkspaceRepository,
} from './identity-access.ports';

const accountId = '20000000-0000-4000-8000-000000000001';
const emailId = '20000000-0000-4000-8000-000000000002';
const organizationId = '20000000-0000-4000-8000-000000000003';
const workspaceId = '20000000-0000-4000-8000-000000000004';
const now = new Date('2026-02-03T04:05:06.000Z');

describe('IdentityAccessService', () => {
  function createService(account: Account) {
    const transaction: IdentityAccessTransaction = {
      [IDENTITY_ACCESS_TRANSACTION_BRAND]: true,
    };
    const transactions: IdentityAccessTransactionManager = {
      async transaction<T>(
        work: (tx: IdentityAccessTransaction) => Promise<T>,
      ) {
        return await work(transaction);
      },
    };
    const accounts: AccountRepository = {
      async create(
        _tx: IdentityAccessTransaction,
        _account: Account,
        _email: AccountEmail,
      ) {},
      async findForUpdate() {
        return account;
      },
      async createEmail() {},
      async findEmailForUpdate() {
        return null;
      },
      async saveAccount() {},
      async saveEmail() {},
    };
    const organization = Organization.create({
      id: organizationId,
      name: 'Example organization',
      type: 'STANDARD',
      now,
    });
    const organizations: OrganizationRepository = {
      async create() {},
      async findForUpdate() {
        return organization;
      },
      async save() {},
    };
    let workspaceFindCount = 0;
    const workspace = Workspace.create({
      id: workspaceId,
      organizationId,
      name: 'Shared workspace',
      now,
    });
    const workspaces: WorkspaceRepository = {
      async create() {},
      async findForUpdate() {
        workspaceFindCount += 1;
        return workspace;
      },
      async save() {},
    };
    let createdWorkspaceMembership: WorkspaceMembership | undefined;
    const memberships: MembershipRepository = {
      async createOrganizationMembership() {
        throw new Error('Organization membership should not be required');
      },
      async findOrganizationMembership() {
        return null;
      },
      async findOrganizationMembershipForUpdate() {
        return null;
      },
      async saveOrganizationMembership() {},
      async createWorkspaceMembership(_tx, membership) {
        createdWorkspaceMembership = membership;
      },
      async findWorkspaceMembership() {
        return null;
      },
      async findWorkspaceMembershipForUpdate() {
        return null;
      },
      async saveWorkspaceMembership() {},
    };

    return {
      service: new IdentityAccessService(
        transactions,
        accounts,
        organizations,
        workspaces,
        memberships,
      ),
      get workspaceFindCount() {
        return workspaceFindCount;
      },
      get createdWorkspaceMembership() {
        return createdWorkspaceMembership;
      },
    };
  }

  it('allows direct workspace membership without organization membership', async () => {
    const account = Account.rehydrate({
      id: accountId,
      primaryEmailId: emailId,
      status: 'ACTIVE',
      deactivatedAt: null,
      createdAt: now,
      updatedAt: now,
      version: 2,
    });
    const fixture = createService(account);

    const membership = await fixture.service.addWorkspaceMembership(
      accountId,
      workspaceId,
    );

    expect(membership.status).toBe('ACTIVE');
    expect(fixture.createdWorkspaceMembership).toBe(membership);
  });

  it('rejects inactive accounts before looking up or changing workspace membership', async () => {
    const account = Account.rehydrate({
      id: accountId,
      primaryEmailId: emailId,
      status: 'SUSPENDED',
      deactivatedAt: now,
      createdAt: now,
      updatedAt: now,
      version: 3,
    });
    const fixture = createService(account);

    await expect(
      fixture.service.addWorkspaceMembership(accountId, workspaceId),
    ).rejects.toMatchObject({ code: 'INVALID_STATE' });
    expect(fixture.workspaceFindCount).toBe(0);
    expect(fixture.createdWorkspaceMembership).toBeUndefined();
  });
});
