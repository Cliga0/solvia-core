import {
  AuthSessionSnapshot,
  LoginIdentitySnapshot,
  RefreshTokenSnapshot,
  SessionRevocationReason,
} from './authentication.types';

export const AUTHENTICATION_STORE = Symbol('AUTHENTICATION_STORE');
export const AUTHENTICATION_RATE_LIMITER = Symbol(
  'AUTHENTICATION_RATE_LIMITER',
);
export const PASSWORD_HASHER = Symbol('PASSWORD_HASHER');
export const AUTHENTICATION_TRANSACTION_MANAGER = Symbol(
  'AUTHENTICATION_TRANSACTION_MANAGER',
);

export const AUTHENTICATION_TRANSACTION_BRAND: unique symbol = Symbol(
  'AUTHENTICATION_TRANSACTION_BRAND',
);

export interface AuthenticationTransaction {
  readonly [AUTHENTICATION_TRANSACTION_BRAND]: true;
}

export interface AuthenticationTransactionManager {
  transaction<T>(
    work: (transaction: AuthenticationTransaction) => Promise<T>,
  ): Promise<T>;
}

export interface AuthenticationStore {
  findLoginIdentityByPrimaryEmail(
    normalizedEmail: string,
  ): Promise<LoginIdentitySnapshot | null>;
  findLoginIdentityByAccountId(
    accountId: string,
  ): Promise<LoginIdentitySnapshot | null>;
  createPasswordCredential(
    transaction: AuthenticationTransaction,
    accountId: string,
    passwordHash: string,
    now: Date,
  ): Promise<boolean>;
  updatePasswordCredential(
    transaction: AuthenticationTransaction,
    accountId: string,
    expectedVersion: number,
    passwordHash: string,
    now: Date,
  ): Promise<boolean>;
  createSession(
    transaction: AuthenticationTransaction,
    input: AuthSessionSnapshot,
    initialRefreshToken: RefreshTokenSnapshot,
  ): Promise<boolean>;
  findRefreshTokenReferenceByHash(
    tokenHash: string,
  ): Promise<{ id: string; sessionId: string; accountId: string } | null>;
  lockAccountIdentity(
    transaction: AuthenticationTransaction,
    accountId: string,
  ): Promise<LoginIdentitySnapshot | null>;
  lockSession(
    transaction: AuthenticationTransaction,
    sessionId: string,
  ): Promise<AuthSessionSnapshot | null>;
  lockRefreshToken(
    transaction: AuthenticationTransaction,
    tokenId: string,
    sessionId: string,
  ): Promise<RefreshTokenSnapshot | null>;
  rotateSession(
    transaction: AuthenticationTransaction,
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
  ): Promise<AuthSessionSnapshot | null>;
  findActiveSessionByAccessTokenHash(
    tokenHash: string,
    now: Date,
    idleTimeoutMilliseconds: number,
  ): Promise<AuthSessionSnapshot | null>;
  canAccessWorkspace(accountId: string, workspaceId: string): Promise<boolean>;
  revokeSession(
    transaction: AuthenticationTransaction,
    sessionId: string,
    reason: SessionRevocationReason,
    now: Date,
  ): Promise<boolean>;
  revokeAllSessions(
    transaction: AuthenticationTransaction,
    accountId: string,
    reason: SessionRevocationReason,
    now: Date,
  ): Promise<number>;
  listSessions(accountId: string, now: Date): Promise<AuthSessionSnapshot[]>;
}

export interface AuthenticationRateLimiter {
  consume(
    keyHash: string,
    now: Date,
    windowMilliseconds: number,
    maximumAttempts: number,
  ): Promise<boolean>;
  recordFailedIdentifierAttempt(
    keyHash: string,
    now: Date,
    windowMilliseconds: number,
  ): Promise<number>;
  clearFailedIdentifierAttempts(
    transaction: AuthenticationTransaction,
    keyHash: string,
  ): Promise<void>;
}

export interface PasswordHasher {
  hash(password: string): Promise<string>;
  verify(password: string, passwordHash: string): Promise<boolean>;
  needsRehash(passwordHash: string): boolean;
  verifyDummy(password: string): Promise<void>;
}
