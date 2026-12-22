import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateIdentityAccessCore1710000004000 implements MigrationInterface {
  name = 'CreateIdentityAccessCore1710000004000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('CREATE SCHEMA IF NOT EXISTS "solvia_identity"');
    await queryRunner.query(`
      CREATE TABLE "solvia_identity"."account" (
        "id" uuid PRIMARY KEY,
        "primary_email_id" uuid NOT NULL,
        "status" varchar(24) NOT NULL DEFAULT 'PENDING_VERIFICATION',
        "deactivated_at" timestamptz,
        "version" integer NOT NULL DEFAULT 1,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "ck_solvia_identity_account_status"
          CHECK ("status" IN ('PENDING_VERIFICATION', 'ACTIVE', 'SUSPENDED', 'DISABLED')),
        CONSTRAINT "ck_solvia_identity_account_deactivated"
          CHECK (("status" IN ('SUSPENDED', 'DISABLED')) = ("deactivated_at" IS NOT NULL)),
        CONSTRAINT "ck_solvia_identity_account_version" CHECK ("version" > 0),
        CONSTRAINT "uq_solvia_identity_account_id_primary_email"
          UNIQUE ("id", "primary_email_id")
      )
    `);
    await queryRunner.query(`
      CREATE TABLE "solvia_identity"."account_email" (
        "id" uuid PRIMARY KEY,
        "account_id" uuid NOT NULL,
        "normalized_email" varchar(320) NOT NULL,
        "verified_at" timestamptz,
        "version" integer NOT NULL DEFAULT 1,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "fk_solvia_identity_email_account"
          FOREIGN KEY ("account_id") REFERENCES "solvia_identity"."account" ("id")
          ON DELETE CASCADE,
        CONSTRAINT "ck_solvia_identity_email_canonical"
          CHECK (
            length("normalized_email") BETWEEN 3 AND 320
            AND octet_length("normalized_email") = char_length("normalized_email")
            AND "normalized_email" = lower(btrim("normalized_email"))
            AND "normalized_email" !~ '[[:space:][:cntrl:]]'
            AND length("normalized_email") - length(replace("normalized_email", '@', '')) = 1
            AND position('@' IN "normalized_email") > 1
            AND position('.' IN substring("normalized_email" FROM position('@' IN "normalized_email") + 1)) > 1
          ),
        CONSTRAINT "ck_solvia_identity_email_version" CHECK ("version" > 0),
        CONSTRAINT "uq_solvia_identity_account_email_account_id_id"
          UNIQUE ("account_id", "id")
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX "uq_solvia_identity_account_email_normalized"
      ON "solvia_identity"."account_email" ("normalized_email")
    `);
    await queryRunner.query(`
      ALTER TABLE "solvia_identity"."account"
      ADD CONSTRAINT "fk_solvia_identity_account_primary_email"
      FOREIGN KEY ("id", "primary_email_id")
      REFERENCES "solvia_identity"."account_email" ("account_id", "id")
      DEFERRABLE INITIALLY DEFERRED
    `);
    await queryRunner.query(`
      CREATE FUNCTION "solvia_identity"."assert_active_account_primary_email_verified"()
      RETURNS trigger
      LANGUAGE plpgsql
      AS $$
      DECLARE
        affected_account_id uuid;
      BEGIN
        IF TG_TABLE_NAME = 'account' THEN
          affected_account_id := NEW."id";
        ELSE
          affected_account_id := NEW."account_id";
        END IF;

        IF EXISTS (
          SELECT 1
          FROM "solvia_identity"."account" AS account
          WHERE account."id" = affected_account_id
            AND account."status" = 'ACTIVE'
            AND NOT EXISTS (
              SELECT 1
              FROM "solvia_identity"."account_email" AS email
              WHERE email."account_id" = account."id"
                AND email."id" = account."primary_email_id"
                AND email."verified_at" IS NOT NULL
            )
        ) THEN
          RAISE EXCEPTION USING
            ERRCODE = '23514',
            CONSTRAINT = 'ck_solvia_identity_active_account_primary_email_verified',
            MESSAGE = 'An active account requires a verified primary email';
        END IF;
        RETURN NULL;
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE CONSTRAINT TRIGGER "ct_solvia_identity_account_primary_email_verified"
      AFTER INSERT OR UPDATE ON "solvia_identity"."account"
      DEFERRABLE INITIALLY DEFERRED
      FOR EACH ROW
      EXECUTE FUNCTION "solvia_identity"."assert_active_account_primary_email_verified"()
    `);
    await queryRunner.query(`
      CREATE CONSTRAINT TRIGGER "ct_solvia_identity_email_primary_account_verified"
      AFTER INSERT OR UPDATE ON "solvia_identity"."account_email"
      DEFERRABLE INITIALLY DEFERRED
      FOR EACH ROW
      EXECUTE FUNCTION "solvia_identity"."assert_active_account_primary_email_verified"()
    `);

    await queryRunner.query(`
      CREATE TABLE "solvia_identity"."organization" (
        "id" uuid PRIMARY KEY,
        "name" varchar(120) NOT NULL,
        "type" varchar(16) NOT NULL,
        "status" varchar(16) NOT NULL DEFAULT 'ACTIVE',
        "version" integer NOT NULL DEFAULT 1,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "ck_solvia_identity_organization_name"
          CHECK (length(btrim("name")) BETWEEN 1 AND 120 AND "name" = btrim("name") AND "name" !~ '[[:cntrl:]]'),
        CONSTRAINT "ck_solvia_identity_organization_type"
          CHECK ("type" IN ('STANDARD', 'PERSONAL')),
        CONSTRAINT "ck_solvia_identity_organization_status"
          CHECK ("status" IN ('ACTIVE', 'SUSPENDED', 'ARCHIVED')),
        CONSTRAINT "ck_solvia_identity_organization_version" CHECK ("version" > 0)
      )
    `);
    await queryRunner.query(`
      CREATE TABLE "solvia_identity"."workspace" (
        "id" uuid PRIMARY KEY,
        "organization_id" uuid NOT NULL,
        "name" varchar(120) NOT NULL,
        "status" varchar(16) NOT NULL DEFAULT 'ACTIVE',
        "version" integer NOT NULL DEFAULT 1,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "fk_solvia_identity_workspace_organization"
          FOREIGN KEY ("organization_id") REFERENCES "solvia_identity"."organization" ("id")
          ON DELETE RESTRICT,
        CONSTRAINT "ck_solvia_identity_workspace_name"
          CHECK (length(btrim("name")) BETWEEN 1 AND 120 AND "name" = btrim("name") AND "name" !~ '[[:cntrl:]]'),
        CONSTRAINT "ck_solvia_identity_workspace_status"
          CHECK ("status" IN ('ACTIVE', 'SUSPENDED', 'ARCHIVED')),
        CONSTRAINT "ck_solvia_identity_workspace_version" CHECK ("version" > 0),
        CONSTRAINT "uq_solvia_identity_workspace_organization_id_id"
          UNIQUE ("organization_id", "id")
      )
    `);
    await queryRunner.query(`
      CREATE INDEX "idx_solvia_identity_workspace_organization"
      ON "solvia_identity"."workspace" ("organization_id")
    `);

    await queryRunner.query(`
      CREATE TABLE "solvia_identity"."organization_membership" (
        "id" uuid PRIMARY KEY,
        "account_id" uuid NOT NULL,
        "organization_id" uuid NOT NULL,
        "status" varchar(16) NOT NULL DEFAULT 'ACTIVE',
        "version" integer NOT NULL DEFAULT 1,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "fk_solvia_identity_org_membership_account"
          FOREIGN KEY ("account_id") REFERENCES "solvia_identity"."account" ("id")
          ON DELETE RESTRICT,
        CONSTRAINT "fk_solvia_identity_org_membership_organization"
          FOREIGN KEY ("organization_id") REFERENCES "solvia_identity"."organization" ("id")
          ON DELETE RESTRICT,
        CONSTRAINT "ck_solvia_identity_org_membership_status"
          CHECK ("status" IN ('ACTIVE', 'SUSPENDED', 'REVOKED')),
        CONSTRAINT "ck_solvia_identity_org_membership_version" CHECK ("version" > 0),
        CONSTRAINT "uq_solvia_identity_org_membership_account_organization"
          UNIQUE ("account_id", "organization_id")
      )
    `);
    await queryRunner.query(`
      CREATE INDEX "idx_solvia_identity_org_membership_organization"
      ON "solvia_identity"."organization_membership" ("organization_id")
    `);

    await queryRunner.query(`
      CREATE TABLE "solvia_identity"."workspace_membership" (
        "id" uuid PRIMARY KEY,
        "account_id" uuid NOT NULL,
        "workspace_id" uuid NOT NULL,
        "status" varchar(16) NOT NULL DEFAULT 'ACTIVE',
        "version" integer NOT NULL DEFAULT 1,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "fk_solvia_identity_workspace_membership_account"
          FOREIGN KEY ("account_id") REFERENCES "solvia_identity"."account" ("id")
          ON DELETE RESTRICT,
        CONSTRAINT "fk_solvia_identity_workspace_membership_workspace"
          FOREIGN KEY ("workspace_id") REFERENCES "solvia_identity"."workspace" ("id")
          ON DELETE RESTRICT,
        CONSTRAINT "ck_solvia_identity_workspace_membership_status"
          CHECK ("status" IN ('ACTIVE', 'SUSPENDED', 'REVOKED')),
        CONSTRAINT "ck_solvia_identity_workspace_membership_version" CHECK ("version" > 0),
        CONSTRAINT "uq_solvia_identity_workspace_membership_account_workspace"
          UNIQUE ("account_id", "workspace_id")
      )
    `);
    await queryRunner.query(`
      CREATE INDEX "idx_solvia_identity_workspace_membership_workspace"
      ON "solvia_identity"."workspace_membership" ("workspace_id")
    `);
  }

  async down(): Promise<void> {
    throw new Error(
      'Identity and membership rows are durable account data; removal requires a reviewed data migration.',
    );
  }
}
