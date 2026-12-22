import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateAuthenticationSessions1710000005000 implements MigrationInterface {
  name = 'CreateAuthenticationSessions1710000005000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('CREATE SCHEMA IF NOT EXISTS "solvia_auth"');
    await queryRunner.query(`
      CREATE TABLE "solvia_auth"."password_credential" (
        "id" uuid PRIMARY KEY,
        "account_id" uuid NOT NULL,
        "password_hash" text NOT NULL,
        "status" varchar(16) NOT NULL DEFAULT 'ACTIVE',
        "version" integer NOT NULL DEFAULT 1,
        "password_changed_at" timestamptz NOT NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "fk_solvia_auth_credential_account"
          FOREIGN KEY ("account_id") REFERENCES "solvia_identity"."account" ("id")
          ON DELETE RESTRICT,
        CONSTRAINT "uq_solvia_auth_credential_account" UNIQUE ("account_id"),
        CONSTRAINT "ck_solvia_auth_credential_hash"
          CHECK (length("password_hash") BETWEEN 50 AND 512 AND "password_hash" LIKE '$argon2id$%'),
        CONSTRAINT "ck_solvia_auth_credential_status"
          CHECK ("status" IN ('ACTIVE', 'REVOKED')),
        CONSTRAINT "ck_solvia_auth_credential_version" CHECK ("version" > 0)
      )
    `);
    await queryRunner.query(`
      CREATE TABLE "solvia_auth"."auth_session" (
        "id" uuid PRIMARY KEY,
        "account_id" uuid NOT NULL,
        "account_version" integer NOT NULL,
        "credential_version" integer NOT NULL,
        "access_token_hash" char(64) NOT NULL,
        "access_expires_at" timestamptz NOT NULL,
        "absolute_expires_at" timestamptz NOT NULL,
        "idle_expires_at" timestamptz NOT NULL,
        "last_active_at" timestamptz NOT NULL,
        "revoked_at" timestamptz,
        "revoked_reason" varchar(32),
        "version" integer NOT NULL DEFAULT 1,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "fk_solvia_auth_session_account"
          FOREIGN KEY ("account_id") REFERENCES "solvia_identity"."account" ("id")
          ON DELETE RESTRICT,
        CONSTRAINT "fk_solvia_auth_session_credential"
          FOREIGN KEY ("account_id") REFERENCES "solvia_auth"."password_credential" ("account_id")
          ON DELETE RESTRICT,
        CONSTRAINT "uq_solvia_auth_session_access_hash" UNIQUE ("access_token_hash"),
        CONSTRAINT "ck_solvia_auth_session_hash"
          CHECK ("access_token_hash" ~ '^[0-9a-f]{64}$'),
        CONSTRAINT "ck_solvia_auth_session_versions"
          CHECK ("account_version" > 0 AND "credential_version" > 0 AND "version" > 0),
        CONSTRAINT "ck_solvia_auth_session_expiry"
          CHECK ("created_at" <= "access_expires_at"
            AND "access_expires_at" <= "absolute_expires_at"
            AND "created_at" <= "idle_expires_at"
            AND "idle_expires_at" <= "absolute_expires_at"),
        CONSTRAINT "ck_solvia_auth_session_revocation"
          CHECK (("revoked_at" IS NULL) = ("revoked_reason" IS NULL)),
        CONSTRAINT "ck_solvia_auth_session_revoked_reason"
          CHECK ("revoked_reason" IS NULL OR "revoked_reason" IN
            ('USER_LOGOUT', 'PASSWORD_CHANGED', 'REFRESH_TOKEN_REUSE', 'ACCOUNT_STATE_CHANGED', 'ADMINISTRATIVE'))
      )
    `);
    await queryRunner.query(`
      CREATE INDEX "idx_solvia_auth_session_account_active"
      ON "solvia_auth"."auth_session" ("account_id", "revoked_at")
    `);
    await queryRunner.query(`
      CREATE INDEX "idx_solvia_auth_session_expiry"
      ON "solvia_auth"."auth_session" ("absolute_expires_at")
    `);
    await queryRunner.query(`
      CREATE TABLE "solvia_auth"."refresh_token" (
        "id" uuid PRIMARY KEY,
        "session_id" uuid NOT NULL,
        "token_hash" char(64) NOT NULL,
        "generation" integer NOT NULL,
        "expires_at" timestamptz NOT NULL,
        "consumed_at" timestamptz,
        "revoked_at" timestamptz,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "fk_solvia_auth_refresh_session"
          FOREIGN KEY ("session_id") REFERENCES "solvia_auth"."auth_session" ("id")
          ON DELETE CASCADE,
        CONSTRAINT "uq_solvia_auth_refresh_token_hash" UNIQUE ("token_hash"),
        CONSTRAINT "uq_solvia_auth_refresh_generation" UNIQUE ("session_id", "generation"),
        CONSTRAINT "ck_solvia_auth_refresh_hash" CHECK ("token_hash" ~ '^[0-9a-f]{64}$'),
        CONSTRAINT "ck_solvia_auth_refresh_generation" CHECK ("generation" > 0),
        CONSTRAINT "ck_solvia_auth_refresh_state" CHECK (
          NOT ("consumed_at" IS NOT NULL AND "revoked_at" IS NOT NULL)
        )
      )
    `);
    await queryRunner.query(`
      CREATE INDEX "idx_solvia_auth_refresh_session"
      ON "solvia_auth"."refresh_token" ("session_id")
    `);
    await queryRunner.query(`
      CREATE TABLE "solvia_auth"."authentication_rate_limit" (
        "key_hash" char(64) PRIMARY KEY,
        "window_started_at" timestamptz NOT NULL,
        "attempt_count" integer NOT NULL,
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "ck_solvia_auth_rate_limit_hash" CHECK ("key_hash" ~ '^[0-9a-f]{64}$'),
        CONSTRAINT "ck_solvia_auth_rate_limit_count" CHECK ("attempt_count" > 0)
      )
    `);
    await queryRunner.query(`
      CREATE INDEX "idx_solvia_auth_rate_limit_updated"
      ON "solvia_auth"."authentication_rate_limit" ("updated_at")
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const rows = (await queryRunner.query(`
      SELECT
        EXISTS (SELECT 1 FROM "solvia_auth"."password_credential") AS "has_credentials",
        EXISTS (SELECT 1 FROM "solvia_auth"."auth_session") AS "has_sessions"
    `)) as Array<{ has_credentials: boolean; has_sessions: boolean }>;
    if (rows[0]?.has_credentials || rows[0]?.has_sessions) {
      throw new Error(
        'Authentication credentials or sessions exist; rollback requires a reviewed data migration.',
      );
    }

    await queryRunner.query('DROP SCHEMA "solvia_auth" CASCADE');
  }
}
