import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';

import {
  Account,
  AccountEmail,
  AccountStatus,
  AccountLifecycleStore,
  AccountLifecycleTokenMaterial,
  AccountLifecycleOutboxMessage,
  AuthSessionSnapshot,
  AuthenticationRateLimiter,
  AuthenticationStore,
  AuthenticationTransaction,
  LoginIdentitySnapshot,
  PasswordCredentialStatus,
  RefreshTokenSnapshot,
  SessionRevocationReason,
  PersistedAccountLifecycleToken,
  PendingAccountRegistration,
  ClaimedLifecycleEmail,
  EmailOutboxStore,
  LifecycleOutboxErrorCode,
} from '@solvia/identity-access';

import {
  getPostgresAuthenticationManager,
  mapAuthenticationPersistenceError,
} from './postgres-authentication.transaction';

const RATE_LIMIT_CLEANUP_BATCH_SIZE = 1_000;
const RATE_LIMIT_BUCKET_RETENTION_MS = 15 * 60 * 1000;
type RateLimitBucketKind = 'SOURCE' | 'IDENTIFIER';

type SessionRow = {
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

type RefreshRow = RefreshTokenSnapshot;

@Injectable()
export class PostgresAuthenticationRepository
  implements
    AuthenticationStore,
    AuthenticationRateLimiter,
    AccountLifecycleStore,
    EmailOutboxStore
{
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async registerPendingAccount(
    registration: PendingAccountRegistration,
  ): Promise<boolean> {
    assertLifecycleOutboxMatchesToken(
      registration.verificationToken,
      registration.outboxMessage,
    );
    try {
      await this.dataSource.transaction('READ COMMITTED', async (manager) => {
        const { account, email, passwordHash, verificationToken } =
          registration;
        await manager.query(
          `INSERT INTO "solvia_identity"."account"
            ("id", "primary_email_id", "status", "version")
           VALUES ($1, $2, 'PENDING_VERIFICATION', $3)`,
          [account.id, account.primaryEmailId, account.version],
        );
        await manager.query(
          `INSERT INTO "solvia_identity"."account_email"
            ("id", "account_id", "normalized_email", "verified_at", "version")
           VALUES ($1, $2, $3, NULL, $4)`,
          [email.id, email.accountId, email.normalizedEmail, email.version],
        );
        await manager.query(
          `INSERT INTO "solvia_auth"."password_credential"
            ("id", "account_id", "password_hash", "status", "version", "password_changed_at")
           VALUES ($1, $2, $3, 'ACTIVE', 1, $4)`,
          [randomUUID(), account.id, passwordHash, account.createdAt],
        );
        await insertAccountLifecycleToken(manager, verificationToken);
        await insertLifecycleOutbox(manager, outboxMessage);
      });
      return true;
    } catch (error) {
      if (isPrimaryEmailUniqueConflict(error)) {
        return false;
      }
      throw mapAuthenticationPersistenceError(error);
    }
  }

  async issueEmailVerificationToken(
    normalizedEmail: string,
    token: AccountLifecycleTokenMaterial,
    outboxMessage: AccountLifecycleOutboxMessage,
  ): Promise<boolean> {
    assertLifecycleOutboxMatchesToken(token, outboxMessage);
    try {
      return await this.dataSource.transaction(
        'READ COMMITTED',
        async (manager) => {
          const rows = (await manager.query(
            `SELECT account."id" AS "accountId", email."id" AS "emailId"
           FROM "solvia_identity"."account" AS account
           JOIN "solvia_identity"."account_email" AS email
             ON email."account_id" = account."id"
            AND email."id" = account."primary_email_id"
           WHERE email."normalized_email" = $1
             AND account."status" = 'PENDING_VERIFICATION'
             AND email."verified_at" IS NULL
           FOR UPDATE OF account, email`,
            [normalizedEmail],
          )) as Array<{ accountId: string; emailId: string }>;
          const identity = rows[0];
          if (
            !identity ||
            (await hasRecentLifecycleDelivery(
              manager,
              identity.accountId,
              token.kind,
              token.createdAt,
            ))
          ) {
            return false;
          }
          await revokeOutstandingLifecycleTokens(
            manager,
            identity.accountId,
            token.kind,
            token.createdAt,
          );
          await insertAccountLifecycleToken(manager, {
            ...token,
            accountId: identity.accountId,
            emailId: identity.emailId,
            credentialVersion: null,
          });
          await insertLifecycleOutbox(manager, outboxMessage);
          return true;
        },
      );
    } catch (error) {
      throw mapAuthenticationPersistenceError(error);
    }
  }

  async issuePasswordResetToken(
    normalizedEmail: string,
    token: AccountLifecycleTokenMaterial,
    outboxMessage: AccountLifecycleOutboxMessage,
  ): Promise<boolean> {
    assertLifecycleOutboxMatchesToken(token, outboxMessage);
    try {
      return await this.dataSource.transaction(
        'READ COMMITTED',
        async (manager) => {
          const rows = (await manager.query(
            `SELECT account."id" AS "accountId", email."id" AS "emailId",
             credential."version" AS "credentialVersion"
           FROM "solvia_identity"."account" AS account
           JOIN "solvia_identity"."account_email" AS email
             ON email."account_id" = account."id"
            AND email."id" = account."primary_email_id"
           JOIN "solvia_auth"."password_credential" AS credential
             ON credential."account_id" = account."id"
           WHERE email."normalized_email" = $1
             AND account."status" = 'ACTIVE'
             AND email."verified_at" IS NOT NULL
             AND credential."status" = 'ACTIVE'
           FOR UPDATE OF account, email, credential`,
            [normalizedEmail],
          )) as Array<{
            accountId: string;
            emailId: string;
            credentialVersion: number;
          }>;
          const identity = rows[0];
          if (
            !identity ||
            (await hasRecentLifecycleDelivery(
              manager,
              identity.accountId,
              token.kind,
              token.createdAt,
            ))
          ) {
            return false;
          }
          await revokeOutstandingLifecycleTokens(
            manager,
            identity.accountId,
            token.kind,
            token.createdAt,
          );
          await insertAccountLifecycleToken(manager, {
            ...token,
            accountId: identity.accountId,
            emailId: identity.emailId,
            credentialVersion: Number(identity.credentialVersion),
          });
          await insertLifecycleOutbox(manager, outboxMessage);
          return true;
        },
      );
    } catch (error) {
      throw mapAuthenticationPersistenceError(error);
    }
  }

  async consumeEmailVerificationToken(
    tokenHash: string,
    now: Date,
  ): Promise<boolean> {
    try {
      return await this.dataSource.transaction(
        'READ COMMITTED',
        async (manager) => {
          const rows = (await manager.query(
            `SELECT token."id" AS "tokenId", token."account_id" AS "accountId",
             token."email_id" AS "emailId", token."expires_at" AS "expiresAt",
             token."consumed_at" AS "consumedAt", token."revoked_at" AS "revokedAt",
             account."primary_email_id" AS "primaryEmailId", account."status" AS "accountStatus",
             account."deactivated_at" AS "accountDeactivatedAt",
             account."created_at" AS "accountCreatedAt", account."updated_at" AS "accountUpdatedAt",
             account."version" AS "accountVersion", email."normalized_email" AS "normalizedEmail",
             email."verified_at" AS "verifiedAt", email."created_at" AS "emailCreatedAt",
             email."updated_at" AS "emailUpdatedAt", email."version" AS "emailVersion"
           FROM "solvia_auth"."account_lifecycle_token" AS token
           JOIN "solvia_identity"."account" AS account ON account."id" = token."account_id"
           JOIN "solvia_identity"."account_email" AS email
             ON email."account_id" = token."account_id" AND email."id" = token."email_id"
           WHERE token."token_hash" = $1 AND token."kind" = 'EMAIL_VERIFICATION'
           FOR UPDATE OF token, account, email`,
            [tokenHash],
          )) as Array<{
            tokenId: string;
            accountId: string;
            emailId: string;
            expiresAt: Date;
            consumedAt: Date | null;
            revokedAt: Date | null;
            primaryEmailId: string;
            accountStatus: string;
            accountDeactivatedAt: Date | null;
            accountCreatedAt: Date;
            accountUpdatedAt: Date;
            accountVersion: number;
            normalizedEmail: string;
            verifiedAt: Date | null;
            emailCreatedAt: Date;
            emailUpdatedAt: Date;
            emailVersion: number;
          }>;
          const token = rows[0];
          if (
            !token ||
            token.consumedAt ||
            token.revokedAt ||
            new Date(token.expiresAt).getTime() <= now.getTime() ||
            token.primaryEmailId !== token.emailId ||
            token.accountStatus !== 'PENDING_VERIFICATION' ||
            token.verifiedAt
          ) {
            return false;
          }
          const account = Account.rehydrate({
            id: token.accountId,
            primaryEmailId: token.primaryEmailId,
            status: token.accountStatus as AccountStatus,
            deactivatedAt: token.accountDeactivatedAt,
            createdAt: token.accountCreatedAt,
            updatedAt: token.accountUpdatedAt,
            version: Number(token.accountVersion),
          });
          const email = AccountEmail.rehydrate({
            id: token.emailId,
            accountId: token.accountId,
            normalizedEmail: token.normalizedEmail,
            verifiedAt: token.verifiedAt,
            createdAt: token.emailCreatedAt,
            updatedAt: token.emailUpdatedAt,
            version: Number(token.emailVersion),
          });
          const verifiedEmail = email.verify(now);
          const activatedAccount = account.verifyEmail(
            email.id,
            verifiedEmail.verifiedAt!,
          );
          if (verifiedEmail === email || activatedAccount === account) {
            return false;
          }
          const emailUpdated = mutationRows<{ id: string }>(
            await manager.query(
              `UPDATE "solvia_identity"."account_email"
             SET "verified_at" = $3, "version" = "version" + 1, "updated_at" = $3
             WHERE "account_id" = $1 AND "id" = $2 AND "version" = $4
               AND "verified_at" IS NULL RETURNING "id"`,
              [
                token.accountId,
                token.emailId,
                verifiedEmail.verifiedAt,
                token.emailVersion,
              ],
            ),
          );
          if (emailUpdated.length !== 1) {
            return false;
          }
          const accountUpdated = mutationRows<{ id: string }>(
            await manager.query(
              `UPDATE "solvia_identity"."account"
             SET "status" = $2, "version" = "version" + 1, "updated_at" = $3
             WHERE "id" = $1 AND "version" = $4 AND "status" = 'PENDING_VERIFICATION'
             RETURNING "id"`,
              [
                token.accountId,
                activatedAccount.status,
                activatedAccount.updatedAt,
                token.accountVersion,
              ],
            ),
          );
          if (accountUpdated.length !== 1) {
            throw new Error('Primary email account state changed while locked');
          }
          const consumed = mutationRows<{ id: string }>(
            await manager.query(
              `UPDATE "solvia_auth"."account_lifecycle_token"
             SET "consumed_at" = $2
             WHERE "id" = $1 AND "consumed_at" IS NULL AND "revoked_at" IS NULL
             RETURNING "id"`,
              [token.tokenId, now],
            ),
          );
          if (consumed.length !== 1) {
            throw new Error(
              'Email verification token state changed while locked',
            );
          }
          return true;
        },
      );
    } catch (error) {
      throw mapAuthenticationPersistenceError(error);
    }
  }

  async completePasswordReset(
    tokenHash: string,
    passwordHash: string,
    now: Date,
  ): Promise<boolean> {
    try {
      return await this.dataSource.transaction(
        'READ COMMITTED',
        async (manager) => {
          const rows = (await manager.query(
            `SELECT token."id" AS "tokenId", token."account_id" AS "accountId",
             token."email_id" AS "emailId", token."credential_version" AS "tokenCredentialVersion",
             token."expires_at" AS "expiresAt", token."consumed_at" AS "consumedAt",
             token."revoked_at" AS "revokedAt", account."primary_email_id" AS "primaryEmailId",
             account."status" AS "accountStatus", email."verified_at" AS "verifiedAt",
             credential."version" AS "credentialVersion", credential."status" AS "credentialStatus"
           FROM "solvia_auth"."account_lifecycle_token" AS token
           JOIN "solvia_identity"."account" AS account ON account."id" = token."account_id"
           JOIN "solvia_identity"."account_email" AS email
             ON email."account_id" = token."account_id" AND email."id" = token."email_id"
           JOIN "solvia_auth"."password_credential" AS credential
             ON credential."account_id" = token."account_id"
           WHERE token."token_hash" = $1 AND token."kind" = 'PASSWORD_RESET'
           FOR UPDATE OF token, account, email, credential`,
            [tokenHash],
          )) as Array<{
            tokenId: string;
            accountId: string;
            emailId: string;
            tokenCredentialVersion: number;
            expiresAt: Date;
            consumedAt: Date | null;
            revokedAt: Date | null;
            primaryEmailId: string;
            accountStatus: string;
            verifiedAt: Date | null;
            credentialVersion: number;
            credentialStatus: string;
          }>;
          const token = rows[0];
          if (
            !token ||
            token.consumedAt ||
            token.revokedAt ||
            new Date(token.expiresAt).getTime() <= now.getTime() ||
            token.primaryEmailId !== token.emailId ||
            !token.verifiedAt ||
            token.accountStatus !== 'ACTIVE' ||
            token.credentialStatus !== 'ACTIVE' ||
            Number(token.tokenCredentialVersion) !==
              Number(token.credentialVersion)
          ) {
            return false;
          }
          const credentialUpdated = mutationRows<{ account_id: string }>(
            await manager.query(
              `UPDATE "solvia_auth"."password_credential"
             SET "password_hash" = $2, "version" = "version" + 1,
                 "password_changed_at" = $3, "updated_at" = $3
             WHERE "account_id" = $1 AND "version" = $4 AND "status" = 'ACTIVE'
             RETURNING "account_id"`,
              [token.accountId, passwordHash, now, token.credentialVersion],
            ),
          );
          if (credentialUpdated.length !== 1) {
            return false;
          }
          await manager.query(
            `UPDATE "solvia_auth"."auth_session"
           SET "revoked_at" = $2, "revoked_reason" = 'PASSWORD_CHANGED',
               "version" = "version" + 1, "updated_at" = $2
           WHERE "account_id" = $1 AND "revoked_at" IS NULL`,
            [token.accountId, now],
          );
          await manager.query(
            `UPDATE "solvia_auth"."refresh_token" AS refresh
           SET "revoked_at" = $2
           FROM "solvia_auth"."auth_session" AS session
           WHERE session."account_id" = $1 AND session."id" = refresh."session_id"
             AND refresh."revoked_at" IS NULL AND refresh."consumed_at" IS NULL`,
            [token.accountId, now],
          );
          const consumed = mutationRows<{ id: string }>(
            await manager.query(
              `UPDATE "solvia_auth"."account_lifecycle_token"
             SET "consumed_at" = $2
             WHERE "id" = $1 AND "consumed_at" IS NULL AND "revoked_at" IS NULL
             RETURNING "id"`,
              [token.tokenId, now],
            ),
          );
          if (consumed.length !== 1) {
            throw new Error('Password reset token state changed while locked');
          }
          await revokeOutstandingLifecycleTokens(
            manager,
            token.accountId,
            'PASSWORD_RESET',
            now,
          );
          return true;
        },
      );
    } catch (error) {
      throw mapAuthenticationPersistenceError(error);
    }
  }

  async claimDue(
    now: Date,
    leaseUntil: Date,
    workerId: string,
    batchSize: number,
  ): Promise<ClaimedLifecycleEmail[]> {
    try {
      if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 32) {
        throw new Error('Email outbox batch size is invalid');
      }
      await this.dataSource.transaction('READ COMMITTED', async (manager) => {
        await manager.query(
          `UPDATE "solvia_auth"."authentication_email_outbox"
           SET "status" = 'DEAD_LETTER', "last_error_code" = 'ATTEMPT_LIMIT',
               "payload_ciphertext" = NULL, "payload_nonce" = NULL,
               "payload_tag" = NULL, "key_id" = NULL,
               "lease_owner" = NULL, "lease_until" = NULL, "updated_at" = $1
           WHERE "status" = 'PROCESSING' AND "lease_until" <= $1
             AND "attempt_count" >= 8`,
          [now],
        );
        await manager.query(
          `UPDATE "solvia_auth"."authentication_email_outbox"
           SET "status" = 'CANCELLED', "last_error_code" = 'TOKEN_EXPIRED',
               "payload_ciphertext" = NULL, "payload_nonce" = NULL,
               "payload_tag" = NULL, "key_id" = NULL,
               "lease_owner" = NULL, "lease_until" = NULL, "updated_at" = $1
           WHERE "status" IN ('PENDING', 'RETRY', 'PROCESSING')
             AND "expires_at" <= $1`,
          [now],
        );
        await manager.query(
          `UPDATE "solvia_auth"."authentication_email_outbox" AS outbox
           SET "status" = 'CANCELLED', "last_error_code" = 'TOKEN_INVALIDATED',
               "payload_ciphertext" = NULL, "payload_nonce" = NULL,
               "payload_tag" = NULL, "key_id" = NULL,
               "lease_owner" = NULL, "lease_until" = NULL, "updated_at" = $1
           WHERE outbox."status" IN ('PENDING', 'RETRY', 'PROCESSING')
             AND NOT EXISTS (
               SELECT 1 FROM "solvia_auth"."account_lifecycle_token" AS token
               JOIN "solvia_identity"."account" AS account
                 ON account."id" = token."account_id"
               JOIN "solvia_identity"."account_email" AS email
                 ON email."account_id" = token."account_id"
                AND email."id" = token."email_id"
               WHERE token."token_hash" = outbox."token_hash"
                 AND token."kind" = outbox."kind"
                 AND token."consumed_at" IS NULL
                 AND token."revoked_at" IS NULL
                 AND token."expires_at" > $1
                 AND account."primary_email_id" = email."id"
                 AND ((token."kind" = 'EMAIL_VERIFICATION'
                       AND account."status" = 'PENDING_VERIFICATION'
                       AND email."verified_at" IS NULL)
                   OR (token."kind" = 'PASSWORD_RESET'
                       AND account."status" = 'ACTIVE'
                       AND email."verified_at" IS NOT NULL))
             )`,
          [now],
        );
      });
      const rows = (await this.dataSource.query(
        `WITH candidates AS (
           SELECT outbox."id"
           FROM "solvia_auth"."authentication_email_outbox" AS outbox
           WHERE outbox."expires_at" > $1
             AND outbox."attempt_count" < 8
             AND ((outbox."status" IN ('PENDING', 'RETRY')
                   AND outbox."available_at" <= $1)
               OR (outbox."status" = 'PROCESSING'
                   AND outbox."lease_until" <= $1))
             AND EXISTS (
               SELECT 1 FROM "solvia_auth"."account_lifecycle_token" AS token
               JOIN "solvia_identity"."account" AS account
                 ON account."id" = token."account_id"
               JOIN "solvia_identity"."account_email" AS email
                 ON email."account_id" = token."account_id"
                AND email."id" = token."email_id"
               WHERE token."token_hash" = outbox."token_hash"
                 AND token."kind" = outbox."kind"
                 AND token."consumed_at" IS NULL
                 AND token."revoked_at" IS NULL
                 AND token."expires_at" > $1
                 AND account."primary_email_id" = email."id"
                 AND ((token."kind" = 'EMAIL_VERIFICATION'
                       AND account."status" = 'PENDING_VERIFICATION'
                       AND email."verified_at" IS NULL)
                   OR (token."kind" = 'PASSWORD_RESET'
                       AND account."status" = 'ACTIVE'
                       AND email."verified_at" IS NOT NULL))
             )
           ORDER BY outbox."available_at", outbox."created_at", outbox."id"
           FOR UPDATE OF outbox SKIP LOCKED
           LIMIT $4
         )
         UPDATE "solvia_auth"."authentication_email_outbox" AS outbox
         SET "status" = 'PROCESSING', "lease_owner" = $3,
             "lease_until" = $2, "attempt_count" = outbox."attempt_count" + 1,
             "updated_at" = $1
         FROM candidates
         WHERE outbox."id" = candidates."id"
         RETURNING outbox."id", outbox."kind", outbox."token_hash" AS "tokenHash",
           outbox."expires_at" AS "expiresAt", outbox."attempt_count" AS "attemptCount",
           outbox."key_id" AS "keyId", outbox."payload_nonce" AS "nonce",
           outbox."payload_ciphertext" AS "ciphertext", outbox."payload_tag" AS "authenticationTag"`,
        [now, leaseUntil, workerId, batchSize],
      )) as Array<{
        id: string;
        kind: ClaimedLifecycleEmail['kind'];
        tokenHash: string;
        expiresAt: Date;
        attemptCount: number;
        keyId: string;
        nonce: Buffer;
        ciphertext: Buffer;
        authenticationTag: Buffer;
      }>;
      return rows.map((row) => ({
        id: row.id,
        kind: row.kind,
        tokenHash: row.tokenHash,
        expiresAt: new Date(row.expiresAt),
        attemptCount: Number(row.attemptCount),
        workerId,
        payload: {
          keyId: row.keyId,
          nonce: row.nonce.toString('base64url'),
          ciphertext: row.ciphertext.toString('base64url'),
          authenticationTag: row.authenticationTag.toString('base64url'),
        },
      }));
    } catch (error) {
      throw mapAuthenticationPersistenceError(error);
    }
  }

  async markAccepted(id: string, workerId: string, now: Date): Promise<void> {
    await this.finishOutboxJob(id, workerId, now, 'SENT', null);
  }

  async scheduleRetry(
    id: string,
    workerId: string,
    now: Date,
    availableAt: Date,
    errorCode: LifecycleOutboxErrorCode,
  ): Promise<void> {
    await this.finishOutboxJob(
      id,
      workerId,
      now,
      'RETRY',
      errorCode,
      availableAt,
    );
  }

  async deadLetter(
    id: string,
    workerId: string,
    now: Date,
    errorCode: LifecycleOutboxErrorCode,
  ): Promise<void> {
    await this.finishOutboxJob(id, workerId, now, 'DEAD_LETTER', errorCode);
  }

  private async finishOutboxJob(
    id: string,
    workerId: string,
    now: Date,
    status: 'SENT' | 'RETRY' | 'DEAD_LETTER',
    errorCode: LifecycleOutboxErrorCode | null,
    availableAt = now,
  ): Promise<void> {
    try {
      const terminal = status !== 'RETRY';
      const rows = mutationRows<{ id: string }>(
        await this.dataSource.query(
          `UPDATE "solvia_auth"."authentication_email_outbox"
           SET "status" = $3, "accepted_at" = CASE WHEN $3 = 'SENT' THEN $4 ELSE NULL END,
               "available_at" = $5, "last_error_code" = $6,
               "payload_ciphertext" = CASE WHEN $7 THEN NULL ELSE "payload_ciphertext" END,
               "payload_nonce" = CASE WHEN $7 THEN NULL ELSE "payload_nonce" END,
               "payload_tag" = CASE WHEN $7 THEN NULL ELSE "payload_tag" END,
               "key_id" = CASE WHEN $7 THEN NULL ELSE "key_id" END,
               "lease_owner" = NULL, "lease_until" = NULL, "updated_at" = $4
           WHERE "id" = $1 AND "lease_owner" = $2 AND "status" = 'PROCESSING'
           RETURNING "id"`,
          [id, workerId, status, now, availableAt, errorCode, terminal],
        ),
      );
      if (rows.length !== 1) {
        throw new Error('Email outbox lease was lost before completion');
      }
    } catch (error) {
      throw mapAuthenticationPersistenceError(error);
    }
  }

  async findLoginIdentityByPrimaryEmail(
    normalizedEmail: string,
  ): Promise<LoginIdentitySnapshot | null> {
    try {
      const rows = (await this.dataSource.query(
        `${identitySelect()} WHERE email."normalized_email" = $1 AND email."id" = account."primary_email_id"`,
        [normalizedEmail],
      )) as IdentityRow[];
      return rows[0] ? toIdentity(rows[0]) : null;
    } catch (error) {
      throw mapAuthenticationPersistenceError(error);
    }
  }

  async findLoginIdentityByAccountId(
    accountId: string,
  ): Promise<LoginIdentitySnapshot | null> {
    try {
      const rows = (await this.dataSource.query(
        `${identitySelect()} WHERE account."id" = $1 AND email."id" = account."primary_email_id"`,
        [accountId],
      )) as IdentityRow[];
      return rows[0] ? toIdentity(rows[0]) : null;
    } catch (error) {
      throw mapAuthenticationPersistenceError(error);
    }
  }

  async lockAccountIdentity(
    transaction: AuthenticationTransaction,
    accountId: string,
  ): Promise<LoginIdentitySnapshot | null> {
    try {
      const manager = getPostgresAuthenticationManager(transaction);
      const identityRows = (await manager.query(
        `SELECT account."id" AS "accountId", account."status" AS "accountStatus",
          account."version" AS "accountVersion",
          (email."verified_at" IS NOT NULL) AS "primaryEmailVerified"
         FROM "solvia_identity"."account" AS account
         JOIN "solvia_identity"."account_email" AS email
           ON email."account_id" = account."id"
          AND email."id" = account."primary_email_id"
         WHERE account."id" = $1
         FOR UPDATE OF account`,
        [accountId],
      )) as IdentityRow[];
      const identity = identityRows[0];
      if (!identity) {
        return null;
      }
      const credentialRows = (await manager.query(
        `SELECT "account_id" AS "accountId", "password_hash" AS "passwordHash",
          "status" AS "credentialStatus", "version" AS "credentialVersion"
         FROM "solvia_auth"."password_credential"
         WHERE "account_id" = $1
         FOR UPDATE`,
        [accountId],
      )) as CredentialRow[];
      return toIdentity(identity, credentialRows[0]);
    } catch (error) {
      throw mapAuthenticationPersistenceError(error);
    }
  }

  async createPasswordCredential(
    transaction: AuthenticationTransaction,
    accountId: string,
    passwordHash: string,
    now: Date,
  ): Promise<boolean> {
    try {
      const rows = (await getPostgresAuthenticationManager(transaction).query(
        `INSERT INTO "solvia_auth"."password_credential"
          ("id", "account_id", "password_hash", "status", "version", "password_changed_at")
         SELECT $2, account."id", $3, 'ACTIVE', 1, $4
         FROM "solvia_identity"."account" AS account
         JOIN "solvia_identity"."account_email" AS email
           ON email."account_id" = account."id"
          AND email."id" = account."primary_email_id"
         WHERE account."id" = $1 AND account."status" = 'ACTIVE'
           AND email."verified_at" IS NOT NULL
         ON CONFLICT ("account_id") DO NOTHING
         RETURNING "account_id"`,
        [accountId, randomUUID(), passwordHash, now],
      )) as Array<{ account_id: string }>;
      return rows.length === 1;
    } catch (error) {
      throw mapAuthenticationPersistenceError(error);
    }
  }

  async updatePasswordCredential(
    transaction: AuthenticationTransaction,
    accountId: string,
    expectedVersion: number,
    passwordHash: string,
    now: Date,
  ): Promise<boolean> {
    try {
      const rows = mutationRows<{ account_id: string }>(
        await getPostgresAuthenticationManager(transaction).query(
          `UPDATE "solvia_auth"."password_credential" AS credential
         SET "password_hash" = $3, "version" = credential."version" + 1,
             "password_changed_at" = $4, "updated_at" = $4
         WHERE credential."account_id" = $1 AND credential."version" = $2
           AND credential."status" = 'ACTIVE'
           AND EXISTS (
             SELECT 1 FROM "solvia_identity"."account" AS account
             JOIN "solvia_identity"."account_email" AS email
               ON email."account_id" = account."id"
              AND email."id" = account."primary_email_id"
             WHERE account."id" = credential."account_id"
               AND account."status" = 'ACTIVE' AND email."verified_at" IS NOT NULL
           )
         RETURNING credential."account_id"`,
          [accountId, expectedVersion, passwordHash, now],
        ),
      );
      return rows.length === 1;
    } catch (error) {
      throw mapAuthenticationPersistenceError(error);
    }
  }

  async createSession(
    transaction: AuthenticationTransaction,
    input: AuthSessionSnapshot,
    initialRefreshToken: RefreshTokenSnapshot,
  ): Promise<boolean> {
    try {
      const manager = getPostgresAuthenticationManager(transaction);
      const rows = (await manager.query(
        `INSERT INTO "solvia_auth"."auth_session"
          ("id", "account_id", "account_version", "credential_version",
           "access_token_hash", "access_expires_at", "absolute_expires_at",
           "idle_expires_at", "last_active_at", "version")
         SELECT $1, account."id", account."version", credential."version",
           $4, $5, $6, $7, $8, $9
         FROM "solvia_identity"."account" AS account
         JOIN "solvia_identity"."account_email" AS email
           ON email."account_id" = account."id"
          AND email."id" = account."primary_email_id"
         JOIN "solvia_auth"."password_credential" AS credential
           ON credential."account_id" = account."id"
         WHERE account."id" = $2 AND account."status" = 'ACTIVE'
           AND email."verified_at" IS NOT NULL AND credential."status" = 'ACTIVE'
           AND account."version" = $3 AND credential."version" = $10
         RETURNING "id"`,
        [
          input.id,
          input.accountId,
          input.accountVersion,
          input.accessTokenHash,
          input.accessExpiresAt,
          input.absoluteExpiresAt,
          input.idleExpiresAt,
          input.lastActiveAt,
          input.version,
          input.credentialVersion,
        ],
      )) as Array<{ id: string }>;
      if (rows.length !== 1) {
        return false;
      }
      await insertRefreshToken(manager, initialRefreshToken);
      return true;
    } catch (error) {
      throw mapAuthenticationPersistenceError(error);
    }
  }

  async findRefreshTokenReferenceByHash(
    tokenHash: string,
  ): Promise<{ id: string; sessionId: string; accountId: string } | null> {
    try {
      const rows = (await this.dataSource.query(
        `SELECT token."id", token."session_id" AS "sessionId",
          session."account_id" AS "accountId"
         FROM "solvia_auth"."refresh_token" AS token
         JOIN "solvia_auth"."auth_session" AS session
           ON session."id" = token."session_id"
         WHERE token."token_hash" = $1`,
        [tokenHash],
      )) as Array<{ id: string; sessionId: string; accountId: string }>;
      return rows[0] ?? null;
    } catch (error) {
      throw mapAuthenticationPersistenceError(error);
    }
  }

  async lockSession(
    transaction: AuthenticationTransaction,
    sessionId: string,
  ): Promise<AuthSessionSnapshot | null> {
    try {
      const rows = (await getPostgresAuthenticationManager(transaction).query(
        `${sessionSelect()} WHERE session."id" = $1 FOR UPDATE OF session`,
        [sessionId],
      )) as SessionRow[];
      return rows[0] ? toSession(rows[0]) : null;
    } catch (error) {
      throw mapAuthenticationPersistenceError(error);
    }
  }

  async lockRefreshToken(
    transaction: AuthenticationTransaction,
    tokenId: string,
    sessionId: string,
  ): Promise<RefreshTokenSnapshot | null> {
    try {
      const rows = (await getPostgresAuthenticationManager(transaction).query(
        `SELECT "id", "session_id" AS "sessionId", "token_hash" AS "tokenHash",
          "generation", "expires_at" AS "expiresAt", "consumed_at" AS "consumedAt",
          "revoked_at" AS "revokedAt"
         FROM "solvia_auth"."refresh_token"
         WHERE "id" = $1 AND "session_id" = $2 FOR UPDATE`,
        [tokenId, sessionId],
      )) as RefreshRow[];
      return rows[0] ?? null;
    } catch (error) {
      throw mapAuthenticationPersistenceError(error);
    }
  }

  async rotateSession(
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
  ): Promise<AuthSessionSnapshot | null> {
    try {
      const manager = getPostgresAuthenticationManager(transaction);
      const sessions = mutationRows<{ id: string }>(
        await manager.query(
          `UPDATE "solvia_auth"."auth_session"
         SET "access_token_hash" = $3, "access_expires_at" = $4,
             "idle_expires_at" = $5, "last_active_at" = $6,
             "version" = "version" + 1, "updated_at" = $6
         WHERE "id" = $1 AND "version" = $2 AND "revoked_at" IS NULL
         RETURNING "id"`,
          [
            input.sessionId,
            input.expectedVersion,
            input.accessTokenHash,
            input.accessExpiresAt,
            input.idleExpiresAt,
            input.lastActiveAt,
          ],
        ),
      );
      if (sessions.length !== 1) {
        return null;
      }
      const consumed = mutationRows<{ id: string }>(
        await manager.query(
          `UPDATE "solvia_auth"."refresh_token"
         SET "consumed_at" = $3
         WHERE "id" = $1 AND "session_id" = $2
           AND "consumed_at" IS NULL AND "revoked_at" IS NULL AND "expires_at" > $3
         RETURNING "id"`,
          [input.currentRefreshTokenId, input.sessionId, input.lastActiveAt],
        ),
      );
      if (consumed.length !== 1) {
        throw new Error('Refresh token state changed during rotation');
      }
      await insertRefreshToken(manager, input.nextRefreshToken);
      const updated = (await manager.query(
        `${sessionSelect()} WHERE session."id" = $1`,
        [input.sessionId],
      )) as SessionRow[];
      return updated[0] ? toSession(updated[0]) : null;
    } catch (error) {
      throw mapAuthenticationPersistenceError(error);
    }
  }

  async findActiveSessionByAccessTokenHash(
    tokenHash: string,
    now: Date,
    idleTimeoutMilliseconds: number,
  ): Promise<AuthSessionSnapshot | null> {
    try {
      const rows = mutationRows<SessionRow>(
        await this.dataSource.query(
          `UPDATE "solvia_auth"."auth_session" AS session
         SET "last_active_at" = $2,
             "idle_expires_at" = LEAST(session."absolute_expires_at",
               $2 + ($3 * interval '1 millisecond')),
             "updated_at" = $2
         FROM "solvia_identity"."account" AS account,
              "solvia_auth"."password_credential" AS credential
         WHERE session."access_token_hash" = $1
           AND session."account_id" = account."id"
           AND credential."account_id" = account."id"
           AND account."status" = 'ACTIVE' AND credential."status" = 'ACTIVE'
           AND session."account_version" = account."version"
           AND session."credential_version" = credential."version"
           AND session."revoked_at" IS NULL
           AND session."access_expires_at" > $2
           AND session."absolute_expires_at" > $2
           AND session."idle_expires_at" > $2
         RETURNING session."id", session."account_id" AS "accountId",
           session."account_version" AS "accountVersion",
           session."credential_version" AS "credentialVersion",
           session."access_token_hash" AS "accessTokenHash",
           session."created_at" AS "createdAt",
           session."access_expires_at" AS "accessExpiresAt",
           session."absolute_expires_at" AS "absoluteExpiresAt",
           session."idle_expires_at" AS "idleExpiresAt",
           session."last_active_at" AS "lastActiveAt",
           session."revoked_at" AS "revokedAt",
           session."revoked_reason" AS "revokedReason",
           session."version", account."status" AS "accountStatus",
           credential."status" AS "credentialStatus"`,
          [tokenHash, now, idleTimeoutMilliseconds],
        ),
      );
      return rows[0] ? toSession(rows[0]) : null;
    } catch (error) {
      throw mapAuthenticationPersistenceError(error);
    }
  }

  async canAccessWorkspace(
    accountId: string,
    workspaceId: string,
  ): Promise<boolean> {
    try {
      const rows = (await this.dataSource.query(
        `SELECT 1
         FROM "solvia_identity"."workspace_membership" AS membership
         JOIN "solvia_identity"."workspace" AS workspace
           ON workspace."id" = membership."workspace_id"
         JOIN "solvia_identity"."organization" AS organization
           ON organization."id" = workspace."organization_id"
         JOIN "solvia_identity"."account" AS account
           ON account."id" = membership."account_id"
         WHERE membership."account_id" = $1 AND workspace."id" = $2
           AND membership."status" = 'ACTIVE' AND workspace."status" = 'ACTIVE'
           AND organization."status" = 'ACTIVE' AND account."status" = 'ACTIVE'
         LIMIT 1`,
        [accountId, workspaceId],
      )) as unknown[];
      return rows.length > 0;
    } catch (error) {
      throw mapAuthenticationPersistenceError(error);
    }
  }

  async revokeSession(
    transaction: AuthenticationTransaction,
    sessionId: string,
    reason: SessionRevocationReason,
    now: Date,
  ): Promise<boolean> {
    try {
      const manager = getPostgresAuthenticationManager(transaction);
      const rows = mutationRows<{ id: string }>(
        await manager.query(
          `UPDATE "solvia_auth"."auth_session"
         SET "revoked_at" = $2, "revoked_reason" = $3,
             "version" = "version" + 1, "updated_at" = $2
         WHERE "id" = $1 AND "revoked_at" IS NULL RETURNING "id"`,
          [sessionId, now, reason],
        ),
      );
      await manager.query(
        `UPDATE "solvia_auth"."refresh_token"
         SET "revoked_at" = $2
         WHERE "session_id" = $1 AND "revoked_at" IS NULL AND "consumed_at" IS NULL`,
        [sessionId, now],
      );
      return rows.length > 0;
    } catch (error) {
      throw mapAuthenticationPersistenceError(error);
    }
  }

  async revokeAllSessions(
    transaction: AuthenticationTransaction,
    accountId: string,
    reason: SessionRevocationReason,
    now: Date,
  ): Promise<number> {
    try {
      const manager = getPostgresAuthenticationManager(transaction);
      const rows = mutationRows<{ id: string }>(
        await manager.query(
          `UPDATE "solvia_auth"."auth_session"
         SET "revoked_at" = $2, "revoked_reason" = $3,
             "version" = "version" + 1, "updated_at" = $2
         WHERE "account_id" = $1 AND "revoked_at" IS NULL RETURNING "id"`,
          [accountId, now, reason],
        ),
      );
      await manager.query(
        `UPDATE "solvia_auth"."refresh_token" AS token
         SET "revoked_at" = $2
         FROM "solvia_auth"."auth_session" AS session
         WHERE session."account_id" = $1 AND session."id" = token."session_id"
           AND token."revoked_at" IS NULL AND token."consumed_at" IS NULL`,
        [accountId, now],
      );
      return rows.length;
    } catch (error) {
      throw mapAuthenticationPersistenceError(error);
    }
  }

  async listSessions(
    accountId: string,
    now: Date,
  ): Promise<AuthSessionSnapshot[]> {
    try {
      const rows = (await this.dataSource.query(
        `${sessionSelect()} WHERE session."account_id" = $1
          AND session."revoked_at" IS NULL
          AND session."absolute_expires_at" > $2
          AND session."idle_expires_at" > $2
          AND session."account_version" = account."version"
          AND session."credential_version" = credential."version"
          AND account."status" = 'ACTIVE' AND credential."status" = 'ACTIVE'
         ORDER BY session."last_active_at" DESC`,
        [accountId, now],
      )) as SessionRow[];
      return rows.map(toSession);
    } catch (error) {
      throw mapAuthenticationPersistenceError(error);
    }
  }

  async consume(
    keyHash: string,
    now: Date,
    windowMilliseconds: number,
    maximumAttempts: number,
  ): Promise<boolean> {
    try {
      const attemptCount = await this.consumeRateLimitBucket(
        'SOURCE',
        keyHash,
        now,
        windowMilliseconds,
      );
      return attemptCount !== null && attemptCount <= maximumAttempts;
    } catch (error) {
      throw mapAuthenticationPersistenceError(error);
    }
  }

  async recordFailedIdentifierAttempt(
    keyHash: string,
    now: Date,
    windowMilliseconds: number,
  ): Promise<number> {
    try {
      return (
        (await this.consumeRateLimitBucket(
          'IDENTIFIER',
          keyHash,
          now,
          windowMilliseconds,
        )) ?? 7
      );
    } catch (error) {
      throw mapAuthenticationPersistenceError(error);
    }
  }

  async clearFailedIdentifierAttempts(
    transaction: AuthenticationTransaction,
    keyHash: string,
  ): Promise<void> {
    try {
      const manager = getPostgresAuthenticationManager(transaction);
      const existing = (await manager.query(
        `SELECT 1 FROM "solvia_auth"."authentication_rate_limit"
         WHERE "key_hash" = $1 AND "bucket_kind" = 'IDENTIFIER'`,
        [keyHash],
      )) as unknown[];
      if (existing.length === 0) {
        return;
      }

      await this.lockRateLimitBucketCapacity(manager, 'IDENTIFIER');
      const removed = mutationRows<{ key_hash: string }>(
        await manager.query(
          `DELETE FROM "solvia_auth"."authentication_rate_limit"
           WHERE "key_hash" = $1 AND "bucket_kind" = 'IDENTIFIER'
           RETURNING "key_hash"`,
          [keyHash],
        ),
      );
      if (removed.length > 0) {
        await manager.query(
          `UPDATE "solvia_auth"."authentication_rate_limit_capacity"
           SET "bucket_count" = GREATEST(0, "bucket_count" - $1)
           WHERE "bucket_kind" = 'IDENTIFIER'`,
          [removed.length],
        );
      }
    } catch (error) {
      throw mapAuthenticationPersistenceError(error);
    }
  }

  private async consumeRateLimitBucket(
    bucketKind: RateLimitBucketKind,
    keyHash: string,
    now: Date,
    windowMilliseconds: number,
  ): Promise<number | null> {
    return await this.dataSource.transaction(
      'READ COMMITTED',
      async (manager) => {
        let attemptCount = await updateRateLimitBucket(
          manager,
          bucketKind,
          keyHash,
          now,
          windowMilliseconds,
        );
        if (attemptCount !== null) {
          return attemptCount;
        }

        const capacity = await this.lockRateLimitBucketCapacity(
          manager,
          bucketKind,
        );
        attemptCount = await updateRateLimitBucket(
          manager,
          bucketKind,
          keyHash,
          now,
          windowMilliseconds,
        );
        if (attemptCount !== null) {
          return attemptCount;
        }

        const removed = await deleteExpiredRateLimitBuckets(
          manager,
          bucketKind,
          now,
        );
        if (removed > 0) {
          await manager.query(
            `UPDATE "solvia_auth"."authentication_rate_limit_capacity"
           SET "bucket_count" = GREATEST(0, "bucket_count" - $1)
           WHERE "bucket_kind" = $2`,
            [removed, bucketKind],
          );
        }

        const liveBucketCount = Number(capacity.bucketCount) - removed;
        if (liveBucketCount >= Number(capacity.maximumBuckets)) {
          return null;
        }

        const inserted = (await manager.query(
          `INSERT INTO "solvia_auth"."authentication_rate_limit"
          ("key_hash", "bucket_kind", "window_started_at", "attempt_count", "updated_at")
         VALUES ($1, $2, $3, 1, $3) RETURNING "attempt_count"`,
          [keyHash, bucketKind, now],
        )) as Array<{ attempt_count: number }>;
        if (inserted.length !== 1) {
          return null;
        }
        await manager.query(
          `UPDATE "solvia_auth"."authentication_rate_limit_capacity"
         SET "bucket_count" = "bucket_count" + 1
         WHERE "bucket_kind" = $1`,
          [bucketKind],
        );
        return Number(inserted[0].attempt_count);
      },
    );
  }

  private async lockRateLimitBucketCapacity(
    manager: EntityManager,
    bucketKind: RateLimitBucketKind,
  ): Promise<{ bucketCount: number; maximumBuckets: number }> {
    const rows = (await manager.query(
      `SELECT "bucket_count" AS "bucketCount",
        "maximum_buckets" AS "maximumBuckets"
       FROM "solvia_auth"."authentication_rate_limit_capacity"
       WHERE "bucket_kind" = $1 FOR UPDATE`,
      [bucketKind],
    )) as Array<{ bucketCount: number; maximumBuckets: number }>;
    const capacity = rows[0];
    if (!capacity) {
      throw new Error('Authentication rate-limit capacity is not configured');
    }
    return capacity;
  }
}

async function updateRateLimitBucket(
  manager: EntityManager,
  bucketKind: RateLimitBucketKind,
  keyHash: string,
  now: Date,
  windowMilliseconds: number,
): Promise<number | null> {
  const rows = mutationRows<{ attempt_count: number }>(
    await manager.query(
      `UPDATE "solvia_auth"."authentication_rate_limit" AS current
       SET "window_started_at" = CASE
             WHEN current."window_started_at" <= $2
               - ($3 * interval '1 millisecond') THEN $2
             ELSE current."window_started_at" END,
           "attempt_count" = CASE
             WHEN current."window_started_at" <= $2
               - ($3 * interval '1 millisecond') THEN 1
             ELSE current."attempt_count" + 1 END,
           "updated_at" = $2
       WHERE current."key_hash" = $1 AND current."bucket_kind" = $4
       RETURNING current."attempt_count"`,
      [keyHash, now, windowMilliseconds, bucketKind],
    ),
  );
  return rows.length > 0 ? Number(rows[0].attempt_count) : null;
}

async function deleteExpiredRateLimitBuckets(
  manager: EntityManager,
  bucketKind: RateLimitBucketKind,
  now: Date,
): Promise<number> {
  const rows = mutationRows<{
    key_hash: string;
    bucket_kind: 'SOURCE' | 'IDENTIFIER' | 'LEGACY';
  }>(
    await manager.query(
      `WITH expired AS (
         SELECT "key_hash", "bucket_kind"
         FROM "solvia_auth"."authentication_rate_limit"
          WHERE "bucket_kind" = $4
            AND "updated_at" <= $1 - ($2 * interval '1 millisecond')
         ORDER BY "updated_at"
         LIMIT $3
         FOR UPDATE SKIP LOCKED
       )
       DELETE FROM "solvia_auth"."authentication_rate_limit" AS rate_limit
       USING expired
       WHERE rate_limit."key_hash" = expired."key_hash"
         AND rate_limit."bucket_kind" = expired."bucket_kind"
       RETURNING rate_limit."key_hash", rate_limit."bucket_kind"`,
      [
        now,
        RATE_LIMIT_BUCKET_RETENTION_MS,
        RATE_LIMIT_CLEANUP_BATCH_SIZE,
        bucketKind,
      ],
    ),
  );
  return rows.length;
}

type IdentityRow = {
  accountId: string;
  accountStatus: string;
  accountVersion: number;
  primaryEmailVerified: boolean;
  credentialAccountId?: string | null;
  passwordHash?: string | null;
  credentialStatus?: PasswordCredentialStatus | null;
  credentialVersion?: number | null;
};

type CredentialRow = {
  accountId: string;
  passwordHash: string;
  credentialStatus: PasswordCredentialStatus;
  credentialVersion: number;
};

function identitySelect(): string {
  return `SELECT account."id" AS "accountId", account."status" AS "accountStatus",
    account."version" AS "accountVersion", (email."verified_at" IS NOT NULL) AS "primaryEmailVerified",
    credential."account_id" AS "credentialAccountId",
    credential."password_hash" AS "passwordHash",
    credential."status" AS "credentialStatus",
    credential."version" AS "credentialVersion"
    FROM "solvia_identity"."account" AS account
    JOIN "solvia_identity"."account_email" AS email
      ON email."account_id" = account."id"
     AND email."id" = account."primary_email_id"
    LEFT JOIN "solvia_auth"."password_credential" AS credential
      ON credential."account_id" = account."id"`;
}

function toIdentity(
  identity: IdentityRow,
  credential?: CredentialRow,
): LoginIdentitySnapshot {
  const resolvedCredential = credential
    ? {
        accountId: credential.accountId,
        passwordHash: credential.passwordHash,
        status: credential.credentialStatus,
        version: credential.credentialVersion,
      }
    : identity.credentialAccountId
      ? {
          accountId: identity.credentialAccountId,
          passwordHash: identity.passwordHash ?? '',
          status: identity.credentialStatus ?? 'REVOKED',
          version: identity.credentialVersion ?? 0,
        }
      : null;
  return {
    accountId: identity.accountId,
    accountStatus: identity.accountStatus,
    accountVersion: identity.accountVersion,
    primaryEmailVerified: identity.primaryEmailVerified,
    credential: resolvedCredential
      ? {
          accountId: resolvedCredential.accountId,
          passwordHash: resolvedCredential.passwordHash,
          status: resolvedCredential.status,
          version: resolvedCredential.version,
        }
      : null,
  };
}

function sessionSelect(): string {
  return `SELECT session."id", session."account_id" AS "accountId",
    session."account_version" AS "accountVersion",
    session."credential_version" AS "credentialVersion",
    session."access_token_hash" AS "accessTokenHash",
    session."created_at" AS "createdAt",
    session."access_expires_at" AS "accessExpiresAt",
    session."absolute_expires_at" AS "absoluteExpiresAt",
    session."idle_expires_at" AS "idleExpiresAt",
    session."last_active_at" AS "lastActiveAt",
    session."revoked_at" AS "revokedAt",
    session."revoked_reason" AS "revokedReason",
    session."version", account."status" AS "accountStatus",
    credential."status" AS "credentialStatus"
    FROM "solvia_auth"."auth_session" AS session
    JOIN "solvia_identity"."account" AS account
      ON account."id" = session."account_id"
    JOIN "solvia_auth"."password_credential" AS credential
      ON credential."account_id" = session."account_id"`;
}

function toSession(row: SessionRow): AuthSessionSnapshot {
  return {
    id: row.id,
    accountId: row.accountId,
    accountVersion: Number(row.accountVersion),
    credentialVersion: Number(row.credentialVersion),
    accessTokenHash: row.accessTokenHash,
    createdAt: new Date(row.createdAt),
    accessExpiresAt: new Date(row.accessExpiresAt),
    absoluteExpiresAt: new Date(row.absoluteExpiresAt),
    idleExpiresAt: new Date(row.idleExpiresAt),
    lastActiveAt: new Date(row.lastActiveAt),
    revokedAt: row.revokedAt ? new Date(row.revokedAt) : null,
    revokedReason: row.revokedReason,
    version: Number(row.version),
    accountStatus: row.accountStatus,
    credentialStatus: row.credentialStatus,
  };
}

async function insertRefreshToken(
  manager: import('typeorm').EntityManager,
  token: RefreshTokenSnapshot,
): Promise<void> {
  await manager.query(
    `INSERT INTO "solvia_auth"."refresh_token"
      ("id", "session_id", "token_hash", "generation", "expires_at")
     VALUES ($1, $2, $3, $4, $5)`,
    [
      token.id,
      token.sessionId,
      token.tokenHash,
      token.generation,
      token.expiresAt,
    ],
  );
}

async function insertAccountLifecycleToken(
  manager: EntityManager,
  token: PersistedAccountLifecycleToken,
): Promise<void> {
  await manager.query(
    `INSERT INTO "solvia_auth"."account_lifecycle_token"
      ("id", "account_id", "email_id", "kind", "token_hash",
       "credential_version", "expires_at", "created_at")
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT ("account_id", "kind") DO UPDATE
     SET "id" = EXCLUDED."id", "email_id" = EXCLUDED."email_id",
         "token_hash" = EXCLUDED."token_hash",
         "credential_version" = EXCLUDED."credential_version",
         "expires_at" = EXCLUDED."expires_at", "consumed_at" = NULL,
         "revoked_at" = NULL, "created_at" = EXCLUDED."created_at"`,
    [
      token.id,
      token.accountId,
      token.emailId,
      token.kind,
      token.tokenHash,
      token.credentialVersion,
      token.expiresAt,
      token.createdAt,
    ],
  );
}

async function insertLifecycleOutbox(
  manager: EntityManager,
  outbox: AccountLifecycleOutboxMessage,
): Promise<void> {
  const nonce = Buffer.from(outbox.payload.nonce, 'base64url');
  const ciphertext = Buffer.from(outbox.payload.ciphertext, 'base64url');
  const authenticationTag = Buffer.from(
    outbox.payload.authenticationTag,
    'base64url',
  );
  if (
    outbox.id.length === 0 ||
    nonce.length !== 12 ||
    authenticationTag.length !== 16 ||
    ciphertext.length === 0 ||
    !/^[0-9a-f]{64}$/.test(outbox.tokenHash)
  ) {
    throw new Error('Email outbox message is invalid');
  }
  await manager.query(
    `INSERT INTO "solvia_auth"."authentication_email_outbox"
      ("id", "kind", "token_hash", "expires_at", "key_id", "payload_nonce",
       "payload_ciphertext", "payload_tag", "status", "available_at", "created_at", "updated_at")
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'PENDING', $9, $9, $9)`,
    [
      outbox.id,
      outbox.kind,
      outbox.tokenHash,
      outbox.expiresAt,
      outbox.payload.keyId,
      nonce,
      ciphertext,
      authenticationTag,
      outbox.createdAt,
    ],
  );
}

function assertLifecycleOutboxMatchesToken(
  token: AccountLifecycleTokenMaterial | PersistedAccountLifecycleToken,
  outbox: AccountLifecycleOutboxMessage,
): void {
  if (
    token.kind !== outbox.kind ||
    token.tokenHash !== outbox.tokenHash ||
    token.expiresAt.getTime() !== outbox.expiresAt.getTime() ||
    token.createdAt.getTime() !== outbox.createdAt.getTime()
  ) {
    throw new Error('Email outbox message does not match lifecycle token');
  }
}

async function hasRecentLifecycleDelivery(
  manager: EntityManager,
  accountId: string,
  kind: PersistedAccountLifecycleToken['kind'],
  now: Date,
): Promise<boolean> {
  const rows = (await manager.query(
    `SELECT 1
     FROM "solvia_auth"."account_lifecycle_token"
     WHERE "account_id" = $1 AND "kind" = $2
       AND "created_at" > $3 - interval '60 seconds'
     LIMIT 1`,
    [accountId, kind, now],
  )) as unknown[];
  return rows.length > 0;
}

async function revokeOutstandingLifecycleTokens(
  manager: EntityManager,
  accountId: string,
  kind: PersistedAccountLifecycleToken['kind'],
  now: Date,
): Promise<void> {
  await manager.query(
    `UPDATE "solvia_auth"."authentication_email_outbox" AS outbox
     SET "status" = 'CANCELLED', "last_error_code" = 'TOKEN_INVALIDATED',
         "payload_ciphertext" = NULL, "payload_nonce" = NULL,
         "payload_tag" = NULL, "key_id" = NULL,
         "lease_owner" = NULL, "lease_until" = NULL, "updated_at" = $3
     WHERE outbox."kind" = $2
       AND outbox."token_hash" IN (
         SELECT token."token_hash"
         FROM "solvia_auth"."account_lifecycle_token" AS token
         WHERE token."account_id" = $1 AND token."kind" = $2
       )
       AND outbox."status" IN ('PENDING', 'RETRY', 'PROCESSING')`,
    [accountId, kind, now],
  );
  await manager.query(
    `UPDATE "solvia_auth"."account_lifecycle_token"
     SET "revoked_at" = $3
     WHERE "account_id" = $1 AND "kind" = $2
       AND "consumed_at" IS NULL AND "revoked_at" IS NULL`,
    [accountId, kind, now],
  );
}

function isPrimaryEmailUniqueConflict(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false;
  }
  const outer = error as {
    code?: unknown;
    constraint?: unknown;
    driverError?: { code?: unknown; constraint?: unknown };
  };
  const driver = outer.driverError;
  return (
    (outer.code === '23505' || driver?.code === '23505') &&
    (outer.constraint === 'uq_solvia_identity_account_email_normalized' ||
      driver?.constraint === 'uq_solvia_identity_account_email_normalized')
  );
}

function mutationRows<Row>(result: unknown): Row[] {
  if (
    Array.isArray(result) &&
    result.length === 2 &&
    Array.isArray(result[0]) &&
    typeof result[1] === 'number'
  ) {
    return result[0] as Row[];
  }
  if (Array.isArray(result)) {
    return result as Row[];
  }
  throw new Error('PostgreSQL mutation returned an unexpected result');
}
