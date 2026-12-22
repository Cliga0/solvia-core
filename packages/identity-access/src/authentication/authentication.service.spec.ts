import {
  AUTHENTICATION_TRANSACTION_BRAND,
  AuthenticationRateLimiter,
  AuthenticationStore,
  AuthenticationTransaction,
  AuthenticationTransactionManager,
  PasswordHasher,
} from './authentication.ports';
import { IdentityAccessError } from '../domain/identity-access.error';
import {
  AuthenticationService,
  failedLoginBackoffMilliseconds,
  hashToken,
  isTrustedAuthenticatedPrincipal,
} from './authentication.service';
import {
  AuthSessionSnapshot,
  AuthenticatedPrincipal,
  LoginIdentitySnapshot,
  RefreshTokenSnapshot,
  SessionRevocationReason,
  TRUSTED_PRINCIPAL_BRAND,
} from './authentication.types';

const accountId = '20000000-0000-4000-8000-000000000001';
const credentialHash = 'test-hash:correct horse battery staple';

class FakePasswordHasher implements PasswordHasher {
  dummyVerifications = 0;

  async hash(password: string): Promise<string> {
    return `test-hash:${password}`;
  }

  async verify(password: string, passwordHash: string): Promise<boolean> {
    return passwordHash === `test-hash:${password}`;
  }

  needsRehash(): boolean {
    return false;
  }

  async verifyDummy(): Promise<void> {
    this.dummyVerifications += 1;
  }
}

class FakeAuthenticationStore implements AuthenticationStore {
  identity: LoginIdentitySnapshot = {
    accountId,
    accountStatus: 'ACTIVE',
    accountVersion: 2,
    primaryEmailVerified: true,
    credential: {
      accountId,
      passwordHash: credentialHash,
      status: 'ACTIVE',
      version: 1,
    },
  };
  readonly identitiesByEmail = new Map<string, LoginIdentitySnapshot | null>();
  readonly sessions = new Map<string, AuthSessionSnapshot>();
  readonly refreshTokens = new Map<string, RefreshTokenSnapshot>();
  workspaceAccess = true;
  failCredentialUpdate = false;

  async findLoginIdentityByPrimaryEmail(
    normalizedEmail: string,
  ): Promise<LoginIdentitySnapshot | null> {
    return this.identitiesByEmail.has(normalizedEmail)
      ? (this.identitiesByEmail.get(normalizedEmail) ?? null)
      : this.identity;
  }

  async findLoginIdentityByAccountId(): Promise<LoginIdentitySnapshot | null> {
    return this.identity;
  }

  async lockAccountIdentity(): Promise<LoginIdentitySnapshot | null> {
    return this.identity;
  }

  async createPasswordCredential(
    _transaction: AuthenticationTransaction,
    targetAccountId: string,
    passwordHash: string,
  ): Promise<boolean> {
    if (targetAccountId !== accountId || this.identity.credential) {
      return false;
    }
    this.identity = {
      ...this.identity,
      credential: {
        accountId,
        passwordHash,
        status: 'ACTIVE',
        version: 1,
      },
    };
    return true;
  }

  async updatePasswordCredential(
    _transaction: AuthenticationTransaction,
    targetAccountId: string,
    expectedVersion: number,
    passwordHash: string,
  ): Promise<boolean> {
    const current = this.identity.credential;
    if (
      this.failCredentialUpdate ||
      targetAccountId !== accountId ||
      !current ||
      current.version !== expectedVersion
    ) {
      return false;
    }
    this.identity = {
      ...this.identity,
      credential: { ...current, passwordHash, version: current.version + 1 },
    };
    return true;
  }

  async createSession(
    _transaction: AuthenticationTransaction,
    session: AuthSessionSnapshot,
    refreshToken: RefreshTokenSnapshot,
  ): Promise<boolean> {
    if (
      this.identity.accountStatus !== 'ACTIVE' ||
      this.identity.accountVersion !== session.accountVersion ||
      this.identity.credential?.version !== session.credentialVersion
    ) {
      return false;
    }
    this.sessions.set(session.id, session);
    this.refreshTokens.set(refreshToken.id, refreshToken);
    return true;
  }

  async findRefreshTokenReferenceByHash(tokenHash: string) {
    for (const token of this.refreshTokens.values()) {
      if (token.tokenHash === tokenHash) {
        return {
          id: token.id,
          sessionId: token.sessionId,
          accountId,
        };
      }
    }
    return null;
  }

  async lockSession(
    _transaction: AuthenticationTransaction,
    sessionId: string,
  ): Promise<AuthSessionSnapshot | null> {
    const session = this.sessions.get(sessionId);
    return session
      ? {
          ...session,
          accountStatus: this.identity.accountStatus,
          credentialStatus: this.identity.credential?.status ?? 'REVOKED',
        }
      : null;
  }

  async lockRefreshToken(
    _transaction: AuthenticationTransaction,
    tokenId: string,
    sessionId: string,
  ): Promise<RefreshTokenSnapshot | null> {
    const token = this.refreshTokens.get(tokenId);
    return token?.sessionId === sessionId ? token : null;
  }

  async rotateSession(
    _transaction: AuthenticationTransaction,
    input: {
      sessionId: string;
      currentRefreshTokenId: string;
      expectedVersion: number;
      accessTokenHash: string;
      accessExpiresAt: Date;
      idleExpiresAt: Date;
      lastActiveAt: Date;
      nextRefreshToken: RefreshTokenSnapshot;
    },
  ): Promise<AuthSessionSnapshot | null> {
    const current = this.sessions.get(input.sessionId);
    const presented = this.refreshTokens.get(input.currentRefreshTokenId);
    if (!current || !presented || current.version !== input.expectedVersion) {
      return null;
    }
    presented.consumedAt = input.lastActiveAt;
    const updated = {
      ...current,
      accessTokenHash: input.accessTokenHash,
      accessExpiresAt: input.accessExpiresAt,
      idleExpiresAt: input.idleExpiresAt,
      lastActiveAt: input.lastActiveAt,
      version: current.version + 1,
    };
    this.sessions.set(input.sessionId, updated);
    this.refreshTokens.set(input.nextRefreshToken.id, input.nextRefreshToken);
    return updated;
  }

  async findActiveSessionByAccessTokenHash(
    tokenHash: string,
    now: Date,
  ): Promise<AuthSessionSnapshot | null> {
    const session = [...this.sessions.values()].find(
      (candidate) => candidate.accessTokenHash === tokenHash,
    );
    if (
      !session ||
      session.revokedAt ||
      session.accessExpiresAt <= now ||
      session.absoluteExpiresAt <= now ||
      session.idleExpiresAt <= now ||
      session.accountVersion !== this.identity.accountVersion ||
      session.credentialVersion !== this.identity.credential?.version ||
      this.identity.accountStatus !== 'ACTIVE' ||
      this.identity.credential?.status !== 'ACTIVE'
    ) {
      return null;
    }
    session.lastActiveAt = now;
    return { ...session };
  }

  async canAccessWorkspace(): Promise<boolean> {
    return this.workspaceAccess;
  }

  async revokeSession(
    _transaction: AuthenticationTransaction,
    sessionId: string,
    reason: SessionRevocationReason,
    now: Date,
  ): Promise<boolean> {
    const session = this.sessions.get(sessionId);
    if (!session || session.revokedAt) {
      return false;
    }
    session.revokedAt = now;
    session.revokedReason = reason;
    session.version += 1;
    for (const token of this.refreshTokens.values()) {
      if (token.sessionId === sessionId && !token.consumedAt) {
        token.revokedAt = now;
      }
    }
    return true;
  }

  async revokeAllSessions(
    transaction: AuthenticationTransaction,
    targetAccountId: string,
    reason: SessionRevocationReason,
    now: Date,
  ): Promise<number> {
    if (targetAccountId !== accountId) {
      return 0;
    }
    let revoked = 0;
    for (const session of this.sessions.values()) {
      if (session.accountId === targetAccountId && !session.revokedAt) {
        await this.revokeSession(transaction, session.id, reason, now);
        revoked += 1;
      }
    }
    return revoked;
  }

  async listSessions(
    targetAccountId: string,
    now: Date,
  ): Promise<AuthSessionSnapshot[]> {
    return [...this.sessions.values()].filter(
      (session) =>
        session.accountId === targetAccountId &&
        !session.revokedAt &&
        session.absoluteExpiresAt > now &&
        session.idleExpiresAt > now,
    );
  }
}

describe('AuthenticationService', () => {
  let store: FakeAuthenticationStore;
  let hasher: FakePasswordHasher;
  let rateLimitAllowed: { value: boolean };
  let rateLimitFailure: { value: boolean };
  let identifierRateLimitFailure: { value: boolean };
  let identifierAttempts: Map<string, number>;
  let sourceKeys: string[];
  let service: AuthenticationService;

  beforeEach(() => {
    store = new FakeAuthenticationStore();
    hasher = new FakePasswordHasher();
    rateLimitAllowed = { value: true };
    rateLimitFailure = { value: false };
    identifierRateLimitFailure = { value: false };
    identifierAttempts = new Map();
    sourceKeys = [];
    const transaction: AuthenticationTransaction = {
      [AUTHENTICATION_TRANSACTION_BRAND]: true,
    };
    const transactions: AuthenticationTransactionManager = {
      async transaction<T>(
        work: (tx: AuthenticationTransaction) => Promise<T>,
      ) {
        return await work(transaction);
      },
    };
    const rateLimiter: AuthenticationRateLimiter = {
      async consume(keyHash) {
        sourceKeys.push(keyHash);
        if (rateLimitFailure.value) {
          throw new IdentityAccessError(
            'PERSISTENCE_ERROR',
            'Authentication rate limit unavailable',
          );
        }
        return rateLimitAllowed.value;
      },
      async recordFailedIdentifierAttempt(keyHash) {
        if (identifierRateLimitFailure.value) {
          throw new IdentityAccessError(
            'PERSISTENCE_ERROR',
            'Authentication rate limit unavailable',
          );
        }
        const next = (identifierAttempts.get(keyHash) ?? 0) + 1;
        identifierAttempts.set(keyHash, next);
        return next;
      },
      async clearFailedIdentifierAttempts(_transaction, keyHash) {
        if (identifierRateLimitFailure.value) {
          throw new IdentityAccessError(
            'PERSISTENCE_ERROR',
            'Authentication rate limit unavailable',
          );
        }
        identifierAttempts.delete(keyHash);
      },
    };
    service = new AuthenticationService(
      transactions,
      store,
      hasher,
      rateLimiter,
      { rateLimitHmacKey: 'test-hmac-key-with-at-least-32-characters' },
    );
  });

  it('issues opaque sessions and persists only token hashes', async () => {
    const issued = await service.authenticateWithPassword({
      email: 'USER@example.com',
      password: 'correct horse battery staple',
    });

    expect(issued.accessToken).toMatch(/^solvia\.access\.v1\./);
    expect(issued.refreshToken).toMatch(/^solvia\.refresh\.v1\./);
    expect(store.sessions.get(issued.sessionId)?.accessTokenHash).toBe(
      hashToken(issued.accessToken),
    );
    expect(store.sessions.get(issued.sessionId)?.accessTokenHash).not.toBe(
      issued.accessToken,
    );
    expect(
      [...store.refreshTokens.values()].some(
        (token) => token.tokenHash === hashToken(issued.refreshToken),
      ),
    ).toBe(true);
  });

  it('returns the same authentication error for unknown accounts and invalid passwords', async () => {
    store.identitiesByEmail.set('missing@example.com', null);
    await expect(
      service.authenticateWithPassword({
        email: 'MISSING@example.com',
        password: 'incorrect password',
      }),
    ).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
      message: 'Invalid email or password',
    });
    expect(hasher.dummyVerifications).toBe(1);

    await expect(
      service.authenticateWithPassword({
        email: 'user@example.com',
        password: 'incorrect password',
      }),
    ).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
      message: 'Invalid email or password',
    });
  });

  it('rejects inactive and unverified accounts before issuing sessions', async () => {
    store.identity = { ...store.identity, accountStatus: 'SUSPENDED' };
    await expect(
      service.authenticateWithPassword({
        email: 'user@example.com',
        password: 'correct horse battery staple',
      }),
    ).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    store.identity = {
      ...store.identity,
      accountStatus: 'ACTIVE',
      primaryEmailVerified: false,
    };
    await expect(
      service.authenticateWithPassword({
        email: 'user@example.com',
        password: 'correct horse battery staple',
      }),
    ).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    expect(store.sessions.size).toBe(0);
  });

  it('fails closed when the distributed rate-limit port denies an attempt', async () => {
    rateLimitAllowed.value = false;
    await expect(
      service.authenticateWithPassword({
        email: 'user@example.com',
        password: 'correct horse battery staple',
        remoteAddress: '127.0.0.1',
      }),
    ).rejects.toMatchObject({ code: 'RATE_LIMITED' });
    expect(store.sessions.size).toBe(0);
  });

  it('applies a progressive account signal across source addresses without locking out a valid login', async () => {
    for (const [email, remoteAddress] of [
      ['USER@example.com', '198.51.100.10'],
      ['user@example.com', '203.0.113.11'],
      ['User@Example.com', '203.0.113.12'],
    ] as const) {
      await expect(
        service.authenticateWithPassword({
          email,
          password: 'incorrect password',
          remoteAddress,
        }),
      ).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    }

    expect(identifierAttempts.size).toBe(1);
    expect([...identifierAttempts.values()]).toEqual([3]);
    expect(sourceKeys).toHaveLength(3);
    expect(new Set(sourceKeys).size).toBe(3);

    const issued = await service.authenticateWithPassword({
      email: 'user@example.com',
      password: 'correct horse battery staple',
      remoteAddress: '203.0.113.12',
    });
    expect(store.sessions.has(issued.sessionId)).toBe(true);
    expect(identifierAttempts.size).toBe(0);
  });

  it('limits multiple accounts from one source while normalizing identifiers', async () => {
    const firstAccountId = '20000000-0000-4000-8000-000000000002';
    const secondAccountId = '20000000-0000-4000-8000-000000000003';
    store.identitiesByEmail.set('first@example.com', {
      ...store.identity,
      accountId: firstAccountId,
      credential: {
        ...store.identity.credential!,
        accountId: firstAccountId,
      },
    });
    store.identitiesByEmail.set('second@example.com', {
      ...store.identity,
      accountId: secondAccountId,
      credential: {
        ...store.identity.credential!,
        accountId: secondAccountId,
      },
    });
    await expect(
      service.authenticateWithPassword({
        email: 'First@example.com',
        password: 'incorrect password',
        remoteAddress: '198.51.100.20',
      }),
    ).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    await expect(
      service.authenticateWithPassword({
        email: 'Second@example.com',
        password: 'incorrect password',
        remoteAddress: '198.51.100.20',
      }),
    ).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    await expect(
      service.authenticateWithPassword({
        email: 'USER@example.com',
        password: 'incorrect password',
      }),
    ).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    await expect(
      service.authenticateWithPassword({
        email: 'user@example.com',
        password: 'incorrect password',
      }),
    ).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });

    expect(sourceKeys).toHaveLength(2);
    expect(sourceKeys[0]).toBe(sourceKeys[1]);
    expect([...identifierAttempts.values()]).toEqual([1, 1, 2]);
  });

  it('records concurrent failed attempts atomically through the shared limiter contract', async () => {
    const attempts = await Promise.allSettled([
      service.authenticateWithPassword({
        email: 'USER@example.com',
        password: 'incorrect password',
        remoteAddress: '198.51.100.30',
      }),
      service.authenticateWithPassword({
        email: 'user@example.com',
        password: 'incorrect password',
        remoteAddress: '198.51.100.31',
      }),
    ]);

    expect(attempts.every((attempt) => attempt.status === 'rejected')).toBe(
      true,
    );
    expect([...identifierAttempts.values()]).toEqual([2]);
  });

  it('fails closed when rate-limit persistence is unavailable', async () => {
    rateLimitFailure.value = true;
    await expect(
      service.authenticateWithPassword({
        email: 'user@example.com',
        password: 'incorrect password',
        remoteAddress: '198.51.100.40',
      }),
    ).rejects.toMatchObject({ code: 'PERSISTENCE_ERROR' });
    expect(store.sessions.size).toBe(0);
  });

  it('fails closed when the account-targeted failure signal cannot be persisted', async () => {
    identifierRateLimitFailure.value = true;
    await expect(
      service.authenticateWithPassword({
        email: 'user@example.com',
        password: 'incorrect password',
      }),
    ).rejects.toMatchObject({ code: 'PERSISTENCE_ERROR' });
    expect(store.sessions.size).toBe(0);
  });

  it('uses bounded progressive failure backoff without imposing an account lock', () => {
    expect(
      [1, 2, 3, 4, 5, 6, 7, 8].map(failedLoginBackoffMilliseconds),
    ).toEqual([0, 0, 100, 200, 400, 800, 1600, 1600]);
    expect(failedLoginBackoffMilliseconds(Number.MAX_SAFE_INTEGER)).toBe(1600);
    expect(failedLoginBackoffMilliseconds(Number.NaN)).toBe(0);
  });

  it('rotates refresh tokens and revokes a session after a proven replay', async () => {
    const issued = await service.authenticateWithPassword({
      email: 'user@example.com',
      password: 'correct horse battery staple',
    });
    const rotated = await service.refreshSession(issued.refreshToken);
    expect(rotated.refreshToken).not.toBe(issued.refreshToken);
    expect(
      await service.authenticateAccessToken(issued.accessToken),
    ).toBeNull();
    expect(
      await service.authenticateAccessToken(rotated.accessToken),
    ).not.toBeNull();

    await expect(
      service.refreshSession(issued.refreshToken),
    ).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
    });
    expect(store.sessions.get(issued.sessionId)?.revokedReason).toBe(
      'REFRESH_TOKEN_REUSE',
    );
    expect(
      await service.authenticateAccessToken(rotated.accessToken),
    ).toBeNull();
  });

  it('requires active workspace membership before building a tenant principal', async () => {
    const issued = await service.authenticateWithPassword({
      email: 'user@example.com',
      password: 'correct horse battery staple',
    });
    const principal = await service.authenticateAccessToken(issued.accessToken);
    expect(principal).not.toBeNull();
    expect(isTrustedAuthenticatedPrincipal(principal)).toBe(true);
    store.workspaceAccess = false;
    await expect(
      service.authenticateWorkspaceAccess(
        principal!,
        '20000000-0000-4000-8000-000000000002',
      ),
    ).resolves.toBeNull();
  });

  it('invalidates sessions after the account security version changes', async () => {
    const issued = await service.authenticateWithPassword({
      email: 'user@example.com',
      password: 'correct horse battery staple',
    });
    store.identity = {
      ...store.identity,
      accountStatus: 'SUSPENDED',
      accountVersion: 3,
    };
    await expect(
      service.authenticateAccessToken(issued.accessToken),
    ).resolves.toBeNull();
    store.identity = {
      ...store.identity,
      accountStatus: 'ACTIVE',
      accountVersion: 4,
    };
    await expect(
      service.authenticateAccessToken(issued.accessToken),
    ).resolves.toBeNull();
  });

  it('changes the password and revokes every active session atomically', async () => {
    const issued = await service.authenticateWithPassword({
      email: 'user@example.com',
      password: 'correct horse battery staple',
    });
    const principal = await service.authenticateAccessToken(issued.accessToken);
    expect(principal).not.toBeNull();
    await service.changePassword(
      principal!,
      'correct horse battery staple',
      'a completely different secure passphrase',
    );
    expect(store.sessions.get(issued.sessionId)?.revokedReason).toBe(
      'PASSWORD_CHANGED',
    );
    expect(store.identity.credential?.passwordHash).toBe(
      'test-hash:a completely different secure passphrase',
    );
  });

  it('rejects a structurally forged principal from internal calls', async () => {
    const forgedPrincipal = {
      [TRUSTED_PRINCIPAL_BRAND]: true,
      actorType: 'HUMAN',
      accountId,
      sessionId: '81c68d3d-6804-42c7-9547-07442bb12f41',
      authenticationMethod: 'PASSWORD',
      authenticatedAt: new Date(),
      sessionVersion: 1,
    } as unknown as AuthenticatedPrincipal;

    await expect(service.listSessions(forgedPrincipal)).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
    });
  });
});
