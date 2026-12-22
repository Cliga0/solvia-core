import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateAccountLifecycleTokens1710000009000 implements MigrationInterface {
  name = 'CreateAccountLifecycleTokens1710000009000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "solvia_auth"."account_lifecycle_token" (
        "id" uuid PRIMARY KEY,
        "account_id" uuid NOT NULL,
        "email_id" uuid NOT NULL,
        "kind" varchar(24) NOT NULL,
        "token_hash" char(64) NOT NULL,
        "credential_version" integer,
        "expires_at" timestamptz NOT NULL,
        "consumed_at" timestamptz,
        "revoked_at" timestamptz,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "fk_solvia_auth_lifecycle_token_email"
          FOREIGN KEY ("account_id", "email_id")
          REFERENCES "solvia_identity"."account_email" ("account_id", "id")
          ON DELETE RESTRICT,
        CONSTRAINT "ck_solvia_auth_lifecycle_token_kind"
          CHECK ("kind" IN ('EMAIL_VERIFICATION', 'PASSWORD_RESET')),
        CONSTRAINT "ck_solvia_auth_lifecycle_token_hash"
          CHECK ("token_hash" ~ '^[0-9a-f]{64}$'),
        CONSTRAINT "ck_solvia_auth_lifecycle_token_expiry"
          CHECK ("expires_at" > "created_at"),
        CONSTRAINT "ck_solvia_auth_lifecycle_token_credential_version"
          CHECK (("kind" = 'PASSWORD_RESET' AND "credential_version" > 0)
            OR ("kind" = 'EMAIL_VERIFICATION' AND "credential_version" IS NULL)),
        CONSTRAINT "ck_solvia_auth_lifecycle_token_state"
          CHECK (NOT ("consumed_at" IS NOT NULL AND "revoked_at" IS NOT NULL)),
        CONSTRAINT "uq_solvia_auth_lifecycle_account_kind"
          UNIQUE ("account_id", "kind"),
        CONSTRAINT "uq_solvia_auth_lifecycle_token_hash" UNIQUE ("token_hash")
      )
    `);
    await queryRunner.query(`
      CREATE INDEX "idx_solvia_auth_lifecycle_token_expiry"
      ON "solvia_auth"."account_lifecycle_token" ("expires_at")
      WHERE "consumed_at" IS NULL AND "revoked_at" IS NULL
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const rows = (await queryRunner.query(`
      SELECT EXISTS (
        SELECT 1 FROM "solvia_auth"."account_lifecycle_token"
      ) AS "has_tokens"
    `)) as Array<{ has_tokens: boolean }>;
    if (rows[0]?.has_tokens) {
      throw new Error(
        'Account lifecycle token rows exist; rollback requires a reviewed data migration.',
      );
    }
    await queryRunner.query(
      'DROP TABLE "solvia_auth"."account_lifecycle_token"',
    );
  }
}
