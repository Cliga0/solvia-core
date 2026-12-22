import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateMetadataEngine1710000000000 implements MigrationInterface {
  name = 'CreateMetadataEngine1710000000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('CREATE SCHEMA IF NOT EXISTS "solvia_metadata"');
    await queryRunner.query(`
      CREATE TABLE "solvia_metadata"."metadata_object" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "workspace_id" uuid NOT NULL,
        "universal_id" varchar(200),
        "name" varchar(63) NOT NULL,
        "label" varchar(120) NOT NULL,
        "description" text,
        "origin" varchar(16) NOT NULL,
        "version" integer NOT NULL DEFAULT 1,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "ck_solvia_metadata_object_origin"
          CHECK ("origin" IN ('system', 'custom')),
        CONSTRAINT "ck_solvia_metadata_object_system_universal_id"
          CHECK ("origin" <> 'system' OR "universal_id" IS NOT NULL),
        CONSTRAINT "ck_solvia_metadata_object_version"
          CHECK ("version" > 0),
        CONSTRAINT "uq_solvia_metadata_object_workspace_id_id"
          UNIQUE ("workspace_id", "id"),
        CONSTRAINT "uq_solvia_metadata_object_workspace_name"
          UNIQUE ("workspace_id", "name")
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX "uq_solvia_metadata_object_workspace_universal_id"
      ON "solvia_metadata"."metadata_object" ("workspace_id", "universal_id")
      WHERE "universal_id" IS NOT NULL
    `);
    await queryRunner.query(`
      CREATE TABLE "solvia_metadata"."metadata_field" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "workspace_id" uuid NOT NULL,
        "object_id" uuid NOT NULL,
        "universal_id" varchar(200),
        "name" varchar(63) NOT NULL,
        "label" varchar(120) NOT NULL,
        "data_type" varchar(16) NOT NULL,
        "description" text,
        "constraints" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "origin" varchar(16) NOT NULL,
        "version" integer NOT NULL DEFAULT 1,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "ck_solvia_metadata_field_data_type"
          CHECK ("data_type" IN ('TEXT', 'NUMBER', 'BOOLEAN', 'DATE', 'DATETIME', 'UUID', 'JSON', 'ENUM')),
        CONSTRAINT "ck_solvia_metadata_field_constraints_object"
          CHECK (jsonb_typeof("constraints") = 'object'),
        CONSTRAINT "ck_solvia_metadata_field_origin"
          CHECK ("origin" IN ('system', 'custom')),
        CONSTRAINT "ck_solvia_metadata_field_system_universal_id"
          CHECK ("origin" <> 'system' OR "universal_id" IS NOT NULL),
        CONSTRAINT "ck_solvia_metadata_field_version"
          CHECK ("version" > 0),
        CONSTRAINT "uq_solvia_metadata_field_workspace_id_id"
          UNIQUE ("workspace_id", "id"),
        CONSTRAINT "uq_solvia_metadata_field_workspace_object_name"
          UNIQUE ("workspace_id", "object_id", "name"),
        CONSTRAINT "fk_solvia_metadata_field_object_workspace"
          FOREIGN KEY ("workspace_id", "object_id")
          REFERENCES "solvia_metadata"."metadata_object" ("workspace_id", "id")
          ON DELETE CASCADE
      )
    `);
    await queryRunner.query(`
      CREATE INDEX "idx_solvia_metadata_field_workspace_object"
      ON "solvia_metadata"."metadata_field" ("workspace_id", "object_id", "name")
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX "uq_solvia_metadata_field_workspace_universal_id"
      ON "solvia_metadata"."metadata_field" ("workspace_id", "universal_id")
      WHERE "universal_id" IS NOT NULL
    `);
    await queryRunner.query(`
      CREATE TABLE "solvia_metadata"."metadata_relation" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "workspace_id" uuid NOT NULL,
        "source_object_id" uuid NOT NULL,
        "target_object_id" uuid NOT NULL,
        "universal_id" varchar(200),
        "source_name" varchar(63) NOT NULL,
        "target_name" varchar(63) NOT NULL,
        "cardinality" varchar(32) NOT NULL,
        "required" boolean NOT NULL DEFAULT false,
        "on_delete" varchar(16) NOT NULL DEFAULT 'RESTRICT',
        "origin" varchar(16) NOT NULL,
        "version" integer NOT NULL DEFAULT 1,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "ck_solvia_metadata_relation_cardinality"
          CHECK ("cardinality" IN ('ONE_TO_ONE', 'ONE_TO_MANY', 'MANY_TO_ONE', 'MANY_TO_MANY')),
        CONSTRAINT "ck_solvia_metadata_relation_on_delete"
          CHECK ("on_delete" IN ('RESTRICT', 'CASCADE', 'SET_NULL')),
        CONSTRAINT "ck_solvia_metadata_relation_required_delete"
          CHECK (NOT ("required" AND "on_delete" = 'SET_NULL')),
        CONSTRAINT "ck_solvia_metadata_relation_origin"
          CHECK ("origin" IN ('system', 'custom')),
        CONSTRAINT "ck_solvia_metadata_relation_system_universal_id"
          CHECK ("origin" <> 'system' OR "universal_id" IS NOT NULL),
        CONSTRAINT "ck_solvia_metadata_relation_version"
          CHECK ("version" > 0),
        CONSTRAINT "uq_solvia_metadata_relation_workspace_id_id"
          UNIQUE ("workspace_id", "id"),
        CONSTRAINT "uq_solvia_metadata_relation_source_name"
          UNIQUE ("workspace_id", "source_object_id", "source_name"),
        CONSTRAINT "uq_solvia_metadata_relation_target_name"
          UNIQUE ("workspace_id", "target_object_id", "target_name"),
        CONSTRAINT "fk_solvia_metadata_relation_source_workspace"
          FOREIGN KEY ("workspace_id", "source_object_id")
          REFERENCES "solvia_metadata"."metadata_object" ("workspace_id", "id")
          ON DELETE RESTRICT,
        CONSTRAINT "fk_solvia_metadata_relation_target_workspace"
          FOREIGN KEY ("workspace_id", "target_object_id")
          REFERENCES "solvia_metadata"."metadata_object" ("workspace_id", "id")
          ON DELETE RESTRICT
      )
    `);
    await queryRunner.query(`
      CREATE INDEX "idx_solvia_metadata_relation_workspace_source"
      ON "solvia_metadata"."metadata_relation" ("workspace_id", "source_object_id")
    `);
    await queryRunner.query(`
      CREATE INDEX "idx_solvia_metadata_relation_workspace_target"
      ON "solvia_metadata"."metadata_relation" ("workspace_id", "target_object_id")
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX "uq_solvia_metadata_relation_workspace_universal_id"
      ON "solvia_metadata"."metadata_relation" ("workspace_id", "universal_id")
      WHERE "universal_id" IS NOT NULL
    `);
  }

  async down(): Promise<void> {
    throw new Error(
      'Metadata tables contain user definitions; take a backup and remove them through a reviewed migration.',
    );
  }
}
