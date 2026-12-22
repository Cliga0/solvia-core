import {
  ExecutionContext,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { AuthenticationService } from '@solvia/identity-access';

import {
  AuthenticationSessionGuard,
  OptionalAuthenticationSessionGuard,
} from './authentication-session.guard';

const workspaceId = 'f3030f09-6e68-4c2c-b6d6-0a4d5f71d050';
const accountId = 'ca154d4a-9766-4c6a-bb42-a7b9020b9ed0';
const principal = {
  actorType: 'HUMAN' as const,
  accountId,
  sessionId: '81c68d3d-6804-42c7-9547-07442bb12f41',
  authenticationMethod: 'PASSWORD' as const,
  authenticatedAt: new Date('2026-06-01T00:00:00.000Z'),
  sessionVersion: 2,
};

function executionContext(request: object): ExecutionContext {
  return {
    switchToHttp: () => ({ getRequest: () => request }),
  } as ExecutionContext;
}

describe('AuthenticationSessionGuard', () => {
  it('rejects absent credentials on required routes', async () => {
    const guard = new AuthenticationSessionGuard();
    const request = { headers: {}, params: { workspaceId } };

    await expect(guard.canActivate(executionContext(request))).rejects.toThrow(
      UnauthorizedException,
    );
    expect(request).not.toHaveProperty('authenticatedPrincipal');
  });

  it('allows absent credentials only on explicitly optional routes', async () => {
    const guard = new OptionalAuthenticationSessionGuard();
    const request = { headers: {}, params: { workspaceId } };

    await expect(guard.canActivate(executionContext(request))).resolves.toBe(
      true,
    );
    expect(request).not.toHaveProperty('authenticatedPrincipal');
  });

  it('rejects malformed or unverified bearer credentials', async () => {
    const authentication = {
      authenticateAccessToken: jest.fn().mockResolvedValue(null),
    } as unknown as AuthenticationService;
    const guard = new AuthenticationSessionGuard(authentication);
    const malformed = { headers: { authorization: 'Token raw-token' } };
    const invalid = {
      headers: { authorization: 'Bearer solvia.access.v1.invalid' },
    };

    await expect(
      guard.canActivate(executionContext(malformed)),
    ).rejects.toThrow(UnauthorizedException);
    await expect(guard.canActivate(executionContext(invalid))).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it.each(['expired', 'revoked'])(
    'rejects a %s bearer credential on a required route',
    async () => {
      const authentication = {
        authenticateAccessToken: jest.fn().mockResolvedValue(null),
      } as unknown as AuthenticationService;
      const guard = new AuthenticationSessionGuard(authentication);
      const request = {
        headers: {
          authorization:
            'Bearer solvia.access.v1.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        },
      };

      await expect(
        guard.canActivate(executionContext(request)),
      ).rejects.toThrow(UnauthorizedException);
      expect(authentication.authenticateAccessToken).toHaveBeenCalledTimes(1);
    },
  );

  it('does not treat invalid credentials as anonymous on optional routes', async () => {
    const authentication = {
      authenticateAccessToken: jest.fn().mockResolvedValue(null),
    } as unknown as AuthenticationService;
    const guard = new OptionalAuthenticationSessionGuard(authentication);
    const request = {
      headers: {
        authorization:
          'Bearer solvia.access.v1.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      },
    };

    await expect(guard.canActivate(executionContext(request))).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('sets a workspace principal only after session and membership checks', async () => {
    const authentication = {
      authenticateAccessToken: jest.fn().mockResolvedValue(principal),
      authenticateWorkspaceAccess: jest
        .fn()
        .mockResolvedValue({ ...principal, workspaceId }),
    } as unknown as AuthenticationService;
    const guard = new AuthenticationSessionGuard(authentication);
    const request = {
      headers: {
        authorization:
          'Bearer solvia.access.v1.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      },
      params: { workspaceId },
    };

    await expect(guard.canActivate(executionContext(request))).resolves.toBe(
      true,
    );
    expect(request).toMatchObject({
      authenticatedPrincipal: principal,
      workspacePrincipal: { workspaceId, accountId },
    });
    expect(authentication.authenticateWorkspaceAccess).toHaveBeenCalledWith(
      principal,
      workspaceId,
    );
  });

  it('rejects a valid account session when workspace membership is missing', async () => {
    const authentication = {
      authenticateAccessToken: jest.fn().mockResolvedValue(principal),
      authenticateWorkspaceAccess: jest.fn().mockResolvedValue(null),
    } as unknown as AuthenticationService;
    const guard = new AuthenticationSessionGuard(authentication);
    const request = {
      headers: {
        authorization:
          'Bearer solvia.access.v1.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      },
      params: { workspaceId },
    };

    await expect(guard.canActivate(executionContext(request))).rejects.toThrow(
      ForbiddenException,
    );
    expect(request).not.toHaveProperty('workspacePrincipal');
  });
});
