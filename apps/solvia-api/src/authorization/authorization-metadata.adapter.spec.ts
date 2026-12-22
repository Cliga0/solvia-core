import { AuthorizationEngine } from '@solvia/authorization';
import {
  AuthenticationService,
  type AuthenticationTransaction,
  type AuthenticationRateLimiter,
  type AuthenticationStore,
  type AuthenticationTransactionManager,
  type PasswordHasher,
} from '@solvia/identity-access';
import { MetadataAuthorizationRequest } from '@solvia/metadata-engine';
import { PostgresAuthorizationTransaction } from '@solvia/database';
import { EntityManager } from 'typeorm';

import { AuthorizationMetadataAdapter } from './authorization-metadata.adapter';

const workspaceId = '10000000-0000-4000-8000-000000000001';
const accountId = '20000000-0000-4000-8000-000000000001';

async function trustedPrincipal() {
  const createdAt = new Date('2026-01-01T00:00:00.000Z');
  const authentication = new AuthenticationService(
    {
      transaction: async <T>(
        work: (transaction: AuthenticationTransaction) => Promise<T>,
      ) => await work({} as AuthenticationTransaction),
    } as unknown as AuthenticationTransactionManager,
    {
      findActiveSessionByAccessTokenHash: async () => ({
        id: '30000000-0000-4000-8000-000000000001',
        accountId,
        accountVersion: 1,
        credentialVersion: 1,
        accessTokenHash: 'test-hash',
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
    { rateLimitHmacKey: 'm'.repeat(32) },
  );
  const authenticated = await authentication.authenticateAccessToken(
    `solvia.access.v1.${'m'.repeat(43)}`,
  );
  if (!authenticated) {
    throw new Error('Expected authenticated test principal');
  }
  const workspacePrincipal = await authentication.authenticateWorkspaceAccess(
    authenticated,
    workspaceId,
  );
  if (!workspacePrincipal) {
    throw new Error('Expected workspace test principal');
  }
  return workspacePrincipal;
}

function request(
  principal: unknown,
  scopeWorkspaceId = workspaceId,
): MetadataAuthorizationRequest {
  return {
    principal,
    scope: { workspaceId: scopeWorkspaceId },
    action: 'metadata.field.update',
    resource: {
      type: 'metadata-field',
      id: '40000000-0000-4000-8000-000000000001',
    },
  };
}

function adapterWithDecision(effect: string) {
  const authorizeInTransaction = jest.fn().mockResolvedValue({
    effect,
    constraints: [],
  });
  const authorization = {
    authorizeInTransaction,
  } as unknown as AuthorizationEngine;
  const transactions = {
    transaction: async (
      _scope: unknown,
      work: (transaction: object) => Promise<unknown>,
    ) => await work(new PostgresAuthorizationTransaction({} as EntityManager)),
  };
  return {
    adapter: new AuthorizationMetadataAdapter(
      authorization,
      transactions as never,
    ),
    authorizeInTransaction,
  };
}

describe('AuthorizationMetadataAdapter', () => {
  it('rejects a forged principal and a mismatched workspace before PDP evaluation', async () => {
    const { adapter, authorizeInTransaction } = adapterWithDecision('PERMIT');
    const operation = jest.fn(async () => 'written');

    await expect(
      adapter.execute([request({ accountId, workspaceId })], operation),
    ).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    const principal = await trustedPrincipal();
    await expect(
      adapter.execute(
        [request(principal, '50000000-0000-4000-8000-000000000001')],
        operation,
      ),
    ).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(authorizeInTransaction).not.toHaveBeenCalled();
    expect(operation).not.toHaveBeenCalled();
  });

  it.each(['DENY', 'NOT_APPLICABLE'])(
    'does not execute a mutation when the PDP returns %s',
    async (effect) => {
      const principal = await trustedPrincipal();
      const { adapter } = adapterWithDecision(effect);
      const operation = jest.fn(async () => 'written');

      await expect(
        adapter.execute([request(principal)], operation),
      ).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
      expect(operation).not.toHaveBeenCalled();
    },
  );

  it('fails closed when policy evaluation is indeterminate', async () => {
    const principal = await trustedPrincipal();
    const { adapter } = adapterWithDecision('INDETERMINATE');
    const operation = jest.fn(async () => 'written');

    await expect(
      adapter.execute([request(principal)], operation),
    ).rejects.toMatchObject({
      code: 'AUTHORIZATION_UNAVAILABLE',
    });
    expect(operation).not.toHaveBeenCalled();
  });

  it('passes the exact resource binding to the PDP and executes only after permit', async () => {
    const principal = await trustedPrincipal();
    const { adapter, authorizeInTransaction } = adapterWithDecision('PERMIT');
    const operation = jest.fn(async () => 'written');

    await expect(
      adapter.execute([request(principal)], operation),
    ).resolves.toBe('written');
    expect(authorizeInTransaction).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'metadata.field.update',
        resource: expect.objectContaining({
          type: 'metadata-field',
          id: '40000000-0000-4000-8000-000000000001',
        }),
        scope: { kind: 'WORKSPACE', workspaceId },
      }),
      expect.any(PostgresAuthorizationTransaction),
    );
  });
});
