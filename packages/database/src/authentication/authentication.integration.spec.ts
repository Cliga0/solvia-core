import 'reflect-metadata';

import { createHash, createHmac, randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';

import {
  AccountLifecycleService,
  AesGcmEmailOutboxCipher,
  AuthenticationService,
  EmailOutboxDispatcher,
  LifecycleEmailMessage,
  PasswordHasher,
  hashLifecycleToken,
} from '@solvia/identity-access';

import {
  AccountLifecycleTokenEntity,
  AuthenticationEmailOutboxEntity,
  AuthSessionEntity,
  AuthenticationRateLimitEntity,
  PasswordCredentialEntity,
  RefreshTokenEntity,
} from '../identity-access/authentication.entities';
import {
  AccountEmailEntity,
  AccountEntity,
  OrganizationEntity,
  OrganizationMembershipEntity,
  WorkspaceEntity,
  WorkspaceMembershipEntity,
} from '../identity-access/identity-access.entities';
import {
  assertSafeAuthenticationTestDatabaseUrl,
  assertVerifiedAuthenticationTestConnection,
} from './authentication-test-database';
import { PostgresAuthenticationRepository } from './postgres-authentication.repository';
import { PostgresAuthenticationTransactionManager } from './postgres-authentication.transaction';
import { CreateMetadataEngine1710000000000 } from '../migrations/1710000000000-CreateMetadataEngine';
import { RemoveRedundantMetadataFieldIndex1710000001000 } from '../migrations/1710000001000-RemoveRedundantMetadataFieldIndex';
import { CreateRecordEngineInfrastructure1710000002000 } from '../migrations/1710000002000-CreateRecordEngineInfrastructure';
import { ProtectRecordMetadataReferences1710000003000 } from '../migrations/1710000003000-ProtectRecordMetadataReferences';
import { CreateIdentityAccessCore1710000004000 } from '../migrations/1710000004000-CreateIdentityAccessCore';
import { CreateAuthenticationSessions1710000005000 } from '../migrations/1710000005000-CreateAuthenticationSessions';
import { BoundAuthenticationRateLimitStorage1710000008000 } from '../migrations/1710000008000-BoundAuthenticationRateLimitStorage';
import { CreateAccountLifecycleTokens1710000009000 } from '../migrations/1710000009000-CreateAccountLifecycleTokens';
import { CreateAuthenticationEmailOutbox1710000010000 } from '../migrations/1710000010000-CreateAuthenticationEmailOutbox';

const testUrl = process.env.AUTHENTICATION_TEST_DATABASE_URL;
const integrationDescribe = testUrl ? describe : describe.skip;
const integrationRateLimitHmacKey = `integration-only-key-${randomUUID()}-at-least-32-bytes-long`;

class IntegrationPasswordHasher implements PasswordHasher {
  async hash(password: string): Promise<string> {
    const digest = createHash('sha256').update(password).digest('base64url');
    return `$argon2id$v=19$m=65536,t=3,p=4$integration-test$${digest}`;
  }

  async verify(password: string, passwordHash: string): Promise<boolean> {
    return (await this.hash(password)) === passwordHash;
  }

  needsRehash(): boolean {
    return false;
  }

  async verifyDummy(): Promise<void> {}
}

integrationDescribe('authentication PostgreSQL integration', () => {
  let dataSource: DataSource;
  let repository: PostgresAuthenticationRepository;
  let authentication: AuthenticationService;
  let lifecycle: AccountLifecycleService;
  let outboxDispatcher: EmailOutboxDispatcher;
  let outboxCipher: AesGcmEmailOutboxCipher;
  const deliveredMessages: LifecycleEmailMessage[] = [];

  async function createActiveAccount(email: string): Promise<{
    accountId: string;
    organizationId: string;
    workspaceId: string;
  }> {
    const accountId = randomUUID();
    const emailId = randomUUID();
    const organizationId = randomUUID();
    const workspaceId = randomUUID();
    const now = new Date();
    const runner = dataSource.createQueryRunner();
    await runner.connect();
    await runner.startTransaction('READ COMMITTED');
    try {
      await runner.query(
        `INSERT INTO "solvia_identity"."account" ("id", "primary_email_id") VALUES ($1, $2)`,
        [accountId, emailId],
      );
      await runner.query(
        `INSERT INTO "solvia_identity"."account_email"
          ("id", "account_id", "normalized_email", "verified_at") VALUES ($1, $2, $3, $4)`,
        [emailId, accountId, email, now],
      );
      await runner.query(
        `UPDATE "solvia_identity"."account" SET "status" = 'ACTIVE', "version" = 2 WHERE "id" = $1`,
        [accountId],
      );
      await runner.query(
        `INSERT INTO "solvia_identity"."organization" ("id", "name", "type") VALUES ($1, $2, 'STANDARD')`,
        [organizationId, 'Authentication integration organization'],
      );
      await runner.query(
        `INSERT INTO "solvia_identity"."workspace" ("id", "organization_id", "name") VALUES ($1, $2, $3)`,
        [workspaceId, organizationId, 'Authentication integration workspace'],
      );
      await runner.query(
        `INSERT INTO "solvia_identity"."workspace_membership" ("id", "account_id", "workspace_id") VALUES ($1, $2, $3)`,
        [randomUUID(), accountId, workspaceId],
      );
      await runner.commitTransaction();
      return { accountId, organizationId, workspaceId };
    } catch (error) {
      await runner.rollbackTransaction();
      throw error;
    } finally {
      await runner.release();
    }
  }

  beforeAll(async () => {
    const url = assertSafeAuthenticationTestDatabaseUrl(testUrl);
    dataSource = new DataSource({
      type: 'postgres',
      url: url.toString(),
      entities: [
        AccountEntity,
        AccountEmailEntity,
        OrganizationEntity,
        WorkspaceEntity,
        OrganizationMembershipEntity,
        WorkspaceMembershipEntity,
        PasswordCredentialEntity,
        AuthSessionEntity,
        RefreshTokenEntity,
        AuthenticationRateLimitEntity,
        AccountLifecycleTokenEntity,
        AuthenticationEmailOutboxEntity,
      ],
      migrations: [
        CreateMetadataEngine1710000000000,
        RemoveRedundantMetadataFieldIndex1710000001000,
        CreateRecordEngineInfrastructure1710000002000,
        ProtectRecordMetadataReferences1710000003000,
        CreateIdentityAccessCore1710000004000,
        CreateAuthenticationSessions1710000005000,
        BoundAuthenticationRateLimitStorage1710000008000,
        CreateAccountLifecycleTokens1710000009000,
        CreateAuthenticationEmailOutbox1710000010000,
      ],
      migrationsTableName: 'solvia_authentication_test_migrations',
      synchronize: false,
      migrationsRun: false,
    });
    await dataSource.initialize();
    try {
      const rows = (await dataSource.query(
        `SELECT current_database() AS "databaseName",
          inet_server_addr()::text AS "serverAddress",
          inet_client_addr()::text AS "clientAddress"`,
      )) as Array<{
        databaseName: string;
        serverAddress: string | null;
        clientAddress: string | null;
      }>;
      assertVerifiedAuthenticationTestConnection(rows[0]!);
      await dataSource.runMigrations({ transaction: 'all' });
      repository = new PostgresAuthenticationRepository(dataSource);
      const transactions = new PostgresAuthenticationTransactionManager(
        dataSource,
      );
      authentication = new AuthenticationService(
        transactions,
        repository,
        new IntegrationPasswordHasher(),
        repository,
        { rateLimitHmacKey: integrationRateLimitHmacKey },
      );
      outboxCipher = new AesGcmEmailOutboxCipher(
        'integration-v1',
        new Map([['integration-v1', Buffer.alloc(32, 41)]]),
      );
      outboxDispatcher = new EmailOutboxDispatcher(
        repository,
        outboxCipher,
        {
          isAvailable: () => true,
          async send(message) {
            deliveredMessages.push(message);
            return { status: 'ACCEPTED' };
          },
        },
      );
      lifecycle = new AccountLifecycleService(
        repository,
        new IntegrationPasswordHasher(),
        repository,
        outboxCipher,
        { rateLimitHmacKey: integrationRateLimitHmacKey },
      );
    } catch (error) {
      await dataSource.destroy();
      throw error;
    }
  }, 30_000);

  afterAll(async () => {
    if (dataSource?.isInitialized) {
      await dataSource.destroy();
    }
  });

  it('runs the complete ordered migration chain and creates authentication constraints', async () => {
    const migrations = (await dataSource.query(
      `SELECT "name" FROM "solvia_authentication_test_migrations" ORDER BY "timestamp"`,
    )) as Array<{ name: string }>;
    expect(migrations.map(({ name }) => name)).toEqual([
      'CreateMetadataEngine1710000000000',
      'RemoveRedundantMetadataFieldIndex1710000001000',
      'CreateRecordEngineInfrastructure1710000002000',
      'ProtectRecordMetadataReferences1710000003000',
      'CreateIdentityAccessCore1710000004000',
      'CreateAuthenticationSessions1710000005000',
      'BoundAuthenticationRateLimitStorage1710000008000',
      'CreateAccountLifecycleTokens1710000009000',
        'CreateAuthenticationEmailOutbox1710000010000',
    ]);
    const constraints = (await dataSource.query(
      `SELECT constraint_name FROM information_schema.table_constraints
       WHERE table_schema = 'solvia_auth' AND constraint_type IN ('FOREIGN KEY', 'UNIQUE', 'CHECK')`,
    )) as Array<{ constraint_name: string }>;
    expect(constraints.map(({ constraint_name }) => constraint_name)).toEqual(
      expect.arrayContaining([
        'fk_solvia_auth_credential_account',
        'uq_solvia_auth_credential_account',
        'uq_solvia_auth_session_access_hash',
        'uq_solvia_auth_refresh_token_hash',
        'fk_solvia_auth_lifecycle_token_email',
        'ck_solvia_auth_lifecycle_token_hash',
        'uq_solvia_auth_lifecycle_account_kind',
        'uq_solvia_auth_lifecycle_token_hash',
        'ck_solvia_auth_email_outbox_attempts',
        'ck_solvia_auth_email_outbox_payload',
      ]),
    );
    const capacity = (await dataSource.query(
      `SELECT "bucket_kind", "bucket_count", "maximum_buckets"
       FROM "solvia_auth"."authentication_rate_limit_capacity"
       ORDER BY "bucket_kind"`,
    )) as Array<{
      bucket_kind: string;
      bucket_count: number;
      maximum_buckets: number;
    }>;
    expect(capacity.map(({ bucket_kind }) => bucket_kind)).toEqual([
      'IDENTIFIER',
      'LEGACY',
      'SOURCE',
    ]);
  });

  it('registers, verifies, resets a password, and revokes persisted sessions atomically', async () => {
    const email = `lifecycle-${randomUUID()}@example.test`;
    const password = 'correct horse battery staple';
    const registered = await lifecycle.registerAccount({
      email: email.toUpperCase(),
      password,
      remoteAddress: '127.0.0.1',
    });
    expect(registered.deliveryStatus).toBe('QUEUED');
    await outboxDispatcher.dispatchBatch();
    const verification = deliveredMessages.find(
      (message) =>
        message.kind === 'EMAIL_VERIFICATION' && message.recipient === email,
    );
    expect(verification).toBeDefined();

    const accountRows = (await dataSource.query(
      `SELECT account."id", account."status", email."verified_at",
         account."primary_email_id" = email."id" AS "isPrimary",
         (SELECT count(*)::integer FROM "solvia_identity"."workspace_membership" membership
           WHERE membership."account_id" = account."id") AS "workspaceMembershipCount"
       FROM "solvia_identity"."account" account
       JOIN "solvia_identity"."account_email" email ON email."account_id" = account."id"
       WHERE email."normalized_email" = $1`,
      [email],
    )) as Array<{
      id: string;
      status: string;
      verified_at: Date | null;
      isPrimary: boolean;
      workspaceMembershipCount: number;
    }>;
    expect(accountRows).toEqual([
      expect.objectContaining({
        status: 'PENDING_VERIFICATION',
        verified_at: null,
        isPrimary: true,
        workspaceMembershipCount: 0,
      }),
    ]);
    const tokenRows = (await dataSource.query(
      `SELECT "token_hash", "kind" FROM "solvia_auth"."account_lifecycle_token"
       WHERE "account_id" = $1`,
      [accountRows[0]!.id],
    )) as Array<{ token_hash: string; kind: string }>;
    expect(tokenRows).toHaveLength(1);
    expect(tokenRows[0]?.token_hash).toHaveLength(64);
    expect(tokenRows[0]?.token_hash).not.toBe(verification!.token);
    expect(tokenRows[0]?.kind).toBe('EMAIL_VERIFICATION');

    await lifecycle.verifyEmail({
      token: verification!.token,
      remoteAddress: '127.0.0.1',
    });
    const activated = (await dataSource.query(
      `SELECT account."status", email."verified_at"
       FROM "solvia_identity"."account" account
       JOIN "solvia_identity"."account_email" email
         ON email."account_id" = account."id" AND email."id" = account."primary_email_id"
       WHERE account."id" = $1`,
      [accountRows[0]!.id],
    )) as Array<{ status: string; verified_at: Date | null }>;
    expect(activated[0]?.status).toBe('ACTIVE');
    expect(activated[0]?.verified_at).toBeInstanceOf(Date);

    const session = await authentication.authenticateWithPassword({
      email,
      password,
    });
    await lifecycle.requestPasswordReset({ email, remoteAddress: '127.0.0.1' });
    await outboxDispatcher.dispatchBatch();
    const reset = deliveredMessages.find(
      (message) =>
        message.kind === 'PASSWORD_RESET' && message.recipient === email,
    );
    expect(reset).toBeDefined();
    await lifecycle.completePasswordReset({
      token: reset!.token,
      newPassword: 'a newer correct horse battery staple',
      remoteAddress: '127.0.0.1',
    });

    await expect(
      authentication.authenticateAccessToken(session.accessToken),
    ).resolves.toBeNull();
    await expect(
      authentication.authenticateWithPassword({ email, password }),
    ).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
    });
    await expect(
      authentication.authenticateWithPassword({
        email,
        password: 'a newer correct horse battery staple',
      }),
    ).resolves.toMatchObject({ accountId: accountRows[0]!.id });
    const resetState = (await dataSource.query(
      `SELECT token."consumed_at", token."credential_version", credential."version" AS "current_version",
         session."revoked_reason"
       FROM "solvia_auth"."account_lifecycle_token" token
       JOIN "solvia_auth"."password_credential" credential ON credential."account_id" = token."account_id"
       LEFT JOIN "solvia_auth"."auth_session" session ON session."account_id" = token."account_id"
       WHERE token."token_hash" = $1`,
      [hashLifecycleToken('PASSWORD_RESET', reset!.token)],
    )) as Array<{
      consumed_at: Date | null;
      credential_version: number;
      current_version: number;
      revoked_reason: string | null;
    }>;
    expect(resetState[0]?.consumed_at).toBeInstanceOf(Date);
    expect(Number(resetState[0]?.current_version)).toBe(
      Number(resetState[0]?.credential_version) + 1,
    );
    expect(
      resetState.some((row) => row.revoked_reason === 'PASSWORD_CHANGED'),
    ).toBe(true);
  });

  it('allows exactly one concurrent PostgreSQL consumption of an email verification token', async () => {
    const email = `verify-race-${randomUUID()}@example.test`;
    await lifecycle.registerAccount({
      email,
      password: 'correct horse battery staple',
      remoteAddress: '127.0.0.1',
    });
    await outboxDispatcher.dispatchBatch();
    const verification = deliveredMessages.find(
      (message) =>
        message.kind === 'EMAIL_VERIFICATION' && message.recipient === email,
    )!;
    const results = await Promise.allSettled([
      lifecycle.verifyEmail({
        token: verification.token,
        remoteAddress: '127.0.0.1',
      }),
      lifecycle.verifyEmail({
        token: verification.token,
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

  it('serializes concurrent registration for one normalized email without orphaned credentials', async () => {
    const email = `registration-race-${randomUUID()}@example.test`;
    const results = await Promise.all([
      lifecycle.registerAccount({
        email: email.toUpperCase(),
        password: 'correct horse battery staple',
        remoteAddress: '127.0.0.1',
      }),
      lifecycle.registerAccount({
        email,
        password: 'another valid horse battery staple',
        remoteAddress: '127.0.0.1',
      }),
    ]);
    expect(
      results.filter((result) => result.deliveryStatus === 'QUEUED'),
    ).toHaveLength(1);
    const counts = (await dataSource.query(
      `SELECT (SELECT count(*)::integer FROM "solvia_identity"."account_email"
                 WHERE "normalized_email" = $1) AS "emails",
              (SELECT count(*)::integer FROM "solvia_identity"."account" account
                 JOIN "solvia_identity"."account_email" email
                   ON email."account_id" = account."id" AND email."id" = account."primary_email_id"
                WHERE email."normalized_email" = $1) AS "accounts",
              (SELECT count(*)::integer FROM "solvia_auth"."password_credential" credential
                 JOIN "solvia_identity"."account_email" email ON email."account_id" = credential."account_id"
                WHERE email."normalized_email" = $1) AS "credentials",
              (SELECT count(*)::integer FROM "solvia_auth"."account_lifecycle_token" token
                 JOIN "solvia_identity"."account_email" email ON email."account_id" = token."account_id"
                WHERE email."normalized_email" = $1) AS "tokens"`,
      [email],
    )) as Array<{
      emails: number;
      accounts: number;
      credentials: number;
      tokens: number;
    }>;
    expect(counts[0]).toMatchObject({
      emails: 1,
      accounts: 1,
      credentials: 1,
      tokens: 1,
    });
  });

  it('allows one concurrent password reset and prevents the losing attempt from overwriting it', async () => {
    const email = `reset-race-${randomUUID()}@example.test`;
    await lifecycle.registerAccount({
      email,
      password: 'correct horse battery staple',
      remoteAddress: '127.0.0.1',
    });
    await outboxDispatcher.dispatchBatch();
    const verification = deliveredMessages.find(
      (message) =>
        message.kind === 'EMAIL_VERIFICATION' && message.recipient === email,
    )!;
    await lifecycle.verifyEmail({
      token: verification.token,
      remoteAddress: '127.0.0.1',
    });
    await lifecycle.requestPasswordReset({ email, remoteAddress: '127.0.0.1' });
    await outboxDispatcher.dispatchBatch();
    const reset = deliveredMessages.find(
      (message) =>
        message.kind === 'PASSWORD_RESET' && message.recipient === email,
    )!;
    const results = await Promise.allSettled([
      lifecycle.completePasswordReset({
        token: reset.token,
        newPassword: 'a newer correct horse battery staple',
        remoteAddress: '127.0.0.1',
      }),
      lifecycle.completePasswordReset({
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
    const identity = await repository.findLoginIdentityByPrimaryEmail(email);
    expect(identity?.credential?.version).toBe(2);
    await expect(
      authentication.authenticateWithPassword({
        email,
        password: 'correct horse battery staple',
      }),
    ).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
  });

  it('rejects an expired password reset token without changing the credential or sessions', async () => {
    const email = `expired-reset-${randomUUID()}@example.test`;
    await lifecycle.registerAccount({
      email,
      password: 'correct horse battery staple',
      remoteAddress: '127.0.0.1',
    });
    await outboxDispatcher.dispatchBatch();
    const verification = deliveredMessages.find(
      (message) =>
        message.kind === 'EMAIL_VERIFICATION' && message.recipient === email,
    )!;
    await lifecycle.verifyEmail({
      token: verification.token,
      remoteAddress: '127.0.0.1',
    });
    await lifecycle.requestPasswordReset({ email, remoteAddress: '127.0.0.1' });
    await outboxDispatcher.dispatchBatch();
    const reset = deliveredMessages.find(
      (message) =>
        message.kind === 'PASSWORD_RESET' && message.recipient === email,
    )!;
    const tokenHash = hashLifecycleToken('PASSWORD_RESET', reset.token);
    await dataSource.query(
      `UPDATE "solvia_auth"."account_lifecycle_token"
       SET "expires_at" = now() - interval '1 second'
       WHERE "token_hash" = $1`,
      [tokenHash],
    );
    await expect(
      lifecycle.completePasswordReset({
        token: reset.token,
        newPassword: 'a newer correct horse battery staple',
        remoteAddress: '127.0.0.1',
      }),
    ).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    const identity = await repository.findLoginIdentityByPrimaryEmail(email);
    expect(identity?.credential?.version).toBe(1);
    expect(identity?.credential?.passwordHash).toBe(
      await new IntegrationPasswordHasher().hash(
        'correct horse battery staple',
      ),
    );
  });

  it('applies source throttling atomically across concurrent PostgreSQL requests', async () => {
    const keyHash = createHash('sha256')
      .update(`source-${randomUUID()}`)
      .digest('hex');
    const now = new Date();
    const attempts = await Promise.all(
      Array.from({ length: 16 }, () =>
        repository.consume(keyHash, now, 15 * 60 * 1000, 10),
      ),
    );

    expect(attempts.filter(Boolean)).toHaveLength(10);
    const row = (await dataSource.query(
      `SELECT "attempt_count", "bucket_kind"
       FROM "solvia_auth"."authentication_rate_limit" WHERE "key_hash" = $1`,
      [keyHash],
    )) as Array<{ attempt_count: number; bucket_kind: string }>;
    expect(row).toEqual([{ attempt_count: 16, bucket_kind: 'SOURCE' }]);
  });

  it('records concurrent identifier failures once each in PostgreSQL', async () => {
    const keyHash = createHash('sha256')
      .update(`identifier-${randomUUID()}`)
      .digest('hex');
    const now = new Date();
    const attempts = await Promise.all(
      Array.from({ length: 16 }, () =>
        repository.recordFailedIdentifierAttempt(keyHash, now, 15 * 60 * 1000),
      ),
    );

    expect(attempts.sort((left, right) => left - right)).toEqual(
      Array.from({ length: 16 }, (_, index) => index + 1),
    );
    const row = (await dataSource.query(
      `SELECT "attempt_count", "bucket_kind"
       FROM "solvia_auth"."authentication_rate_limit" WHERE "key_hash" = $1`,
      [keyHash],
    )) as Array<{ attempt_count: number; bucket_kind: string }>;
    expect(row).toEqual([{ attempt_count: 16, bucket_kind: 'IDENTIFIER' }]);
  });

  it('keeps the persisted rate-limit bucket count within its configured capacity', async () => {
    const seedKey = createHash('sha256')
      .update(`capacity-seed-${randomUUID()}`)
      .digest('hex');
    await repository.consume(seedKey, new Date(), 15 * 60 * 1000, 100);
    await dataSource.query(
      `UPDATE "solvia_auth"."authentication_rate_limit" SET "updated_at" = now()`,
    );

    const capacityRows = (await dataSource.query(
      `SELECT "bucket_count", "maximum_buckets" FROM "solvia_auth"."authentication_rate_limit_capacity"
       WHERE "bucket_kind" = 'SOURCE'`,
    )) as Array<{ bucket_count: number; maximum_buckets: number }>;
    expect(capacityRows).toHaveLength(1);
    const capacityRow = capacityRows[0];
    if (!capacityRow) {
      throw new Error('Expected the source rate-limit capacity row');
    }
    const previousMaximum = Number(capacityRow.maximum_buckets);
    const currentCount = Number(capacityRow.bucket_count);
    await dataSource.query(
      `UPDATE "solvia_auth"."authentication_rate_limit_capacity"
       SET "maximum_buckets" = "bucket_count" WHERE "bucket_kind" = 'SOURCE'`,
    );

    try {
      const newKey = createHash('sha256')
        .update(`capacity-rejected-${randomUUID()}`)
        .digest('hex');
      await expect(
        repository.consume(newKey, new Date(), 15 * 60 * 1000, 100),
      ).resolves.toBe(false);
      const persisted = (await dataSource.query(
        `SELECT capacity."bucket_count", capacity."maximum_buckets",
          (SELECT count(*)::integer FROM "solvia_auth"."authentication_rate_limit"
            WHERE "bucket_kind" = 'SOURCE') AS "actual_count"
         FROM "solvia_auth"."authentication_rate_limit_capacity" AS capacity
         WHERE capacity."bucket_kind" = 'SOURCE'`,
      )) as Array<{
        bucket_count: number;
        maximum_buckets: number;
        actual_count: number;
      }>;
      expect(Number(persisted[0].bucket_count)).toBe(currentCount);
      expect(Number(persisted[0].actual_count)).toBe(currentCount);
      expect(Number(persisted[0].bucket_count)).toBeLessThanOrEqual(
        Number(persisted[0].maximum_buckets),
      );
    } finally {
      await dataSource.query(
        `UPDATE "solvia_auth"."authentication_rate_limit_capacity"
         SET "maximum_buckets" = GREATEST($1, "bucket_count")
         WHERE "bucket_kind" = 'SOURCE'`,
        [previousMaximum],
      );
    }
  });

  it('reclaims expired source buckets before rejecting a new address', async () => {
    const expiredKey = createHash('sha256')
      .update(`expired-capacity-${randomUUID()}`)
      .digest('hex');
    const newKey = createHash('sha256')
      .update(`reclaimed-capacity-${randomUUID()}`)
      .digest('hex');
    await repository.consume(expiredKey, new Date(), 15 * 60 * 1000, 100);
    await dataSource.query(
      `UPDATE "solvia_auth"."authentication_rate_limit"
       SET "updated_at" = now() - interval '16 minutes'
       WHERE "key_hash" = $1 AND "bucket_kind" = 'SOURCE'`,
      [expiredKey],
    );
    const capacities = (await dataSource.query(
      `SELECT "maximum_buckets" FROM "solvia_auth"."authentication_rate_limit_capacity"
       WHERE "bucket_kind" = 'SOURCE'`,
    )) as Array<{ maximum_buckets: number }>;
    const capacity = capacities[0];
    if (!capacity) {
      throw new Error('Expected the source rate-limit capacity row');
    }
    const previousMaximum = Number(capacity.maximum_buckets);
    try {
      await dataSource.query(
        `UPDATE "solvia_auth"."authentication_rate_limit_capacity"
         SET "maximum_buckets" = "bucket_count" WHERE "bucket_kind" = 'SOURCE'`,
      );
      await expect(
        repository.consume(newKey, new Date(), 15 * 60 * 1000, 100),
      ).resolves.toBe(true);
      const persisted = (await dataSource.query(
        `SELECT capacity."bucket_count", capacity."maximum_buckets",
          (SELECT count(*)::integer FROM "solvia_auth"."authentication_rate_limit"
           WHERE "bucket_kind" = 'SOURCE') AS "actual_count",
          EXISTS (SELECT 1 FROM "solvia_auth"."authentication_rate_limit"
           WHERE "key_hash" = $1 AND "bucket_kind" = 'SOURCE') AS "new_bucket_exists"
         FROM "solvia_auth"."authentication_rate_limit_capacity" AS capacity
         WHERE capacity."bucket_kind" = 'SOURCE'`,
        [newKey],
      )) as Array<{
        bucket_count: number;
        maximum_buckets: number;
        actual_count: number;
        new_bucket_exists: boolean;
      }>;
      expect(persisted).toHaveLength(1);
      expect(persisted[0]?.new_bucket_exists).toBe(true);
      expect(Number(persisted[0]?.bucket_count)).toBe(
        Number(persisted[0]?.actual_count),
      );
      expect(Number(persisted[0]?.bucket_count)).toBeLessThanOrEqual(
        Number(persisted[0]?.maximum_buckets),
      );
    } finally {
      await dataSource.query(
        `UPDATE "solvia_auth"."authentication_rate_limit_capacity"
         SET "maximum_buckets" = GREATEST($1, "bucket_count")
         WHERE "bucket_kind" = 'SOURCE'`,
        [previousMaximum],
      );
    }
  });

  it('persists credentials, rotates refresh tokens atomically, and revokes on replay', async () => {
    const email = `auth-rotation-${randomUUID()}@example.test`;
    const fixture = await createActiveAccount(email);
    await authentication.registerPasswordCredential(
      fixture.accountId,
      'correct horse battery staple',
    );
    const session = await authentication.authenticateWithPassword({
      email,
      password: 'correct horse battery staple',
    });
    const principal = await authentication.authenticateAccessToken(
      session.accessToken,
    );
    expect(principal).not.toBeNull();
    expect(principal?.accountId).toBe(fixture.accountId);
    expect(
      await repository.canAccessWorkspace(
        fixture.accountId,
        fixture.workspaceId,
      ),
    ).toBe(true);
    await expect(
      authentication.authenticateWorkspaceAccess(
        principal!,
        fixture.workspaceId,
      ),
    ).resolves.toMatchObject({ workspaceId: fixture.workspaceId });

    const rotated = await authentication.refreshSession(session.refreshToken);
    expect(rotated.refreshToken).not.toBe(session.refreshToken);
    await expect(
      authentication.authenticateAccessToken(session.accessToken),
    ).resolves.toBeNull();
    await expect(
      authentication.authenticateAccessToken(rotated.accessToken),
    ).resolves.not.toBeNull();

    await expect(
      authentication.refreshSession(session.refreshToken),
    ).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
    });
    await expect(
      authentication.authenticateAccessToken(rotated.accessToken),
    ).resolves.toBeNull();
  });

  it('records normalized identifier failures and clears the signal atomically on valid login', async () => {
    const email = `auth-backoff-${randomUUID()}@example.test`;
    const fixture = await createActiveAccount(email);
    await authentication.registerPasswordCredential(
      fixture.accountId,
      'correct horse battery staple',
    );

    await expect(
      authentication.authenticateWithPassword({
        email: email.toUpperCase(),
        password: 'incorrect password',
      }),
    ).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    const keyHash = createHmac('sha256', integrationRateLimitHmacKey)
      .update(`email:${email}`)
      .digest('hex');
    const recorded = (await dataSource.query(
      `SELECT "attempt_count", "bucket_kind"
       FROM "solvia_auth"."authentication_rate_limit" WHERE "key_hash" = $1`,
      [keyHash],
    )) as Array<{ attempt_count: number; bucket_kind: string }>;
    expect(recorded).toEqual([{ attempt_count: 1, bucket_kind: 'IDENTIFIER' }]);

    const session = await authentication.authenticateWithPassword({
      email,
      password: 'correct horse battery staple',
    });
    expect(session.accountId).toBe(fixture.accountId);
    const cleared = (await dataSource.query(
      `SELECT "key_hash" FROM "solvia_auth"."authentication_rate_limit"
       WHERE "key_hash" = $1`,
      [keyHash],
    )) as Array<{ key_hash: string }>;
    expect(cleared).toHaveLength(0);
    const capacity = (await dataSource.query(
      `SELECT capacity."bucket_count",
        (SELECT count(*)::integer FROM "solvia_auth"."authentication_rate_limit"
         WHERE "bucket_kind" = 'IDENTIFIER') AS "actual_count"
       FROM "solvia_auth"."authentication_rate_limit_capacity" AS capacity
       WHERE capacity."bucket_kind" = 'IDENTIFIER'`,
    )) as Array<{ bucket_count: number; actual_count: number }>;
    expect(Number(capacity[0]?.bucket_count)).toBe(
      Number(capacity[0]?.actual_count),
    );
  });

  it('serializes concurrent refreshes and invalidates the session after token replay', async () => {
    const email = `auth-race-${randomUUID()}@example.test`;
    const fixture = await createActiveAccount(email);
    await authentication.registerPasswordCredential(
      fixture.accountId,
      'correct horse battery staple',
    );
    const session = await authentication.authenticateWithPassword({
      email,
      password: 'correct horse battery staple',
    });

    const results = await Promise.allSettled([
      authentication.refreshSession(session.refreshToken),
      authentication.refreshSession(session.refreshToken),
    ]);
    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    expect(
      results.filter((result) => result.status === 'rejected'),
    ).toHaveLength(1);
    const active = (await dataSource.query(
      `SELECT "revoked_at", "revoked_reason" FROM "solvia_auth"."auth_session" WHERE "id" = $1`,
      [session.sessionId],
    )) as Array<{ revoked_at: Date | null; revoked_reason: string | null }>;
    expect(active[0]?.revoked_at).not.toBeNull();
    expect(active[0]?.revoked_reason).toBe('REFRESH_TOKEN_REUSE');

    const refreshStates = (await dataSource.query(
      `SELECT "generation", "consumed_at" IS NOT NULL AS "consumed",
          "revoked_at" IS NOT NULL AS "revoked"
       FROM "solvia_auth"."refresh_token"
       WHERE "session_id" = $1 ORDER BY "generation"`,
      [session.sessionId],
    )) as Array<{ generation: number; consumed: boolean; revoked: boolean }>;
    expect(refreshStates).toEqual([
      { generation: 1, consumed: true, revoked: false },
      { generation: 2, consumed: false, revoked: true },
    ]);

    const successfulRefresh = results.find(
      (result) => result.status === 'fulfilled',
    );
    if (successfulRefresh?.status !== 'fulfilled') {
      throw new Error('Expected exactly one concurrent refresh to succeed');
    }
    await expect(
      authentication.authenticateAccessToken(
        successfulRefresh.value.accessToken,
      ),
    ).resolves.toBeNull();
  });
});
