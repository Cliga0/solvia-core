import { IdentityAccessError } from '../domain/identity-access.error';
import { Account, AccountEmail } from '../domain/identity-access.types';
import {
  AuthenticationRateLimiter,
  PasswordHasher,
} from './authentication.ports';
import {
  AccountLifecycleStore,
  EmailOutboxCipher,
} from './account-lifecycle.ports';
import {
  AccountLifecycleOutboxMessage,
  AccountLifecycleTokenMaterial,
  PendingAccountRegistration,
  PersistedAccountLifecycleToken,
} from './account-lifecycle.types';
import { AccountLifecycleService } from './account-lifecycle.service';
import { AesGcmEmailOutboxCipher } from './aes-gcm-email-outbox.cipher';

type FakeIdentity = {
  account: Account;
  email: AccountEmail;
  passwordHash: string;
  credentialVersion: number;
  verifiedAt: Date | null;
};

class FakeLifecycleStore implements AccountLifecycleStore {
  readonly identities = new Map<string, FakeIdentity>();
  readonly tokens = new Map<string, PersistedAccountLifecycleToken>();
  readonly sessionsRevokedFor = new Set<string>();
  readonly outboxMessages: AccountLifecycleOutboxMessage[] = [];

  async registerPendingAccount(
    registration: PendingAccountRegistration,
  ): Promise<boolean> {
    if (this.identities.has(registration.email.normalizedEmail)) {
      return false;
    }
    this.identities.set(registration.email.normalizedEmail, {
      account: registration.account,
      email: registration.email,
      passwordHash: registration.passwordHash,
      credentialVersion: 1,
      verifiedAt: null,
    });
    this.tokens.set(registration.verificationToken.tokenHash, {
      ...registration.verificationToken,
    });
    this.outboxMessages.push(registration.outboxMessage);
    return true;
  }

  async issueEmailVerificationToken(
    normalizedEmail: string,
    material: AccountLifecycleTokenMaterial,
    outboxMessage: AccountLifecycleOutboxMessage,
  ): Promise<boolean> {
    const identity = this.identities.get(normalizedEmail);
    if (
      !identity ||
      identity.account.status !== 'PENDING_VERIFICATION' ||
      identity.verifiedAt
    ) {
      return false;
    }
    if (
      this.wasRecentlyIssued(
        identity.account.id,
        material.kind,
        material.createdAt,
      )
    ) {
      return false;
    }
    this.revokeActive(identity.account.id, material.kind, material.createdAt);
    this.tokens.set(material.tokenHash, {
      ...material,
      accountId: identity.account.id,
      emailId: identity.email.id,
      credentialVersion: null,
    });
    this.outboxMessages.push(outboxMessage);
    return true;
  }

  async issuePasswordResetToken(
    normalizedEmail: string,
    material: AccountLifecycleTokenMaterial,
    outboxMessage: AccountLifecycleOutboxMessage,
  ): Promise<boolean> {
    const identity = this.identities.get(normalizedEmail);
    if (
      !identity ||
      identity.account.status !== 'ACTIVE' ||
      !identity.verifiedAt
    ) {
      return false;
    }
    if (
      this.wasRecentlyIssued(
        identity.account.id,
        material.kind,
        material.createdAt,
      )
    ) {
      return false;
    }
    this.revokeActive(identity.account.id, material.kind, material.createdAt);
    this.tokens.set(material.tokenHash, {
      ...material,
      accountId: identity.account.id,
      emailId: identity.email.id,
      credentialVersion: identity.credentialVersion,
    });
    this.outboxMessages.push(outboxMessage);
    return true;
  }

  async consumeEmailVerificationToken(
    tokenHash: string,
    now: Date,
  ): Promise<boolean> {
    const token = this.tokens.get(tokenHash);
    const identity = token
      ? [...this.identities.values()].find(
          (candidate) => candidate.account.id === token.accountId,
        )
      : undefined;
    if (
      !token ||
      token.kind !== 'EMAIL_VERIFICATION' ||
      token.consumedAt ||
      token.revokedAt ||
      token.expiresAt <= now ||
      !identity ||
      identity.account.status !== 'PENDING_VERIFICATION' ||
      identity.email.id !== identity.account.primaryEmailId
    ) {
      return false;
    }
    identity.email = identity.email.verify(now);
    identity.verifiedAt = now;
    identity.account = identity.account.verifyEmail(identity.email.id, now);
    token.consumedAt = now;
    return true;
  }

  async completePasswordReset(
    tokenHash: string,
    passwordHash: string,
    now: Date,
  ): Promise<boolean> {
    const token = this.tokens.get(tokenHash);
    const identity = token
      ? [...this.identities.values()].find(
          (candidate) => candidate.account.id === token.accountId,
        )
      : undefined;
    if (
      !token ||
      token.kind !== 'PASSWORD_RESET' ||
      token.consumedAt ||
      token.revokedAt ||
      token.expiresAt <= now ||
      !identity ||
      identity.account.status !== 'ACTIVE' ||
      !identity.verifiedAt ||
      token.credentialVersion !== identity.credentialVersion
    ) {
      return false;
    }
    identity.passwordHash = passwordHash;
    identity.credentialVersion += 1;
    token.consumedAt = now;
    this.sessionsRevokedFor.add(identity.account.id);
    this.revokeActive(identity.account.id, 'PASSWORD_RESET', now);
    return true;
  }

  expireToken(tokenHash: string): void {
    const token = this.tokens.get(tokenHash);
    if (token) {
      token.expiresAt = new Date(0);
    }
  }

  private wasRecentlyIssued(
    accountId: string,
    kind: PersistedAccountLifecycleToken['kind'],
    now: Date,
  ): boolean {
    return [...this.tokens.values()].some(
      (token) =>
        token.accountId === accountId &&
        token.kind === kind &&
        !token.consumedAt &&
        !token.revokedAt &&
        token.createdAt.getTime() > now.getTime() - 60_000,
    );
  }

  private revokeActive(
    accountId: string,
    kind: PersistedAccountLifecycleToken['kind'],
    now: Date,
  ): void {
    for (const token of this.tokens.values()) {
      if (
        token.accountId === accountId &&
        token.kind === kind &&
        !token.consumedAt &&
        !token.revokedAt
      ) {
        token.revokedAt = now;
      }
    }
  }
}

class FakePasswordHasher implements PasswordHasher {
  async hash(password: string): Promise<string> {
    return `$argon2id$fake$${password}`;
  }
  async verify(password: string, hash: string): Promise<boolean> {
    return hash === `$argon2id$fake$${password}`;
  }
  needsRehash(): boolean {
    return false;
  }
  async verifyDummy(): Promise<void> {}
}

class FakeRateLimiter implements AuthenticationRateLimiter {
  readonly counts = new Map<string, number>();
  fail = false;

  async consume(
    keyHash: string,
    _now: Date,
    _window: number,
    maximum: number,
  ): Promise<boolean> {
    if (this.fail) {
      throw new Error('rate storage unavailable');
    }
    const count = (this.counts.get(keyHash) ?? 0) + 1;
    this.counts.set(keyHash, count);
    return count <= maximum;
  }
  async recordFailedIdentifierAttempt(): Promise<number> {
    return 1;
  }
  async clearFailedIdentifierAttempts(): Promise<void> {}
}

describe('AccountLifecycleService', () => {
  let store: FakeLifecycleStore;
  let limiter: FakeRateLimiter;
  let cipher: EmailOutboxCipher;
  let service: AccountLifecycleService;

  beforeEach(() => {
    store = new FakeLifecycleStore();
    limiter = new FakeRateLimiter();
    cipher = new AesGcmEmailOutboxCipher(
      'unit-v1',
      new Map([['unit-v1', Buffer.alloc(32, 23)]]),
    );
    service = new AccountLifecycleService(
      store,
      new FakePasswordHasher(),
      limiter,
      cipher,
      { rateLimitHmacKey: 'unit-test-rate-limit-key-with-at-least-32-bytes' },
    );
  });

  it('registers a normalized pending account with a hashed password and one-use verification proof', async () => {
    const result = await service.registerAccount({
      email: '  Person@Example.test ',
      password: 'correct horse battery staple',
      remoteAddress: '127.0.0.1',
    });
    const identity = store.identities.get('person@example.test');

    expect(result).toEqual({ accepted: true, deliveryStatus: 'QUEUED' });
    expect(identity?.account.status).toBe('PENDING_VERIFICATION');
    expect(identity?.verifiedAt).toBeNull();
    expect(identity?.passwordHash).toContain('$argon2id$');
    expect(store.tokens.size).toBe(1);
    expect([...store.tokens.keys()][0]).toHaveLength(64);
    expect(store.outboxMessages).toHaveLength(1);
    const verification = cipher.open(
      store.outboxMessages[0]!.id,
      'EMAIL_VERIFICATION',
      store.outboxMessages[0]!.payload,
    );
    expect(verification.kind).toBe('EMAIL_VERIFICATION');
    expect(verification.token).toMatch(
      /^solvia\.verify\.v1\.[A-Za-z0-9_-]{43}$/,
    );
    expect(store.outboxMessages[0]!.payload.ciphertext).not.toContain(
      verification.token,
    );
  });

  it('returns the same public acknowledgement for duplicate normalized email registration', async () => {
    const first = await service.registerAccount({
      email: 'person@example.test',
      password: 'correct horse battery staple',
      remoteAddress: '127.0.0.1',
    });
    const second = await service.registerAccount({
      email: ' PERSON@example.test ',
      password: 'correct horse battery staple',
      remoteAddress: '127.0.0.1',
    });

    expect(first.accepted).toBe(second.accepted);
    expect(store.identities.size).toBe(1);
    expect(store.outboxMessages).toHaveLength(1);
  });

  it('activates the account through primary email verification and rejects replay', async () => {
    await service.registerAccount({
      email: 'person@example.test',
      password: 'correct horse battery staple',
      remoteAddress: '127.0.0.1',
    });
    const verificationJob = store.outboxMessages[0]!;
    const token = cipher.open(
      verificationJob.id,
      verificationJob.kind,
      verificationJob.payload,
    ).token;

    await expect(
      service.verifyEmail({ token, remoteAddress: '127.0.0.1' }),
    ).resolves.toBeUndefined();
    expect(store.identities.get('person@example.test')?.account.status).toBe(
      'ACTIVE',
    );
    await expect(
      service.verifyEmail({ token, remoteAddress: '127.0.0.1' }),
    ).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
  });

  it('rejects expired verification tokens and does not activate the account', async () => {
    await service.registerAccount({
      email: 'person@example.test',
      password: 'correct horse battery staple',
      remoteAddress: '127.0.0.1',
    });
    const verificationJob = store.outboxMessages[0]!;
    const token = cipher.open(
      verificationJob.id,
      verificationJob.kind,
      verificationJob.payload,
    ).token;
    const hash = verificationJob.tokenHash;
    store.expireToken(hash);

    await expect(
      service.verifyEmail({ token, remoteAddress: '127.0.0.1' }),
    ).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    expect(store.identities.get('person@example.test')?.account.status).toBe(
      'PENDING_VERIFICATION',
    );
  });

  it('resets a password once and invalidates sessions in the lifecycle store contract', async () => {
    await registerAndVerify(service, store, cipher);
    const request = await service.requestPasswordReset({
      email: 'person@example.test',
      remoteAddress: '127.0.0.1',
    });
    const resetJob = store.outboxMessages.find(
      (message) => message.kind === 'PASSWORD_RESET',
    )!;
    const reset = cipher.open(resetJob.id, resetJob.kind, resetJob.payload);

    expect(request.deliveryStatus).toBe('QUEUED');
    await service.completePasswordReset({
      token: reset.token,
      newPassword: 'a newer correct horse battery staple',
      remoteAddress: '127.0.0.1',
    });
    expect(store.identities.get('person@example.test')?.passwordHash).toContain(
      'a newer correct horse battery staple',
    );
    expect(store.sessionsRevokedFor.size).toBe(1);
    await expect(
      service.completePasswordReset({
        token: reset.token,
        newPassword: 'another valid horse battery staple',
        remoteAddress: '127.0.0.1',
      }),
    ).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
  });

  it('allows exactly one concurrent completion of a reset token', async () => {
    await registerAndVerify(service, store, cipher);
    await service.requestPasswordReset({
      email: 'person@example.test',
      remoteAddress: '127.0.0.1',
    });
    const resetJob = store.outboxMessages.find(
      (message) => message.kind === 'PASSWORD_RESET',
    )!;
    const reset = cipher.open(resetJob.id, resetJob.kind, resetJob.payload);
    const results = await Promise.allSettled([
      service.completePasswordReset({
        token: reset.token,
        newPassword: 'a newer correct horse battery staple',
        remoteAddress: '127.0.0.1',
      }),
      service.completePasswordReset({
        token: reset.token,
        newPassword: 'another valid horse battery staple',
        remoteAddress: '127.0.0.1',
      }),
    ]);
    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    expect(
      results.filter((result) => result.status === 'rejected'),
    ).toHaveLength(1);
  });

  it('keeps reset initiation generic for an unknown email', async () => {
    await expect(
      service.requestPasswordReset({
        email: 'unknown@example.test',
        remoteAddress: '127.0.0.1',
      }),
    ).resolves.toEqual({ accepted: true, deliveryStatus: 'NOT_ATTEMPTED' });
    expect(store.outboxMessages).toHaveLength(0);
  });

  it('returns only a queued acknowledgement and never exposes the token', async () => {
    const result = await service.registerAccount({
      email: 'person@example.test',
      password: 'correct horse battery staple',
      remoteAddress: '127.0.0.1',
    });
    expect(result.deliveryStatus).toBe('QUEUED');
    expect(JSON.stringify(result)).not.toContain('solvia.verify');
  });

  it('fails closed when distributed rate-limit persistence is unavailable', async () => {
    limiter.fail = true;
    await expect(
      service.registerAccount({
        email: 'person@example.test',
        password: 'correct horse battery staple',
        remoteAddress: '127.0.0.1',
      }),
    ).rejects.toThrow();
    expect(store.identities.size).toBe(0);
  });

  it('throttles registration by source while allowing another source to register', async () => {
    for (let index = 0; index < 10; index += 1) {
      await service.registerAccount({
        email: `person-${index}@example.test`,
        password: 'correct horse battery staple',
        remoteAddress: 'source-a',
      });
    }
    await expect(
      service.registerAccount({
        email: 'blocked@example.test',
        password: 'correct horse battery staple',
        remoteAddress: 'source-a',
      }),
    ).rejects.toMatchObject({ code: 'RATE_LIMITED' });
    await expect(
      service.registerAccount({
        email: 'other-source@example.test',
        password: 'correct horse battery staple',
        remoteAddress: 'source-b',
      }),
    ).resolves.toMatchObject({ accepted: true });
  });

  it('enforces strict password policy before creating any account state', async () => {
    await expect(
      service.registerAccount({
        email: 'person@example.test',
        password: 'short',
        remoteAddress: '127.0.0.1',
      }),
    ).rejects.toBeInstanceOf(IdentityAccessError);
    expect(store.identities.size).toBe(0);
  });
});

async function registerAndVerify(
  service: AccountLifecycleService,
  store: FakeLifecycleStore,
  cipher: EmailOutboxCipher,
): Promise<void> {
  await service.registerAccount({
    email: 'person@example.test',
    password: 'correct horse battery staple',
    remoteAddress: '127.0.0.1',
  });
  const verificationJob = store.outboxMessages[0]!;
  const verification = cipher.open(
    verificationJob.id,
    verificationJob.kind,
    verificationJob.payload,
  );
  await service.verifyEmail({
    token: verification.token,
    remoteAddress: '127.0.0.1',
  });
}
