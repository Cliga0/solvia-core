import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateAuthorizationEngine1710000006000 implements MigrationInterface {
  name = 'CreateAuthorizationEngine1710000006000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'CREATE SCHEMA IF NOT EXISTS "solvia_authorization"',
    );
    await queryRunner.query(`
      CREATE TABLE "solvia_authorization"."authorization_role" (
        "id" uuid PRIMARY KEY,
        "scope_type" varchar(16) NOT NULL,
        "organization_id" uuid,
        "workspace_id" uuid,
        "scope_key" varchar(160) GENERATED ALWAYS AS (
          CASE
            WHEN "scope_type" = 'PLATFORM' THEN 'PLATFORM'
            WHEN "scope_type" = 'ORGANIZATION' THEN 'ORGANIZATION:' || "organization_id"::text
            ELSE 'WORKSPACE:' || COALESCE("organization_id"::text, '') || ':' || "workspace_id"::text
          END
        ) STORED,
        "name" varchar(120) NOT NULL,
        "status" varchar(16) NOT NULL DEFAULT 'ACTIVE',
        "version" integer NOT NULL DEFAULT 1,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "ck_solvia_authorization_role_scope" CHECK (
          ("scope_type" = 'PLATFORM' AND "organization_id" IS NULL AND "workspace_id" IS NULL)
          OR ("scope_type" = 'ORGANIZATION' AND "organization_id" IS NOT NULL AND "workspace_id" IS NULL)
          OR ("scope_type" = 'WORKSPACE' AND "organization_id" IS NOT NULL AND "workspace_id" IS NOT NULL)
        ),
        CONSTRAINT "ck_solvia_authorization_role_status" CHECK ("status" IN ('ACTIVE', 'DISABLED')),
        CONSTRAINT "ck_solvia_authorization_role_name" CHECK (length(btrim("name")) BETWEEN 1 AND 120 AND "name" = btrim("name")),
        CONSTRAINT "ck_solvia_authorization_role_version" CHECK ("version" > 0),
        CONSTRAINT "fk_solvia_authorization_role_organization" FOREIGN KEY ("organization_id")
          REFERENCES "solvia_identity"."organization" ("id") ON DELETE RESTRICT,
        CONSTRAINT "fk_solvia_authorization_role_workspace" FOREIGN KEY ("organization_id", "workspace_id")
          REFERENCES "solvia_identity"."workspace" ("organization_id", "id") ON DELETE RESTRICT,
        CONSTRAINT "uq_solvia_authorization_role_id_scope" UNIQUE ("id", "scope_type", "organization_id", "workspace_id"),
        CONSTRAINT "uq_solvia_authorization_role_id_scope_key" UNIQUE ("id", "scope_key")
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX "uq_solvia_authorization_role_workspace_name"
      ON "solvia_authorization"."authorization_role" ("workspace_id", "name")
      WHERE "scope_type" = 'WORKSPACE'
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX "uq_solvia_authorization_role_organization_name"
      ON "solvia_authorization"."authorization_role" ("organization_id", "name")
      WHERE "scope_type" = 'ORGANIZATION'
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX "uq_solvia_authorization_role_platform_name"
      ON "solvia_authorization"."authorization_role" ("name")
      WHERE "scope_type" = 'PLATFORM'
    `);

    await queryRunner.query(`
      CREATE TABLE "solvia_authorization"."authorization_role_permission" (
        "id" uuid PRIMARY KEY,
        "role_id" uuid NOT NULL,
        "action" varchar(128) NOT NULL,
        "resource_type" varchar(128) NOT NULL,
        "effect" varchar(8) NOT NULL,
        "condition" jsonb,
        "constraints" jsonb NOT NULL DEFAULT '[]'::jsonb,
        CONSTRAINT "fk_solvia_authorization_role_permission_role" FOREIGN KEY ("role_id")
          REFERENCES "solvia_authorization"."authorization_role" ("id") ON DELETE CASCADE,
        CONSTRAINT "ck_solvia_authorization_role_permission_effect" CHECK ("effect" IN ('ALLOW', 'DENY')),
        CONSTRAINT "ck_solvia_authorization_role_permission_action" CHECK ("action" ~ '^[A-Za-z][A-Za-z0-9_.:-]*$' AND "action" <> '*'),
        CONSTRAINT "ck_solvia_authorization_role_permission_resource" CHECK ("resource_type" ~ '^[A-Za-z][A-Za-z0-9_.:-]*$' AND "resource_type" <> '*'),
        CONSTRAINT "ck_solvia_authorization_role_permission_constraints" CHECK (jsonb_typeof("constraints") = 'array')
      )
    `);

    await queryRunner.query(`
      CREATE TABLE "solvia_authorization"."authorization_role_assignment" (
        "id" uuid PRIMARY KEY,
        "subject_type" varchar(16) NOT NULL,
        "subject_id" uuid NOT NULL,
        "account_id" uuid,
        "role_id" uuid NOT NULL,
        "scope_type" varchar(16) NOT NULL,
        "organization_id" uuid,
        "workspace_id" uuid,
        "scope_key" varchar(160) GENERATED ALWAYS AS (
          CASE
            WHEN "scope_type" = 'PLATFORM' THEN 'PLATFORM'
            WHEN "scope_type" = 'ORGANIZATION' THEN 'ORGANIZATION:' || "organization_id"::text
            ELSE 'WORKSPACE:' || COALESCE("organization_id"::text, '') || ':' || "workspace_id"::text
          END
        ) STORED,
        "status" varchar(16) NOT NULL DEFAULT 'ACTIVE',
        "valid_from" timestamptz,
        "valid_until" timestamptz,
        "version" integer NOT NULL DEFAULT 1,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "ck_solvia_authorization_assignment_scope" CHECK (
          ("scope_type" = 'PLATFORM' AND "organization_id" IS NULL AND "workspace_id" IS NULL)
          OR ("scope_type" = 'ORGANIZATION' AND "organization_id" IS NOT NULL AND "workspace_id" IS NULL)
          OR ("scope_type" = 'WORKSPACE' AND "organization_id" IS NOT NULL AND "workspace_id" IS NOT NULL)
        ),
        CONSTRAINT "ck_solvia_authorization_assignment_subject" CHECK (
          ("subject_type" = 'HUMAN' AND "account_id" = "subject_id")
          OR ("subject_type" IN ('SERVICE', 'AGENT', 'SYSTEM') AND "account_id" IS NULL)
        ),
        CONSTRAINT "ck_solvia_authorization_assignment_status" CHECK ("status" IN ('ACTIVE', 'REVOKED', 'SUSPENDED')),
        CONSTRAINT "ck_solvia_authorization_assignment_validity" CHECK ("valid_until" IS NULL OR "valid_from" IS NULL OR "valid_until" > "valid_from"),
        CONSTRAINT "ck_solvia_authorization_assignment_version" CHECK ("version" > 0),
        CONSTRAINT "fk_solvia_authorization_assignment_account" FOREIGN KEY ("account_id")
          REFERENCES "solvia_identity"."account" ("id") ON DELETE RESTRICT,
        CONSTRAINT "fk_solvia_authorization_assignment_workspace" FOREIGN KEY ("organization_id", "workspace_id")
          REFERENCES "solvia_identity"."workspace" ("organization_id", "id") ON DELETE RESTRICT,
        CONSTRAINT "fk_solvia_authorization_assignment_organization" FOREIGN KEY ("organization_id")
          REFERENCES "solvia_identity"."organization" ("id") ON DELETE RESTRICT,
        CONSTRAINT "fk_solvia_authorization_assignment_role_scope" FOREIGN KEY ("role_id", "scope_key")
          REFERENCES "solvia_authorization"."authorization_role" ("id", "scope_key") ON DELETE RESTRICT
      )
    `);
    await queryRunner.query(`
      CREATE INDEX "idx_solvia_authorization_assignment_subject_scope"
      ON "solvia_authorization"."authorization_role_assignment"
        ("subject_type", "subject_id", "scope_type", "organization_id", "workspace_id", "status")
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX "uq_solvia_authorization_assignment_workspace"
      ON "solvia_authorization"."authorization_role_assignment" ("subject_type", "subject_id", "role_id", "workspace_id")
      WHERE "scope_type" = 'WORKSPACE' AND "status" = 'ACTIVE'
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX "uq_solvia_authorization_assignment_organization"
      ON "solvia_authorization"."authorization_role_assignment" ("subject_type", "subject_id", "role_id", "organization_id")
      WHERE "scope_type" = 'ORGANIZATION' AND "status" = 'ACTIVE'
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX "uq_solvia_authorization_assignment_platform"
      ON "solvia_authorization"."authorization_role_assignment" ("subject_type", "subject_id", "role_id")
      WHERE "scope_type" = 'PLATFORM' AND "status" = 'ACTIVE'
    `);

    await queryRunner.query(`
      CREATE TABLE "solvia_authorization"."authorization_policy" (
        "id" uuid PRIMARY KEY,
        "scope_type" varchar(16) NOT NULL,
        "organization_id" uuid,
        "workspace_id" uuid,
        "status" varchar(16) NOT NULL DEFAULT 'DRAFT',
        "revision" integer NOT NULL DEFAULT 1,
        "valid_from" timestamptz,
        "valid_until" timestamptz,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "ck_solvia_authorization_policy_scope" CHECK (
          ("scope_type" = 'PLATFORM' AND "organization_id" IS NULL AND "workspace_id" IS NULL)
          OR ("scope_type" = 'ORGANIZATION' AND "organization_id" IS NOT NULL AND "workspace_id" IS NULL)
          OR ("scope_type" = 'WORKSPACE' AND "organization_id" IS NOT NULL AND "workspace_id" IS NOT NULL)
        ),
        CONSTRAINT "ck_solvia_authorization_policy_status" CHECK ("status" IN ('DRAFT', 'ACTIVE', 'DISABLED')),
        CONSTRAINT "ck_solvia_authorization_policy_revision" CHECK ("revision" > 0),
        CONSTRAINT "ck_solvia_authorization_policy_validity" CHECK ("valid_until" IS NULL OR "valid_from" IS NULL OR "valid_until" > "valid_from"),
        CONSTRAINT "fk_solvia_authorization_policy_workspace" FOREIGN KEY ("organization_id", "workspace_id")
          REFERENCES "solvia_identity"."workspace" ("organization_id", "id") ON DELETE RESTRICT,
        CONSTRAINT "fk_solvia_authorization_policy_organization" FOREIGN KEY ("organization_id")
          REFERENCES "solvia_identity"."organization" ("id") ON DELETE RESTRICT,
        CONSTRAINT "uq_solvia_authorization_policy_id_scope" UNIQUE ("id", "scope_type", "organization_id", "workspace_id")
      )
    `);
    await queryRunner.query(`
      CREATE INDEX "idx_solvia_authorization_policy_scope_status"
      ON "solvia_authorization"."authorization_policy" ("scope_type", "organization_id", "workspace_id", "status")
    `);
    await queryRunner.query(`
      CREATE TABLE "solvia_authorization"."authorization_policy_rule" (
        "id" uuid PRIMARY KEY,
        "policy_id" uuid NOT NULL,
        "action" varchar(128) NOT NULL,
        "resource_type" varchar(128) NOT NULL,
        "effect" varchar(8) NOT NULL,
        "relationship_type" varchar(24),
        "condition" jsonb,
        "constraints" jsonb NOT NULL DEFAULT '[]'::jsonb,
        CONSTRAINT "fk_solvia_authorization_policy_rule_policy" FOREIGN KEY ("policy_id")
          REFERENCES "solvia_authorization"."authorization_policy" ("id") ON DELETE CASCADE,
        CONSTRAINT "ck_solvia_authorization_policy_rule_effect" CHECK ("effect" IN ('ALLOW', 'DENY')),
        CONSTRAINT "ck_solvia_authorization_policy_rule_action" CHECK ("action" ~ '^[A-Za-z][A-Za-z0-9_.:-]*$' AND "action" <> '*'),
        CONSTRAINT "ck_solvia_authorization_policy_rule_resource" CHECK ("resource_type" ~ '^[A-Za-z][A-Za-z0-9_.:-]*$' AND "resource_type" <> '*'),
        CONSTRAINT "ck_solvia_authorization_policy_rule_relationship" CHECK ("relationship_type" IS NULL OR "relationship_type" IN ('MEMBER_OF', 'OWNS', 'SHARED_WITH', 'DELEGATED_TO')),
        CONSTRAINT "ck_solvia_authorization_policy_rule_constraints" CHECK (jsonb_typeof("constraints") = 'array')
      )
    `);

    await queryRunner.query(`
      CREATE TABLE "solvia_authorization"."authorization_relationship" (
        "id" uuid PRIMARY KEY,
        "relationship_type" varchar(24) NOT NULL,
        "subject_type" varchar(16) NOT NULL,
        "subject_id" uuid NOT NULL,
        "account_id" uuid,
        "resource_type" varchar(128) NOT NULL,
        "resource_id" uuid NOT NULL,
        "scope_type" varchar(16) NOT NULL,
        "organization_id" uuid,
        "workspace_id" uuid,
        "status" varchar(16) NOT NULL DEFAULT 'ACTIVE',
        "valid_from" timestamptz,
        "valid_until" timestamptz,
        "version" integer NOT NULL DEFAULT 1,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "ck_solvia_authorization_relationship_type" CHECK ("relationship_type" IN ('MEMBER_OF', 'OWNS', 'SHARED_WITH', 'DELEGATED_TO')),
        CONSTRAINT "ck_solvia_authorization_relationship_scope" CHECK (
          ("scope_type" = 'PLATFORM' AND "organization_id" IS NULL AND "workspace_id" IS NULL)
          OR ("scope_type" = 'ORGANIZATION' AND "organization_id" IS NOT NULL AND "workspace_id" IS NULL)
          OR ("scope_type" = 'WORKSPACE' AND "organization_id" IS NOT NULL AND "workspace_id" IS NOT NULL)
        ),
        CONSTRAINT "ck_solvia_authorization_relationship_subject" CHECK (
          ("subject_type" = 'HUMAN' AND "account_id" = "subject_id")
          OR ("subject_type" IN ('SERVICE', 'AGENT', 'SYSTEM') AND "account_id" IS NULL)
        ),
        CONSTRAINT "ck_solvia_authorization_relationship_status" CHECK ("status" IN ('ACTIVE', 'REVOKED')),
        CONSTRAINT "ck_solvia_authorization_relationship_validity" CHECK ("valid_until" IS NULL OR "valid_from" IS NULL OR "valid_until" > "valid_from"),
        CONSTRAINT "ck_solvia_authorization_relationship_version" CHECK ("version" > 0),
        CONSTRAINT "fk_solvia_authorization_relationship_account" FOREIGN KEY ("account_id")
          REFERENCES "solvia_identity"."account" ("id") ON DELETE RESTRICT,
        CONSTRAINT "fk_solvia_authorization_relationship_workspace" FOREIGN KEY ("organization_id", "workspace_id")
          REFERENCES "solvia_identity"."workspace" ("organization_id", "id") ON DELETE RESTRICT,
        CONSTRAINT "fk_solvia_authorization_relationship_organization" FOREIGN KEY ("organization_id")
          REFERENCES "solvia_identity"."organization" ("id") ON DELETE RESTRICT
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX "uq_solvia_authorization_relationship_active"
      ON "solvia_authorization"."authorization_relationship"
        ("relationship_type", "subject_type", "subject_id", "resource_type", "resource_id", "scope_type", "organization_id", "workspace_id")
      WHERE "status" = 'ACTIVE'
    `);
    await queryRunner.query(`
      CREATE INDEX "idx_solvia_authorization_relationship_lookup"
      ON "solvia_authorization"."authorization_relationship"
        ("subject_type", "subject_id", "resource_type", "resource_id", "status")
    `);

    await queryRunner.query(`
      CREATE TABLE "solvia_authorization"."authorization_scope_revision" (
        "scope_key" varchar(160) PRIMARY KEY,
        "scope_type" varchar(16) NOT NULL,
        "organization_id" uuid,
        "workspace_id" uuid,
        "revision" integer NOT NULL DEFAULT 1,
        CONSTRAINT "ck_solvia_authorization_revision_scope" CHECK (
          ("scope_type" = 'PLATFORM' AND "organization_id" IS NULL AND "workspace_id" IS NULL)
          OR ("scope_type" = 'ORGANIZATION' AND "organization_id" IS NOT NULL AND "workspace_id" IS NULL)
          OR ("scope_type" = 'WORKSPACE' AND "organization_id" IS NOT NULL AND "workspace_id" IS NOT NULL)
        ),
        CONSTRAINT "ck_solvia_authorization_revision_value" CHECK ("revision" > 0),
        CONSTRAINT "fk_solvia_authorization_revision_workspace" FOREIGN KEY ("organization_id", "workspace_id")
          REFERENCES "solvia_identity"."workspace" ("organization_id", "id") ON DELETE RESTRICT,
        CONSTRAINT "fk_solvia_authorization_revision_organization" FOREIGN KEY ("organization_id")
          REFERENCES "solvia_identity"."organization" ("id") ON DELETE RESTRICT
      )
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const rows = (await queryRunner.query(`
      SELECT
        (SELECT count(*) FROM "solvia_authorization"."authorization_role") +
        (SELECT count(*) FROM "solvia_authorization"."authorization_role_permission") +
        (SELECT count(*) FROM "solvia_authorization"."authorization_role_assignment") +
        (SELECT count(*) FROM "solvia_authorization"."authorization_policy") +
        (SELECT count(*) FROM "solvia_authorization"."authorization_policy_rule") +
        (SELECT count(*) FROM "solvia_authorization"."authorization_relationship") +
        (SELECT count(*) FROM "solvia_authorization"."authorization_scope_revision") AS "row_count"
    `)) as Array<{ row_count: number | string }>;
    if (Number(rows[0]?.row_count ?? 0) > 0) {
      throw new Error(
        'Authorization configuration exists; rollback requires a reviewed data migration.',
      );
    }
    await queryRunner.query('DROP SCHEMA "solvia_authorization"');
  }
}
