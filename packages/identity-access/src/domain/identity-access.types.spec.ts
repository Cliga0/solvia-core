import {
  Account,
  AccountEmail,
  Organization,
  OrganizationMembership,
  Workspace,
  WorkspaceMembership,
  normalizeEmail,
} from './identity-access.types';
import { IdentityAccessError } from './identity-access.error';

const accountId = '10000000-0000-4000-8000-000000000001';
const emailId = '10000000-0000-4000-8000-000000000002';
const organizationId = '10000000-0000-4000-8000-000000000003';
const workspaceId = '10000000-0000-4000-8000-000000000004';
const membershipId = '10000000-0000-4000-8000-000000000005';
const now = new Date('2026-01-02T03:04:05.000Z');

describe('Identity and tenancy domain', () => {
  it('normalizes email consistently and rejects invalid addresses', () => {
    expect(normalizeEmail('  User.Name@Example.COM ')).toBe(
      'user.name@example.com',
    );
    expect(() => normalizeEmail('not-an-email')).toThrow(IdentityAccessError);
    expect(() => normalizeEmail('u@x')).toThrow(IdentityAccessError);
    expect(() => normalizeEmail('üser@example.com')).toThrow(
      IdentityAccessError,
    );
  });

  it('activates an account only when its primary email is verified', () => {
    const account = Account.create({
      id: accountId,
      primaryEmailId: emailId,
      now,
    });
    const secondaryEmail = AccountEmail.create({
      id: '10000000-0000-4000-8000-000000000006',
      accountId,
      email: 'secondary@example.com',
      now,
    });
    const primaryEmail = AccountEmail.create({
      id: emailId,
      accountId,
      email: 'primary@example.com',
      now,
    });

    expect(account.verifyEmail(secondaryEmail.id, now)).toBe(account);
    const verified = primaryEmail.verify(now);
    const active = account.verifyEmail(primaryEmail.id, verified.verifiedAt!);

    expect(verified.verifiedAt).toEqual(now);
    expect(active.status).toBe('ACTIVE');
    expect(active.version).toBe(2);
  });

  it('does not let inactive accounts join tenancy', () => {
    const active = Account.rehydrate({
      id: accountId,
      primaryEmailId: emailId,
      status: 'ACTIVE',
      deactivatedAt: null,
      createdAt: now,
      updatedAt: now,
      version: 2,
    });
    const suspended = active.suspend(now);

    expect(() => suspended.assertCanJoinTenancy()).toThrow(IdentityAccessError);
    expect(suspended.reactivate(now).status).toBe('ACTIVE');
    expect(() => suspended.disable(now).reactivate(now)).toThrow(
      IdentityAccessError,
    );
  });

  it('keeps organization and workspace lifecycle transitions explicit', () => {
    const organization = Organization.create({
      id: organizationId,
      name: '  Solvia  ',
      type: 'STANDARD',
      now,
    });
    const workspace = Workspace.create({
      id: workspaceId,
      organizationId,
      name: 'Operations',
      now,
    });

    expect(organization.name).toBe('Solvia');
    expect(workspace.organizationId).toBe(organization.id);
    expect(
      organization.transition('SUSPENDED', now).transition('ACTIVE', now)
        .status,
    ).toBe('ACTIVE');
    expect(() =>
      organization.transition('ARCHIVED', now).transition('ACTIVE', now),
    ).toThrow(IdentityAccessError);
  });

  it('makes revocation terminal while allowing a suspended membership to resume', () => {
    const organizationMembership = OrganizationMembership.create({
      id: membershipId,
      accountId,
      organizationId,
      now,
    });
    const workspaceMembership = WorkspaceMembership.create({
      id: '10000000-0000-4000-8000-000000000007',
      accountId,
      workspaceId,
      now,
    });

    expect(
      organizationMembership
        .transition('SUSPENDED', now)
        .transition('ACTIVE', now).status,
    ).toBe('ACTIVE');
    expect(() =>
      workspaceMembership.transition('REVOKED', now).transition('ACTIVE', now),
    ).toThrow(IdentityAccessError);
  });
});
