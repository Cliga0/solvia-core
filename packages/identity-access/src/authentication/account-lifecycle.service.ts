import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';

import { IdentityAccessError } from '../domain/identity-access.error';
import {
  Account,
  AccountEmail,
  normalizeEmail,
} from '../domain/identity-access.types';
import {
  AuthenticationRateLimiter,
  PasswordHasher,
} from './authentication.ports';
import {
  AccountLifecycleStore,
  EmailOutboxCipher,
} from './account-lifecycle.ports';
import {
  AccountLifecycleRequestResult,
  AccountLifecycleTokenKind,
  AccountLifecycleTokenMaterial,
  LifecycleEmailMessage,
  PersistedAccountLifecycleToken,
} from './account-lifecycle.types';
import { assertPasswordPolicy } from './authentication.service';

const EMAIL_VERIFICATION_LIFETIME_MS = 60 * 60 * 1000;
const PASSWORD_RESET_LIFETIME_MS = 30 * 60 * 1000;
const REQUEST_WINDOW_MS = 60 * 60 * 1000;
const VERIFY_WINDOW_MS = 15 * 60 * 1000;

export type AccountLifecycleServiceOptions = {
  rateLimitHmacKey: string;
};

export class AccountLifecycleService {
  constructor(
    private readonly store: AccountLifecycleStore,
    private readonly passwords: PasswordHasher,
    private readonly rateLimiter: AuthenticationRateLimiter,
    private readonly outboxCipher: EmailOutboxCipher,
    private readonly options: AccountLifecycleServiceOptions,
  ) {
    if (Buffer.byteLength(options.rateLimitHmacKey, 'utf8') < 32) {
      throw new Error('Authentication rate-limit key must contain 32 bytes');
    }
  }

  async registerAccount(input: {
    email: string;
    password: string;
    remoteAddress: string;
  }): Promise<AccountLifecycleRequestResult> {
    const now = new Date();
    await this.assertSourceAllowed(
      'registration',
      input.remoteAddress,
      now,
      10,
    );
    const normalizedEmail = normalizeEmail(input.email);
    assertPasswordPolicy(input.password);
    const passwordHash = await this.passwords.hash(input.password);
    const accountId = randomUUID();
    const email = AccountEmail.create({
      id: randomUUID(),
      accountId,
      email: normalizedEmail,
      now,
    });
    const account = Account.create({
      id: accountId,
      primaryEmailId: email.id,
      now,
    });
    const token = createLifecycleToken(
      'EMAIL_VERIFICATION',
      now,
      EMAIL_VERIFICATION_LIFETIME_MS,
    );
    const persistedToken: PersistedAccountLifecycleToken = {
      ...token.material,
      accountId,
      emailId: email.id,
      credentialVersion: null,
    };
    const outboxMessage = createOutboxMessage(
      'EMAIL_VERIFICATION',
      normalizedEmail,
      token.raw,
      token.material.createdAt,
      token.material.expiresAt,
      token.material.tokenHash,
      this.outboxCipher,
    );

    const created = await this.store.registerPendingAccount({
      account,
      email,
      passwordHash,
      verificationToken: persistedToken,
      outboxMessage,
    });
    if (!created) {
      return { accepted: true, deliveryStatus: 'NOT_ATTEMPTED' };
    }

    return { accepted: true, deliveryStatus: 'QUEUED' };
  }

  async resendEmailVerification(input: {
    email: string;
    remoteAddress: string;
  }): Promise<AccountLifecycleRequestResult> {
    const now = new Date();
    await this.assertSourceAllowed(
      'verification-resend',
      input.remoteAddress,
      now,
      20,
    );
    const normalizedEmail = normalizeEmail(input.email);
    const token = createLifecycleToken(
      'EMAIL_VERIFICATION',
      now,
      EMAIL_VERIFICATION_LIFETIME_MS,
    );
    const outboxMessage = createOutboxMessage(
      'EMAIL_VERIFICATION',
      normalizedEmail,
      token.raw,
      token.material.createdAt,
      token.material.expiresAt,
      token.material.tokenHash,
      this.outboxCipher,
    );
    const issued = await this.store.issueEmailVerificationToken(
      normalizedEmail,
      token.material,
      outboxMessage,
    );
    if (!issued) {
      return { accepted: true, deliveryStatus: 'NOT_ATTEMPTED' };
    }
    return { accepted: true, deliveryStatus: 'QUEUED' };
  }

  async verifyEmail(input: {
    token: string;
    remoteAddress: string;
  }): Promise<void> {
    const now = new Date();
    await this.assertSourceAllowed(
      'verification-consume',
      input.remoteAddress,
      now,
      30,
    );
    if (!isLifecycleToken(input.token, 'EMAIL_VERIFICATION')) {
      throw invalidLifecycleProof();
    }
    const consumed = await this.store.consumeEmailVerificationToken(
      hashLifecycleToken('EMAIL_VERIFICATION', input.token),
      now,
    );
    if (!consumed) {
      throw invalidLifecycleProof();
    }
  }

  async requestPasswordReset(input: {
    email: string;
    remoteAddress: string;
  }): Promise<AccountLifecycleRequestResult> {
    const now = new Date();
    await this.assertSourceAllowed(
      'password-reset-request',
      input.remoteAddress,
      now,
      20,
    );
    const normalizedEmail = normalizeEmail(input.email);
    const token = createLifecycleToken(
      'PASSWORD_RESET',
      now,
      PASSWORD_RESET_LIFETIME_MS,
    );
    const outboxMessage = createOutboxMessage(
      'PASSWORD_RESET',
      normalizedEmail,
      token.raw,
      token.material.createdAt,
      token.material.expiresAt,
      token.material.tokenHash,
      this.outboxCipher,
    );
    const issued = await this.store.issuePasswordResetToken(
      normalizedEmail,
      token.material,
      outboxMessage,
    );
    if (!issued) {
      return { accepted: true, deliveryStatus: 'NOT_ATTEMPTED' };
    }
    return { accepted: true, deliveryStatus: 'QUEUED' };
  }

  async completePasswordReset(input: {
    token: string;
    newPassword: string;
    remoteAddress: string;
  }): Promise<void> {
    const now = new Date();
    await this.assertSourceAllowed(
      'password-reset-complete',
      input.remoteAddress,
      now,
      20,
    );
    assertPasswordPolicy(input.newPassword);
    if (!isLifecycleToken(input.token, 'PASSWORD_RESET')) {
      throw invalidLifecycleProof();
    }
    const passwordHash = await this.passwords.hash(input.newPassword);
    const completed = await this.store.completePasswordReset(
      hashLifecycleToken('PASSWORD_RESET', input.token),
      passwordHash,
      now,
    );
    if (!completed) {
      throw invalidLifecycleProof();
    }
  }

  private async assertSourceAllowed(
    operation: string,
    remoteAddress: string,
    now: Date,
    maximumAttempts: number,
  ): Promise<void> {
    if (
      typeof remoteAddress !== 'string' ||
      remoteAddress.length === 0 ||
      remoteAddress.length > 128
    ) {
      throw new IdentityAccessError(
        'RATE_LIMITED',
        'Request source could not be verified',
      );
    }
    const keyHash = createHmac('sha256', this.options.rateLimitHmacKey)
      .update(`account-lifecycle:${operation}:${remoteAddress}`)
      .digest('hex');
    const window = operation.endsWith('consume')
      ? VERIFY_WINDOW_MS
      : REQUEST_WINDOW_MS;
    const allowed = await this.rateLimiter.consume(
      keyHash,
      now,
      window,
      maximumAttempts,
    );
    if (!allowed) {
      throw new IdentityAccessError('RATE_LIMITED', 'Too many requests');
    }
  }

}

function createOutboxMessage(
  kind: AccountLifecycleTokenKind,
  recipient: string,
  rawToken: string,
  createdAt: Date,
  expiresAt: Date,
  tokenHash: string,
  cipher: EmailOutboxCipher,
) {
  const id = randomUUID();
  const message: LifecycleEmailMessage = {
    kind,
    recipient,
    token: rawToken,
    expiresAt,
    idempotencyKey: id,
  };
  return {
    id,
    kind,
    tokenHash,
    createdAt,
    expiresAt,
    payload: cipher.seal(message),
  } as const;
}

function createLifecycleToken(
  kind: AccountLifecycleTokenKind,
  now: Date,
  lifetimeMilliseconds: number,
): { raw: string; material: AccountLifecycleTokenMaterial } {
  const purpose = kind === 'EMAIL_VERIFICATION' ? 'verify' : 'reset';
  const raw = `solvia.${purpose}.v1.${randomBytes(32).toString('base64url')}`;
  return {
    raw,
    material: {
      id: randomUUID(),
      kind,
      tokenHash: hashLifecycleToken(kind, raw),
      expiresAt: new Date(now.getTime() + lifetimeMilliseconds),
      createdAt: new Date(now.getTime()),
    },
  };
}

export function hashLifecycleToken(
  kind: AccountLifecycleTokenKind,
  token: string,
): string {
  return createHash('sha256').update(`${kind}\0${token}`, 'utf8').digest('hex');
}

function isLifecycleToken(
  token: string,
  kind: AccountLifecycleTokenKind,
): boolean {
  const purpose = kind === 'EMAIL_VERIFICATION' ? 'verify' : 'reset';
  return new RegExp(`^solvia\\.${purpose}\\.v1\\.[A-Za-z0-9_-]{43}$`).test(
    token,
  );
}

function invalidLifecycleProof(): IdentityAccessError {
  return new IdentityAccessError(
    'UNAUTHENTICATED',
    'The account lifecycle token is invalid or expired',
  );
}
