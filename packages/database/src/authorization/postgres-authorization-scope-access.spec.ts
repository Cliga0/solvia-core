import { type DataSource } from 'typeorm';

import {
  type AuthorizationPrincipal,
  type AuthorizationScope,
} from '@solvia/authorization';

import { PostgresAuthorizationScopeAccess } from './postgres-authorization-scope-access';

const scope: AuthorizationScope = {
  kind: 'WORKSPACE',
  organizationId: '10000000-0000-4000-8000-000000000001',
  workspaceId: '10000000-0000-4000-8000-000000000002',
};

const principal = {
  actor: { type: 'HUMAN', id: '10000000-0000-4000-8000-000000000003' },
  subject: { type: 'HUMAN', id: '10000000-0000-4000-8000-000000000003' },
  scope,
  authenticationMethod: 'PASSWORD',
  authenticatedAt: new Date('2026-01-01T00:00:00.000Z'),
  sessionId: '10000000-0000-4000-8000-000000000004',
  sessionVersion: 2,
} as AuthorizationPrincipal;

describe('PostgresAuthorizationScopeAccess', () => {
  it('requires a live session and active workspace membership', async () => {
    const query = jest
      .fn()
      .mockResolvedValueOnce([{ status: 'ACTIVE', version: 4 }])
      .mockResolvedValueOnce([
        {
          version: principal.sessionVersion,
          account_version: 4,
          credential_version: 1,
          revoked_at: null,
          access_valid: true,
          absolute_valid: true,
          idle_valid: true,
        },
      ])
      .mockResolvedValueOnce([{ status: 'ACTIVE', version: 1 }])
      .mockResolvedValueOnce([{ status: 'ACTIVE' }])
      .mockResolvedValueOnce([
        {
          organization_id: scope.organizationId,
          status: 'ACTIVE',
        },
      ])
      .mockResolvedValueOnce([{ status: 'ACTIVE' }])
      .mockResolvedValueOnce([{ status: 'ACTIVE' }]);
    const access = new PostgresAuthorizationScopeAccess({
      query,
    } as unknown as DataSource);

    await expect(access.canAccessScope(principal, scope)).resolves.toBe(true);
    expect(query).toHaveBeenCalledTimes(7);
    expect(query.mock.calls.map(([sql]) => sql)).toEqual([
      expect.stringContaining('FROM "solvia_identity"."account"'),
      expect.stringContaining('FROM "solvia_auth"."auth_session"'),
      expect.stringContaining('FROM "solvia_auth"."password_credential"'),
      expect.stringContaining('FROM "solvia_identity"."account"'),
      expect.stringContaining('FROM "solvia_identity"."workspace"'),
      expect.stringContaining('FROM "solvia_identity"."organization"'),
      expect.stringContaining('FROM "solvia_identity"."workspace_membership"'),
    ]);
    expect(query.mock.calls.every(([sql]) => sql.includes('FOR SHARE'))).toBe(
      true,
    );
    expect(query.mock.calls[0]?.[1]).toEqual([principal.subject.id]);
  });

  it('does not check membership when the session is revoked or expired', async () => {
    const query = jest
      .fn()
      .mockResolvedValueOnce([{ status: 'ACTIVE', version: 4 }])
      .mockResolvedValueOnce([
        {
          version: principal.sessionVersion,
          account_version: 4,
          credential_version: 1,
          revoked_at: new Date(),
          access_valid: true,
          absolute_valid: true,
          idle_valid: true,
        },
      ]);
    const access = new PostgresAuthorizationScopeAccess({
      query,
    } as unknown as DataSource);

    await expect(access.canAccessScope(principal, scope)).resolves.toBe(false);
    expect(query).toHaveBeenCalledTimes(2);
  });

  it('rejects a principal whose scope or actor does not match the request', async () => {
    const query = jest.fn();
    const access = new PostgresAuthorizationScopeAccess({
      query,
    } as unknown as DataSource);

    await expect(
      access.canAccessScope(
        { ...principal, actor: { ...principal.actor, id: 'different' } },
        scope,
      ),
    ).resolves.toBe(false);
    expect(query).not.toHaveBeenCalled();
  });
});
