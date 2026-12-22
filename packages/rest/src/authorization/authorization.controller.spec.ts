import {
  AuthenticationService,
  type AuthenticationRateLimiter,
  type AuthenticationStore,
  type AuthenticationTransaction,
  type AuthenticationTransactionManager,
  type AuthenticatedPrincipal,
  type PasswordHasher,
} from '@solvia/identity-access';
import {
  AuthorizationEngine,
  createHumanAuthorizationPrincipal,
  type AuthorizationScope,
} from '@solvia/authorization';
import {
  BadRequestException,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';

import { AuthorizationController } from './authorization.controller';

const workspaceId = '10000000-0000-4000-8000-000000000001';
const accountId = '20000000-0000-4000-8000-000000000001';
const sessionId = '30000000-0000-4000-8000-000000000001';
const roleId = '40000000-0000-4000-8000-000000000001';

async function trustedPrincipal(): Promise<AuthenticatedPrincipal> {
  const now = new Date();
  const authentication = new AuthenticationService(
    {
      transaction: async <T>(
        work: (transaction: AuthenticationTransaction) => Promise<T>,
      ) => await work({} as AuthenticationTransaction),
    } as unknown as AuthenticationTransactionManager,
    {
      findActiveSessionByAccessTokenHash: async () => ({
        id: sessionId,
        accountId,
        accountVersion: 1,
        credentialVersion: 1,
        accessTokenHash: 'authorization-controller-test',
        createdAt: now,
        accessExpiresAt: new Date(now.getTime() + 60_000),
        absoluteExpiresAt: new Date(now.getTime() + 120_000),
        idleExpiresAt: new Date(now.getTime() + 60_000),
        lastActiveAt: now,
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
    { rateLimitHmacKey: 'k'.repeat(32) },
  );
  const principal = await authentication.authenticateAccessToken(
    `solvia.access.v1.${'a'.repeat(43)}`,
  );
  if (!principal) {
    throw new Error('Test authentication should succeed');
  }
  const workspacePrincipal = await authentication.authenticateWorkspaceAccess(
    principal,
    workspaceId,
  );
  if (!workspacePrincipal) {
    throw new Error('Test workspace membership should be active');
  }
  return workspacePrincipal;
}

describe('AuthorizationController', () => {
  let controller: AuthorizationController;
  let authorization: jest.Mocked<
    Pick<
      AuthorizationEngine,
      | 'createRole'
      | 'getScopeSnapshot'
      | 'updateRole'
      | 'assignRole'
      | 'revokeAssignment'
      | 'createDraftPolicy'
      | 'activatePolicy'
      | 'disablePolicy'
      | 'createRelationship'
      | 'revokeRelationship'
    >
  >;

  beforeEach(() => {
    authorization = {
      getScopeSnapshot: jest.fn().mockResolvedValue({
        revision: 1,
        roles: [],
        assignments: [],
        policies: [],
        relationships: [],
      }),
      createRole: jest.fn().mockResolvedValue(undefined),
      updateRole: jest.fn().mockResolvedValue(undefined),
      assignRole: jest.fn().mockResolvedValue(undefined),
      revokeAssignment: jest.fn().mockResolvedValue(undefined),
      createDraftPolicy: jest.fn().mockResolvedValue(undefined),
      activatePolicy: jest.fn().mockResolvedValue(2),
      disablePolicy: jest.fn().mockResolvedValue(3),
      createRelationship: jest.fn().mockResolvedValue(undefined),
      revokeRelationship: jest.fn().mockResolvedValue(undefined),
    };
    controller = new AuthorizationController(
      authorization as unknown as AuthorizationEngine,
    );
  });

  it('rejects missing and forged principals before invoking an authorization use case', async () => {
    await expect(
      controller.createRole({ workspacePrincipal: undefined }, workspaceId, {
        id: roleId,
        name: 'Reader',
        status: 'ACTIVE',
        permissions: [],
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(
      controller.createRole(
        {
          workspacePrincipal: {
            accountId,
            actorType: 'HUMAN',
            authenticationMethod: 'PASSWORD',
            authenticatedAt: new Date(),
            sessionId,
            sessionVersion: 1,
            workspaceId,
          } as AuthenticatedPrincipal,
        },
        workspaceId,
        { id: roleId, name: 'Reader', status: 'ACTIVE', permissions: [] },
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(authorization.createRole).not.toHaveBeenCalled();
  });

  it('derives the role scope from the verified workspace path', async () => {
    const authenticatedPrincipal = await trustedPrincipal();
    const principal = createHumanAuthorizationPrincipal(authenticatedPrincipal);
    const body = {
      id: roleId,
      name: 'Reader',
      status: 'ACTIVE',
      permissions: [],
    };

    await controller.createRole(
      { workspacePrincipal: authenticatedPrincipal },
      workspaceId,
      body,
    );

    expect(authorization.createRole).toHaveBeenCalledWith(principal, {
      ...body,
      scope: { kind: 'WORKSPACE', workspaceId },
    });
  });

  it('requires a trusted principal and delegates snapshot access to an explicit authorization use case', async () => {
    const authenticatedPrincipal = await trustedPrincipal();
    const principal = createHumanAuthorizationPrincipal(authenticatedPrincipal);

    await controller.getSnapshot(
      { workspacePrincipal: authenticatedPrincipal },
      workspaceId,
    );

    expect(authorization.getScopeSnapshot).toHaveBeenCalledWith(principal, {
      kind: 'WORKSPACE',
      workspaceId,
    });
    await expect(
      controller.getSnapshot({ workspacePrincipal: undefined }, workspaceId),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(authorization.getScopeSnapshot).toHaveBeenCalledTimes(1);
  });

  it('rejects client controlled scope and cross-workspace requests', async () => {
    const principal = await trustedPrincipal();
    const body = {
      id: roleId,
      name: 'Reader',
      status: 'ACTIVE',
      permissions: [],
      scope: { kind: 'PLATFORM' },
    };

    await expect(
      controller.createRole(
        { workspacePrincipal: principal },
        workspaceId,
        body,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      controller.createRole(
        { workspacePrincipal: principal },
        '50000000-0000-4000-8000-000000000001',
        { id: roleId, name: 'Reader', status: 'ACTIVE', permissions: [] },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(authorization.createRole).not.toHaveBeenCalled();
  });

  it('forces a newly submitted policy to draft status in the verified workspace', async () => {
    const authenticatedPrincipal = await trustedPrincipal();
    const principal = createHumanAuthorizationPrincipal(authenticatedPrincipal);
    const policyId = '50000000-0000-4000-8000-000000000001';
    const ruleId = '60000000-0000-4000-8000-000000000001';
    const input = {
      id: policyId,
      validFrom: null,
      validUntil: null,
      rules: [
        {
          id: ruleId,
          action: 'record.read',
          resourceType: 'object',
          resourceId: roleId,
          effect: 'ALLOW',
        },
      ],
    };

    await controller.createDraftPolicy(
      { workspacePrincipal: authenticatedPrincipal },
      workspaceId,
      input,
    );

    expect(authorization.createDraftPolicy).toHaveBeenCalledWith(principal, {
      ...input,
      status: 'DRAFT',
      scope: { kind: 'WORKSPACE', workspaceId },
    });
  });

  it('passes version conditions through the existing authorization use cases', async () => {
    const authenticatedPrincipal = await trustedPrincipal();
    const principal = createHumanAuthorizationPrincipal(authenticatedPrincipal);
    const scope: AuthorizationScope = { kind: 'WORKSPACE', workspaceId };

    await expect(
      controller.activatePolicy(
        { workspacePrincipal: authenticatedPrincipal },
        workspaceId,
        roleId,
        1,
      ),
    ).resolves.toEqual({ revision: 2 });
    await expect(
      controller.revokeAssignment(
        { workspacePrincipal: authenticatedPrincipal },
        workspaceId,
        roleId,
        4,
      ),
    ).resolves.toEqual({ revoked: true });
    expect(authorization.activatePolicy).toHaveBeenCalledWith(
      principal,
      roleId,
      scope,
      1,
    );
    expect(authorization.revokeAssignment).toHaveBeenCalledWith(
      principal,
      roleId,
      scope,
      4,
    );
  });
});
