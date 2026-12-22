import {
  AuthorizationEngine,
  AuthorizationTransactionManager,
} from '@solvia/authorization';
import {
  AuthenticationService,
  type AuthenticationTransaction,
  type AuthenticationRateLimiter,
  type AuthenticationStore,
  type AuthenticationTransactionManager,
  type PasswordHasher,
} from '@solvia/identity-access';
import { PostgresAuthorizationTransaction } from '@solvia/database';
import { type RecordAuthorizationContext } from '@solvia/record-engine';
import { EntityManager } from 'typeorm';

import { AuthorizationRecordAdapter } from './authorization-record.adapter';

const workspaceId = '10000000-0000-4000-8000-000000000001';
const objectId = '20000000-0000-4000-8000-000000000001';

async function trustedPrincipal() {
  const createdAt = new Date();
  const authentication = new AuthenticationService(
    {
      transaction: async <T>(
        work: (transaction: AuthenticationTransaction) => Promise<T>,
      ) => await work({} as AuthenticationTransaction),
    } as unknown as AuthenticationTransactionManager,
    {
      findActiveSessionByAccessTokenHash: async () => ({
        id: '40000000-0000-4000-8000-000000000001',
        accountId: '30000000-0000-4000-8000-000000000001',
        accountVersion: 1,
        credentialVersion: 1,
        accessTokenHash: 'hash',
        createdAt,
        accessExpiresAt: new Date(createdAt.getTime() + 60_000),
        absoluteExpiresAt: new Date(createdAt.getTime() + 120_000),
        idleExpiresAt: new Date(createdAt.getTime() + 60_000),
        lastActiveAt: createdAt,
        revokedAt: null,
        revokedReason: null,
        version: 1,
        accountStatus: 'ACTIVE',
        credentialStatus: 'ACTIVE',
      }),
      canAccessWorkspace: async () => true,
    } as unknown as AuthenticationStore,
    {} as PasswordHasher,
    {} as AuthenticationRateLimiter,
    { rateLimitHmacKey: 'x'.repeat(32) },
  );
  const principal = await authentication.authenticateAccessToken(
    `solvia.access.v1.${'b'.repeat(43)}`,
  );
  if (!principal) {
    throw new Error('Test principal was not authenticated');
  }
  const workspacePrincipal = await authentication.authenticateWorkspaceAccess(
    principal,
    workspaceId,
  );
  if (!workspacePrincipal) {
    throw new Error('Test principal is not a workspace member');
  }
  return workspacePrincipal;
}

describe('AuthorizationRecordAdapter', () => {
  const transactions = {
    transaction: async (
      _scope: unknown,
      work: (transaction: object) => Promise<unknown>,
    ) => await work(new PostgresAuthorizationTransaction({} as EntityManager)),
  } as unknown as AuthorizationTransactionManager;

  it('rejects a forged workspace principal before invoking authorization', async () => {
    const authorization = {
      authorizeInTransaction: jest.fn(),
    } as unknown as AuthorizationEngine;
    const adapter = new AuthorizationRecordAdapter(authorization, transactions);

    await expect(
      adapter.execute(
        {
          workspaceId,
          principal: {
            actorType: 'HUMAN',
            accountId: '30000000-0000-4000-8000-000000000001',
            sessionId: '40000000-0000-4000-8000-000000000001',
            authenticationMethod: 'PASSWORD',
            authenticatedAt: new Date(),
            sessionVersion: 1,
            workspaceId,
          },
        },
        objectId,
        'read',
        async () => undefined,
      ),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(authorization.authorizeInTransaction).not.toHaveBeenCalled();
  });

  it('passes PDP constraints into the Record Engine enforcement boundary', async () => {
    const authorization = {
      authorizeInTransaction: jest.fn().mockResolvedValue({
        effect: 'PERMIT',
        constraints: [
          {
            kind: 'RECORD_FILTER',
            expression: {
              op: 'exists',
              path: ['record', 'owner'],
              value: true,
            },
          },
          {
            kind: 'FIELD_AGGREGATE_ALLOWLIST',
            fieldIds: ['50000000-0000-4000-8000-000000000001'],
          },
          {
            kind: 'FIELD_GROUP_ALLOWLIST',
            fieldIds: ['50000000-0000-4000-8000-000000000002'],
          },
          {
            kind: 'FIELD_FILTER_ALLOWLIST',
            fieldIds: ['50000000-0000-4000-8000-000000000003'],
          },
          {
            kind: 'FIELD_SORT_ALLOWLIST',
            fieldIds: ['50000000-0000-4000-8000-000000000004'],
          },
        ],
      }),
    } as unknown as AuthorizationEngine;
    const adapter = new AuthorizationRecordAdapter(authorization, transactions);
    const principal = await trustedPrincipal();

    const work = jest.fn(async () => 'executed');

    await expect(
      adapter.execute(
        { workspaceId, principal, actorId: principal.accountId },
        objectId,
        'read',
        work,
      ),
    ).resolves.toBe('executed');
    expect(work).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        constraints: {
          recordFilter: {
            op: 'exists',
            path: ['record', 'owner'],
            value: true,
          },
          filterableFieldIds: ['50000000-0000-4000-8000-000000000003'],
          sortableFieldIds: ['50000000-0000-4000-8000-000000000004'],
          aggregatableFieldIds: ['50000000-0000-4000-8000-000000000001'],
          groupableFieldIds: ['50000000-0000-4000-8000-000000000002'],
        },
        authorizeRelatedObject: expect.any(Function),
      }),
    );
  });

  it('uses the dedicated aggregate action and forwards aggregate field grants', async () => {
    const authorization = {
      authorizeInTransaction: jest.fn().mockResolvedValue({
        effect: 'PERMIT',
        constraints: [
          {
            kind: 'FIELD_AGGREGATE_ALLOWLIST',
            fieldIds: ['50000000-0000-4000-8000-000000000001'],
          },
          {
            kind: 'FIELD_GROUP_ALLOWLIST',
            fieldIds: ['50000000-0000-4000-8000-000000000002'],
          },
          {
            kind: 'FIELD_FILTER_ALLOWLIST',
            fieldIds: ['50000000-0000-4000-8000-000000000003'],
          },
          {
            kind: 'FIELD_SORT_ALLOWLIST',
            fieldIds: ['50000000-0000-4000-8000-000000000004'],
          },
        ],
      }),
    } as unknown as AuthorizationEngine;
    const adapter = new AuthorizationRecordAdapter(authorization, transactions);
    const principal = await trustedPrincipal();
    const work = jest.fn(
      async (_transaction: unknown, context: RecordAuthorizationContext) =>
        context.constraints,
    );

    await expect(
      adapter.execute(
        { workspaceId, principal, actorId: principal.accountId },
        objectId,
        'aggregate',
        work,
      ),
    ).resolves.toEqual({
      aggregatableFieldIds: ['50000000-0000-4000-8000-000000000001'],
      groupableFieldIds: ['50000000-0000-4000-8000-000000000002'],
      filterableFieldIds: ['50000000-0000-4000-8000-000000000003'],
      sortableFieldIds: ['50000000-0000-4000-8000-000000000004'],
    });
    expect(authorization.authorizeInTransaction).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'record.aggregate' }),
      expect.anything(),
    );
  });

  it.each(['DENY', 'NOT_APPLICABLE', 'INDETERMINATE'] as const)(
    'does not invoke the Record Engine when PDP returns %s',
    async (effect) => {
      const authorization = {
        authorizeInTransaction: jest.fn().mockResolvedValue({
          effect,
          constraints: [],
        }),
      } as unknown as AuthorizationEngine;
      const adapter = new AuthorizationRecordAdapter(
        authorization,
        transactions,
      );
      const principal = await trustedPrincipal();
      const work = jest.fn(async () => 'must-not-run');

      await expect(
        adapter.execute(
          { workspaceId, principal, actorId: principal.accountId },
          objectId,
          'read',
          work,
        ),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      expect(work).not.toHaveBeenCalled();
    },
  );

  it('does not invoke the Record Engine when PDP evaluation fails', async () => {
    const authorization = {
      authorizeInTransaction: jest
        .fn()
        .mockRejectedValue(new Error('authorization storage unavailable')),
    } as unknown as AuthorizationEngine;
    const adapter = new AuthorizationRecordAdapter(authorization, transactions);
    const principal = await trustedPrincipal();
    const work = jest.fn(async () => 'must-not-run');

    await expect(
      adapter.execute(
        { workspaceId, principal, actorId: principal.accountId },
        objectId,
        'read',
        work,
      ),
    ).rejects.toThrow('authorization storage unavailable');
    expect(work).not.toHaveBeenCalled();
  });
});
