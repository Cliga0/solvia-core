import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateAuthenticationEmailOutbox1710000010000
  implements MigrationInterface
{
  name = 'CreateAuthenticationEmailOutbox1710000010000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "solvia_auth"."authentication_email_outbox" (
        "id" uuid PRIMARY KEY,
        "kind" varchar(24) NOT NULL,
        "token_hash" char(64) NOT NULL,
        "expires_at" timestamptz NOT NULL,
        "key_id" varchar(32),
        "payload_nonce" bytea,
        "payload_ciphertext" bytea,
        "payload_tag" bytea,
        "status" varchar(16) NOT NULL DEFAULT 'PENDING',
        "attempt_count" integer NOT NULL DEFAULT 0,
        "available_at" timestamptz NOT NULL DEFAULT now(),
        "lease_owner" uuid,
        "lease_until" timestamptz,
        "accepted_at" timestamptz,
        "last_error_code" varchar(32),
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "ck_solvia_auth_email_outbox_kind"
          CHECK ("kind" IN ('EMAIL_VERIFICATION', 'PASSWORD_RESET')),
        CONSTRAINT "ck_solvia_auth_email_outbox_token_hash"
          CHECK ("token_hash" ~ '^[0-9a-f]{64}$'),
        CONSTRAINT "ck_solvia_auth_email_outbox_status"
          CHECK ("status" IN ('PENDING', 'PROCESSING', 'RETRY', 'SENT', 'DEAD_LETTER', 'CANCELLED')),
        CONSTRAINT "ck_solvia_auth_email_outbox_attempts"
          CHECK ("attempt_count" BETWEEN 0 AND 8),
        CONSTRAINT "ck_solvia_auth_email_outbox_expiry"
          CHECK ("expires_at" > "created_at"),
        CONSTRAINT "ck_solvia_auth_email_outbox_payload"
          CHECK (("status" IN ('PENDING', 'PROCESSING', 'RETRY')
                  AND "key_id" IS NOT NULL AND "payload_nonce" IS NOT NULL
                  AND "payload_ciphertext" IS NOT NULL AND "payload_tag" IS NOT NULL)
              OR ("status" IN ('SENT', 'DEAD_LETTER', 'CANCELLED')
                  AND "key_id" IS NULL AND "payload_nonce" IS NULL
                  AND "payload_ciphertext" IS NULL AND "payload_tag" IS NULL)),
        CONSTRAINT "ck_solvia_auth_email_outbox_lease"
          CHECK (("status" = 'PROCESSING' AND "lease_owner" IS NOT NULL
                  AND "lease_until" IS NOT NULL)
              OR ("status" <> 'PROCESSING' AND "lease_owner" IS NULL
                  AND "lease_until" IS NULL)),
        CONSTRAINT "ck_solvia_auth_email_outbox_accepted"
          CHECK (("status" = 'SENT' AND "accepted_at" IS NOT NULL)
              OR ("status" <> 'SENT' AND "accepted_at" IS NULL)),
        CONSTRAINT "ck_solvia_auth_email_outbox_error"
          CHECK ("last_error_code" IS NULL OR "last_error_code" IN (
            'PROVIDER_RETRYABLE', 'PROVIDER_PERMANENT', 'PROVIDER_UNAVAILABLE',
            'DELIVERY_TIMEOUT', 'PAYLOAD_INVALID', 'ATTEMPT_LIMIT',
            'TOKEN_EXPIRED', 'TOKEN_INVALIDATED'
          ))
      )
    `);
    await queryRunner.query(`
      CREATE INDEX "idx_solvia_auth_email_outbox_due"
      ON "solvia_auth"."authentication_email_outbox" ("available_at", "created_at", "id")
      WHERE "status" IN ('PENDING', 'RETRY')
    `);
    await queryRunner.query(`
      CREATE INDEX "idx_solvia_auth_email_outbox_expired_lease"
      ON "solvia_auth"."authentication_email_outbox" ("lease_until", "id")
      WHERE "status" = 'PROCESSING'
    `);
    await queryRunner.query(`
      CREATE INDEX "idx_solvia_auth_email_outbox_token_hash"
      ON "solvia_auth"."authentication_email_outbox" ("token_hash")
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const rows = (await queryRunner.query(`
      SELECT EXISTS (
        SELECT 1 FROM "solvia_auth"."authentication_email_outbox"
      ) AS "has_messages"
    `)) as Array<{ has_messages: boolean }>;
    if (rows[0]?.has_messages) {
      throw new Error(
        'Authentication email outbox rows exist; rollback requires reviewed retention handling.',
      );
    }
    await queryRunner.query(
      'DROP TABLE "solvia_auth"."authentication_email_outbox"',
    );
  }
}
