import {
  createHumanAuthorizationPrincipal,
  isTrustedAuthorizationPrincipal,
} from './authorization-principal';

describe('AuthorizationPrincipal provenance', () => {
  it('rejects a structurally valid but unauthenticated principal', () => {
    const forged = {
      actorType: 'HUMAN',
      accountId: '20000000-0000-4000-8000-000000000001',
      sessionId: '30000000-0000-4000-8000-000000000001',
      authenticationMethod: 'PASSWORD',
      authenticatedAt: new Date(),
      sessionVersion: 1,
      workspaceId: '10000000-0000-4000-8000-000000000001',
    };

    expect(() => createHumanAuthorizationPrincipal(forged as never)).toThrow(
      'A workspace-scoped authenticated principal is required',
    );
    expect(isTrustedAuthorizationPrincipal(forged)).toBe(false);
  });

  it('copies and freezes nested authorization state and returns defensive Dates', async () => {
    const { AuthenticationService } = await import('@solvia/identity-access');
    const auth = new AuthenticationService(
      {
        transaction: async (work: (transaction: object) => Promise<unknown>) =>
          await work({}),
      } as never,
      {
        findActiveSessionByAccessTokenHash: async () => ({
          id: '30000000-0000-4000-8000-000000000001',
          accountId: '20000000-0000-4000-8000-000000000001',
          accountVersion: 1,
          credentialVersion: 1,
          accessTokenHash: 'hash',
          createdAt: new Date('2026-01-01T00:00:00.000Z'),
          accessExpiresAt: new Date('2030-01-01T00:00:00.000Z'),
          absoluteExpiresAt: new Date('2030-01-01T00:00:00.000Z'),
          idleExpiresAt: new Date('2030-01-01T00:00:00.000Z'),
          lastActiveAt: new Date('2026-01-01T00:00:00.000Z'),
          revokedAt: null,
          revokedReason: null,
          version: 1,
          accountStatus: 'ACTIVE',
          credentialStatus: 'ACTIVE',
        }),
        canAccessWorkspace: async () => true,
      } as never,
      {} as never,
      {} as never,
      { rateLimitHmacKey: 'x'.repeat(32) },
    );
    const authenticated = await auth.authenticateAccessToken(
      `solvia.access.v1.${'b'.repeat(43)}`,
    );
    if (!authenticated) {
      throw new Error('Expected a trusted test principal');
    }
    const authenticatedPrincipal = await auth.authenticateWorkspaceAccess(
      authenticated,
      '10000000-0000-4000-8000-000000000001',
    );
    if (!authenticatedPrincipal) {
      throw new Error('Expected workspace access');
    }

    const authorizationPrincipal = createHumanAuthorizationPrincipal(
      authenticatedPrincipal,
    );
    const exposedDate = authorizationPrincipal.authenticatedAt;
    exposedDate.setUTCFullYear(2040);

    expect(authorizationPrincipal.authenticatedAt.getUTCFullYear()).toBe(2026);
    expect(Object.isFrozen(authorizationPrincipal)).toBe(true);
    expect(Object.isFrozen(authorizationPrincipal.actor)).toBe(true);
    expect(Object.isFrozen(authorizationPrincipal.subject)).toBe(true);
    expect(Object.isFrozen(authorizationPrincipal.scope)).toBe(true);
    expect(() =>
      Object.assign(authorizationPrincipal.actor, { id: 'x' }),
    ).toThrow();
    expect(isTrustedAuthorizationPrincipal(authorizationPrincipal)).toBe(true);

    const clone = { ...authorizationPrincipal };
    expect(isTrustedAuthorizationPrincipal(clone)).toBe(false);
  });
});
