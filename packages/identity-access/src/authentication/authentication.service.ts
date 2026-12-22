import { createHmac, createHash, randomBytes, randomUUID } from 'node:crypto';

import { IdentityAccessError } from '../domain/identity-access.error';
import { normalizeEmail } from '../domain/identity-access.types';
import {
  AuthenticationRateLimiter,
  AuthenticationStore,
  AuthenticationTransactionManager,
  PasswordHasher,
} from './authentication.ports';
import {
  AuthSessionSnapshot,
  AuthenticatedPrincipal,
  IssuedSession,
  ListedSession,
  LoginIdentitySnapshot,
  RefreshTokenSnapshot,
  assertAuthenticationUuid,
  TRUSTED_PRINCIPAL_BRAND,
} from './authentication.types';

const TOKEN_PATTERN = /^solvia\.(access|refresh)\.v1\.[A-Za-z0-9_-]{43}$/;
const ACCESS_LIFETIME_MS = 15 * 60 * 1000;
const IDLE_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;
const ABSOLUTE_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;
const RATE_WINDOW_MS = 15 * 60 * 1000;
const ADDRESS_RATE_LIMIT = 100;
const MAX_FAILED_LOGIN_DELAY_MS = 1_600;
const MIN_PASSWORD_CODE_POINTS = 12;
const MAX_PASSWORD_BYTES = 1024;
const trustedPrincipals = new WeakSet<object>();

export type AuthenticationServiceOptions = {
  rateLimitHmacKey: string;
};

export class AuthenticationService {
  constructor(
    private readonly transactions: AuthenticationTransactionManager,
    private readonly store: AuthenticationStore,
    private readonly passwords: PasswordHasher,
    private readonly rateLimiter: AuthenticationRateLimiter,
    private readonly options: AuthenticationServiceOptions,
  ) {
    if (Buffer.byteLength(options.rateLimitHmacKey, 'utf8') < 32) {
      throw new Error('Authentication rate-limit key must contain 32 bytes');
    }
  }

  async registerPasswordCredential(
    accountId: string,
    password: string,
  ): Promise<void> {
    assertAuthenticationUuid(accountId, 'accountId');
    assertPasswordPolicy(password);
    const identity = await this.store.findLoginIdentityByAccountId(accountId);
    if (!isEligibleIdentity(identity)) {
      throw new IdentityAccessError(
        'INVALID_STATE',
        'An active account with a verified primary email is required',
      );
    }
    if (identity.credential) {
      throw new IdentityAccessError(
        'CONFLICT',
        'A password credential already exists for this account',
      );
    }

    const passwordHash = await this.passwords.hash(password);
    const created = await this.transactions.transaction((transaction) =>
      this.store.createPasswordCredential(
        transaction,
        accountId,
        passwordHash,
        new Date(),
      ),
    );
    if (!created) {
      throw new IdentityAccessError(
        'CONFLICT',
        'The account changed or already has a password credential',
      );
    }
  }

  async authenticateWithPassword(input: {
    email: string;
    password: string;
    remoteAddress?: string;
  }): Promise<IssuedSession> {
    const attemptStartedAt = new Date();
    if (input.remoteAddress) {
      await this.assertAttemptAllowed(
        'address',
        input.remoteAddress,
        attemptStartedAt,
        ADDRESS_RATE_LIMIT,
      );
    }
    let normalizedEmail: string;
    try {
      normalizedEmail = normalizeEmail(input.email);
    } catch {
      await this.passwords.verifyDummy(input.password);
      throw invalidCredentials();
    }

    const now = new Date();
    const identifierKeyHash = this.rateLimitKey('email', normalizedEmail);
    const identity =
      await this.store.findLoginIdentityByPrimaryEmail(normalizedEmail);
    const credential = identity?.credential ?? null;
    let passwordMatches = false;
    try {
      passwordMatches = await this.passwords.verify(
        input.password,
        credential?.passwordHash ?? '',
      );
    } catch {
      passwordMatches = false;
    }
    if (!credential) {
      await this.passwords.verifyDummy(input.password);
    }

    if (
      !passwordMatches ||
      !isEligibleIdentity(identity) ||
      credential?.status !== 'ACTIVE'
    ) {
      const failedAttempts =
        await this.rateLimiter.recordFailedIdentifierAttempt(
          identifierKeyHash,
          now,
          RATE_WINDOW_MS,
        );
      const delay = failedLoginBackoffMilliseconds(failedAttempts);
      if (delay > 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, delay));
      }
      throw invalidCredentials();
    }

    const replacementHash = this.passwords.needsRehash(credential.passwordHash)
      ? await this.passwords.hash(input.password)
      : undefined;
    const accessToken = createOpaqueToken('access');
    const refreshToken = createOpaqueToken('refresh');
    const nextCredentialVersion =
      credential.version + (replacementHash ? 1 : 0);
    const session = newSession({
      accountId: identity.accountId,
      accountVersion: identity.accountVersion,
      credentialVersion: nextCredentialVersion,
      accessTokenHash: hashToken(accessToken),
      now,
    });

    const created = await this.transactions.transaction(async (transaction) => {
      if (replacementHash) {
        const updated = await this.store.updatePasswordCredential(
          transaction,
          identity.accountId,
          credential.version,
          replacementHash,
          now,
        );
        if (!updated) {
          return false;
        }
      }
      const sessionCreated = await this.store.createSession(
        transaction,
        session,
        newRefreshToken(session.id, 1, refreshToken, session.absoluteExpiresAt),
      );
      if (sessionCreated) {
        await this.rateLimiter.clearFailedIdentifierAttempts(
          transaction,
          identifierKeyHash,
        );
      }
      return sessionCreated;
    });
    if (!created) {
      throw invalidCredentials();
    }

    return toIssuedSession(session, accessToken, refreshToken);
  }

  async refreshSession(refreshToken: string): Promise<IssuedSession> {
    assertOpaqueToken(refreshToken, 'refresh');
    const tokenHash = hashToken(refreshToken);
    const reference =
      await this.store.findRefreshTokenReferenceByHash(tokenHash);
    if (!reference) {
      throw invalidSession();
    }

    const now = new Date();
    const accessToken = createOpaqueToken('access');
    const nextRefreshToken = createOpaqueToken('refresh');
    const outcome = await this.transactions.transaction(async (transaction) => {
      const identity = await this.store.lockAccountIdentity(
        transaction,
        reference.accountId,
      );
      const session = await this.store.lockSession(
        transaction,
        reference.sessionId,
      );
      if (!session) {
        return { kind: 'invalid' as const };
      }
      if (!identity || !isEligibleIdentity(identity)) {
        await this.store.revokeSession(
          transaction,
          session.id,
          'ACCOUNT_STATE_CHANGED',
          now,
        );
        return { kind: 'invalid' as const };
      }
      const presented = await this.store.lockRefreshToken(
        transaction,
        reference.id,
        session.id,
      );
      if (!presented) {
        return { kind: 'invalid' as const };
      }
      if (presented.consumedAt) {
        await this.store.revokeSession(
          transaction,
          session.id,
          'REFRESH_TOKEN_REUSE',
          now,
        );
        return { kind: 'reused' as const };
      }
      if (
        presented.revokedAt ||
        presented.expiresAt.getTime() <= now.getTime() ||
        session.revokedAt ||
        session.absoluteExpiresAt.getTime() <= now.getTime() ||
        session.idleExpiresAt.getTime() <= now.getTime() ||
        session.accountStatus !== 'ACTIVE' ||
        session.credentialStatus !== 'ACTIVE' ||
        identity.accountVersion !== session.accountVersion ||
        !identity.credential ||
        identity.credential.version !== session.credentialVersion ||
        identity.credential.status !== 'ACTIVE'
      ) {
        await this.store.revokeSession(
          transaction,
          session.id,
          'ACCOUNT_STATE_CHANGED',
          now,
        );
        return { kind: 'invalid' as const };
      }

      const next = newRefreshToken(
        session.id,
        presented.generation + 1,
        nextRefreshToken,
        session.absoluteExpiresAt,
      );
      const rotated = await this.store.rotateSession(transaction, {
        sessionId: session.id,
        currentRefreshTokenId: presented.id,
        expectedVersion: session.version,
        accessTokenHash: hashToken(accessToken),
        accessExpiresAt: earlierDate(
          new Date(now.getTime() + ACCESS_LIFETIME_MS),
          session.absoluteExpiresAt,
        ),
        idleExpiresAt: earlierDate(
          new Date(now.getTime() + IDLE_LIFETIME_MS),
          session.absoluteExpiresAt,
        ),
        lastActiveAt: now,
        nextRefreshToken: next,
      });
      return rotated
        ? { kind: 'rotated' as const, session: rotated }
        : { kind: 'invalid' as const };
    });

    if (outcome.kind !== 'rotated') {
      throw invalidSession();
    }

    return toIssuedSession(outcome.session, accessToken, nextRefreshToken);
  }

  async authenticateAccessToken(
    token: string,
  ): Promise<AuthenticatedPrincipal | null> {
    if (!isOpaqueToken(token, 'access')) {
      return null;
    }
    const now = new Date();
    const session = await this.store.findActiveSessionByAccessTokenHash(
      hashToken(token),
      now,
      IDLE_LIFETIME_MS,
    );
    if (!session) {
      return null;
    }
    return createTrustedPrincipal({
      actorType: 'HUMAN',
      accountId: session.accountId,
      sessionId: session.id,
      authenticationMethod: 'PASSWORD',
      authenticatedAt: session.createdAt,
      sessionVersion: session.version,
    });
  }

  async authenticateWorkspaceAccess(
    principal: AuthenticatedPrincipal,
    workspaceId: string,
  ): Promise<AuthenticatedPrincipal | null> {
    assertTrustedPrincipal(principal);
    if (
      !(await this.store.canAccessWorkspace(principal.accountId, workspaceId))
    ) {
      return null;
    }
    return createTrustedPrincipal({
      actorType: principal.actorType,
      accountId: principal.accountId,
      sessionId: principal.sessionId,
      authenticationMethod: principal.authenticationMethod,
      authenticatedAt: principal.authenticatedAt,
      sessionVersion: principal.sessionVersion,
      workspaceId,
    });
  }

  async revokeSession(
    principal: AuthenticatedPrincipal,
    sessionId: string,
  ): Promise<void> {
    assertTrustedPrincipal(principal);
    if (sessionId !== principal.sessionId) {
      throw new IdentityAccessError('FORBIDDEN', 'Session access denied');
    }
    await this.transactions.transaction((transaction) =>
      this.store.revokeSession(
        transaction,
        sessionId,
        'USER_LOGOUT',
        new Date(),
      ),
    );
  }

  async revokeListedSession(
    principal: AuthenticatedPrincipal,
    sessionId: string,
  ): Promise<void> {
    assertTrustedPrincipal(principal);
    const sessions = await this.store.listSessions(
      principal.accountId,
      new Date(),
    );
    if (!sessions.some((session) => session.id === sessionId)) {
      throw new IdentityAccessError('NOT_FOUND', 'Session was not found');
    }
    await this.transactions.transaction((transaction) =>
      this.store.revokeSession(
        transaction,
        sessionId,
        'USER_LOGOUT',
        new Date(),
      ),
    );
  }

  async revokeAllSessions(principal: AuthenticatedPrincipal): Promise<number> {
    assertTrustedPrincipal(principal);
    return await this.transactions.transaction((transaction) =>
      this.store.revokeAllSessions(
        transaction,
        principal.accountId,
        'USER_LOGOUT',
        new Date(),
      ),
    );
  }

  async listSessions(
    principal: AuthenticatedPrincipal,
  ): Promise<ListedSession[]> {
    assertTrustedPrincipal(principal);
    const now = new Date();
    const sessions = await this.store.listSessions(principal.accountId, now);
    return sessions.map((session) => ({
      id: session.id,
      createdAt: session.createdAt,
      lastActiveAt: session.lastActiveAt,
      accessExpiresAt: session.accessExpiresAt,
      expiresAt: session.absoluteExpiresAt,
      current: session.id === principal.sessionId,
    }));
  }

  async changePassword(
    principal: AuthenticatedPrincipal,
    currentPassword: string,
    newPassword: string,
  ): Promise<void> {
    assertTrustedPrincipal(principal);
    assertPasswordPolicy(newPassword);
    const identity = await this.store.findLoginIdentityByAccountId(
      principal.accountId,
    );
    const credential = identity?.credential;
    if (
      !isEligibleIdentity(identity) ||
      !credential ||
      credential.status !== 'ACTIVE'
    ) {
      throw invalidCredentials();
    }
    let validCurrentPassword = false;
    try {
      validCurrentPassword = await this.passwords.verify(
        currentPassword,
        credential.passwordHash,
      );
    } catch {
      validCurrentPassword = false;
    }
    if (!validCurrentPassword) {
      throw invalidCredentials();
    }

    const passwordHash = await this.passwords.hash(newPassword);
    const now = new Date();
    await this.transactions.transaction(async (transaction) => {
      const currentIdentity = await this.store.lockAccountIdentity(
        transaction,
        principal.accountId,
      );
      const currentSession = await this.store.lockSession(
        transaction,
        principal.sessionId,
      );
      if (
        !isEligibleIdentity(currentIdentity) ||
        !currentIdentity.credential ||
        currentIdentity.credential.status !== 'ACTIVE' ||
        !currentSession ||
        currentSession.revokedAt ||
        currentSession.absoluteExpiresAt <= now ||
        currentSession.idleExpiresAt <= now ||
        currentSession.accountVersion !== currentIdentity.accountVersion ||
        currentSession.credentialVersion !== currentIdentity.credential.version
      ) {
        throw invalidSession();
      }
      const changed = await this.store.updatePasswordCredential(
        transaction,
        principal.accountId,
        credential.version,
        passwordHash,
        now,
      );
      if (!changed) {
        throw new IdentityAccessError(
          'CONFLICT',
          'Credential changed concurrently',
        );
      }
      await this.store.revokeAllSessions(
        transaction,
        principal.accountId,
        'PASSWORD_CHANGED',
        now,
      );
    });
  }

  private async assertAttemptAllowed(
    kind: 'address',
    value: string,
    now: Date,
    limit: number,
  ): Promise<void> {
    const keyHash = this.rateLimitKey(kind, value);
    const allowed = await this.rateLimiter.consume(
      keyHash,
      now,
      RATE_WINDOW_MS,
      limit,
    );
    if (!allowed) {
      throw new IdentityAccessError(
        'RATE_LIMITED',
        'Too many authentication attempts. Try again later.',
      );
    }
  }

  private rateLimitKey(kind: 'email' | 'address', value: string): string {
    return createHmac('sha256', this.options.rateLimitHmacKey)
      .update(`${kind}:${value}`)
      .digest('hex');
  }
}

export function failedLoginBackoffMilliseconds(failedAttempts: number): number {
  if (!Number.isSafeInteger(failedAttempts) || failedAttempts < 3) {
    return 0;
  }
  return Math.min(
    100 * 2 ** Math.min(failedAttempts - 3, 4),
    MAX_FAILED_LOGIN_DELAY_MS,
  );
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function isOpaqueToken(
  token: string,
  kind: 'access' | 'refresh',
): boolean {
  return TOKEN_PATTERN.test(token) && token.startsWith(`solvia.${kind}.v1.`);
}

function assertOpaqueToken(token: string, kind: 'access' | 'refresh'): void {
  if (!isOpaqueToken(token, kind)) {
    throw invalidSession();
  }
}

function createOpaqueToken(kind: 'access' | 'refresh'): string {
  return `solvia.${kind}.v1.${randomBytes(32).toString('base64url')}`;
}

function newSession(input: {
  accountId: string;
  accountVersion: number;
  credentialVersion: number;
  accessTokenHash: string;
  now: Date;
}): AuthSessionSnapshot {
  const absoluteExpiresAt = new Date(
    input.now.getTime() + ABSOLUTE_LIFETIME_MS,
  );
  return {
    id: randomUUID(),
    accountId: input.accountId,
    accountVersion: input.accountVersion,
    credentialVersion: input.credentialVersion,
    accessTokenHash: input.accessTokenHash,
    createdAt: input.now,
    accessExpiresAt: earlierDate(
      new Date(input.now.getTime() + ACCESS_LIFETIME_MS),
      absoluteExpiresAt,
    ),
    absoluteExpiresAt,
    idleExpiresAt: earlierDate(
      new Date(input.now.getTime() + IDLE_LIFETIME_MS),
      absoluteExpiresAt,
    ),
    lastActiveAt: input.now,
    revokedAt: null,
    revokedReason: null,
    version: 1,
    accountStatus: 'ACTIVE',
    credentialStatus: 'ACTIVE',
  };
}

function newRefreshToken(
  sessionId: string,
  generation: number,
  token: string,
  expiresAt: Date,
): RefreshTokenSnapshot {
  return {
    id: randomUUID(),
    sessionId,
    tokenHash: hashToken(token),
    generation,
    expiresAt,
    consumedAt: null,
    revokedAt: null,
  };
}

function toIssuedSession(
  session: AuthSessionSnapshot,
  accessToken: string,
  refreshToken: string,
): IssuedSession {
  return {
    sessionId: session.id,
    accountId: session.accountId,
    accessToken,
    refreshToken,
    accessExpiresAt: session.accessExpiresAt,
    expiresAt: session.absoluteExpiresAt,
  };
}

function earlierDate(left: Date, right: Date): Date {
  return left.getTime() <= right.getTime() ? left : right;
}

function isEligibleIdentity(
  identity: LoginIdentitySnapshot | null,
): identity is LoginIdentitySnapshot {
  return (
    identity !== null &&
    identity.accountStatus === 'ACTIVE' &&
    identity.primaryEmailVerified
  );
}

export function isTrustedAuthenticatedPrincipal(
  value: unknown,
): value is AuthenticatedPrincipal {
  if (value === null || typeof value !== 'object') {
    return false;
  }

  const principal = value as Partial<AuthenticatedPrincipal>;

  return (
    trustedPrincipals.has(principal) &&
    principal[TRUSTED_PRINCIPAL_BRAND] === true &&
    principal.actorType === 'HUMAN' &&
    typeof principal.accountId === 'string' &&
    typeof principal.sessionId === 'string' &&
    principal.authenticationMethod === 'PASSWORD' &&
    principal.authenticatedAt instanceof Date &&
    Number.isFinite(principal.authenticatedAt.getTime()) &&
    Number.isSafeInteger(principal.sessionVersion) &&
    (principal.sessionVersion ?? 0) > 0 &&
    (principal.workspaceId === undefined ||
      typeof principal.workspaceId === 'string')
  );
}

function createTrustedPrincipal(
  principal: Omit<AuthenticatedPrincipal, typeof TRUSTED_PRINCIPAL_BRAND>,
): AuthenticatedPrincipal {
  const authenticatedAt = principal.authenticatedAt.getTime();
  const trusted = Object.freeze(
    Object.defineProperties(
      {
        actorType: principal.actorType,
        accountId: principal.accountId,
        sessionId: principal.sessionId,
        authenticationMethod: principal.authenticationMethod,
        sessionVersion: principal.sessionVersion,
        ...(principal.workspaceId
          ? { workspaceId: principal.workspaceId }
          : {}),
        [TRUSTED_PRINCIPAL_BRAND]: true as const,
      },
      {
        authenticatedAt: {
          enumerable: true,
          get: () => new Date(authenticatedAt),
        },
      },
    ),
  );
  trustedPrincipals.add(trusted);
  return trusted as AuthenticatedPrincipal;
}

function assertTrustedPrincipal(
  principal: AuthenticatedPrincipal,
): asserts principal is AuthenticatedPrincipal {
  if (!isTrustedAuthenticatedPrincipal(principal)) {
    throw new IdentityAccessError(
      'UNAUTHENTICATED',
      'A verified authentication principal is required',
    );
  }
}

export function assertPasswordPolicy(password: string): void {
  if (
    typeof password !== 'string' ||
    [...password].length < MIN_PASSWORD_CODE_POINTS ||
    Buffer.byteLength(password, 'utf8') > MAX_PASSWORD_BYTES ||
    password.includes('\0')
  ) {
    throw new IdentityAccessError(
      'INVALID_INPUT',
      'Password must contain at least 12 characters and be at most 1024 UTF-8 bytes',
    );
  }
}

function invalidCredentials(): IdentityAccessError {
  return new IdentityAccessError(
    'UNAUTHENTICATED',
    'Invalid email or password',
  );
}

function invalidSession(): IdentityAccessError {
  return new IdentityAccessError(
    'UNAUTHENTICATED',
    'Session is invalid or expired',
  );
}
