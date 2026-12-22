import {
  IdentityAccessError,
  IdentityAccessErrorCode,
} from '../domain/identity-access.error';
import { assertUuid } from '../domain/identity-access.types';

export type PasswordCredentialStatus = 'ACTIVE' | 'REVOKED';
export type SessionRevocationReason =
  | 'USER_LOGOUT'
  | 'PASSWORD_CHANGED'
  | 'REFRESH_TOKEN_REUSE'
  | 'ACCOUNT_STATE_CHANGED'
  | 'ADMINISTRATIVE';

export type PasswordCredentialSnapshot = {
  accountId: string;
  passwordHash: string;
  status: PasswordCredentialStatus;
  version: number;
};

export type LoginIdentitySnapshot = {
  accountId: string;
  accountStatus: string;
  accountVersion: number;
  primaryEmailVerified: boolean;
  credential: PasswordCredentialSnapshot | null;
};

export type AuthSessionSnapshot = {
  id: string;
  accountId: string;
  accountVersion: number;
  credentialVersion: number;
  accessTokenHash: string;
  createdAt: Date;
  accessExpiresAt: Date;
  absoluteExpiresAt: Date;
  idleExpiresAt: Date;
  lastActiveAt: Date;
  revokedAt: Date | null;
  revokedReason: SessionRevocationReason | null;
  version: number;
  accountStatus: string;
  credentialStatus: PasswordCredentialStatus;
};

export type RefreshTokenSnapshot = {
  id: string;
  sessionId: string;
  tokenHash: string;
  generation: number;
  expiresAt: Date;
  consumedAt: Date | null;
  revokedAt: Date | null;
};

export const TRUSTED_PRINCIPAL_BRAND: unique symbol = Symbol(
  'SOLVIA_TRUSTED_PRINCIPAL',
);

export type AuthenticatedPrincipal = {
  readonly [TRUSTED_PRINCIPAL_BRAND]: true;
  readonly actorType: 'HUMAN';
  readonly accountId: string;
  readonly sessionId: string;
  readonly authenticationMethod: 'PASSWORD';
  readonly authenticatedAt: Date;
  readonly sessionVersion: number;
  readonly workspaceId?: string;
};

export type IssuedSession = {
  sessionId: string;
  accountId: string;
  accessToken: string;
  refreshToken: string;
  accessExpiresAt: Date;
  expiresAt: Date;
};

export type ListedSession = {
  id: string;
  createdAt: Date;
  lastActiveAt: Date;
  accessExpiresAt: Date;
  expiresAt: Date;
  current: boolean;
};

export function assertAuthenticationUuid(value: string, label: string): string {
  try {
    return assertUuid(value, label);
  } catch {
    throw new IdentityAccessError('INVALID_INPUT', `${label} is invalid`);
  }
}

export function authenticationError(
  code: IdentityAccessErrorCode,
  message: string,
): IdentityAccessError {
  return new IdentityAccessError(code, message);
}
