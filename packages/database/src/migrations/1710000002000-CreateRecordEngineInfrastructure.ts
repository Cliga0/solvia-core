import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateRecordEngineInfrastructure1710000002000 implements MigrationInterface {
  name = 'CreateRecordEngineInfrastructure1710000002000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('CREATE SCHEMA IF NOT EXISTS "solvia_records"');
    await queryRunner.query(`
      CREATE TABLE "solvia_records"."record_schema_state" (
        "workspace_id" uuid NOT NULL,
        "object_id" uuid NOT NULL,
        "table_name" varchar(63) NOT NULL,
        "fingerprint" char(64) NOT NULL,
        "fields" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY ("workspace_id", "object_id"),
        UNIQUE ("table_name")
      )
    `);
    await queryRunner.query(`
      CREATE TABLE "solvia_records"."record_relation_schema_state" (
        "workspace_id" uuid NOT NULL,
        "relation_id" uuid NOT NULL,
        "table_name" varchar(63) NOT NULL,
        "fingerprint" char(64) NOT NULL,
        "source_object_id" uuid NOT NULL,
        "target_object_id" uuid NOT NULL,
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY ("workspace_id", "relation_id"),
        UNIQUE ("table_name")
      )
    `);
    await queryRunner.query(`
      CREATE TABLE "solvia_records"."record_outbox" (
        "id" uuid PRIMARY KEY,
        "workspace_id" uuid NOT NULL,
        "object_id" uuid NOT NULL,
        "record_id" uuid NOT NULL,
        "actor_id" varchar(200),
        "operation" varchar(24) NOT NULL,
        "record_version" integer NOT NULL,
        "occurred_at" timestamptz NOT NULL,
        "snapshot" jsonb NOT NULL,
        "dispatched_at" timestamptz,
        "attempt_count" integer NOT NULL DEFAULT 0,
        CONSTRAINT "ck_solvia_record_outbox_operation"
          CHECK ("operation" IN ('created', 'updated', 'soft-deleted', 'hard-deleted')),
        CONSTRAINT "ck_solvia_record_outbox_version"
          CHECK ("record_version" > 0)
      )
    `);
    await queryRunner.query(`
      CREATE INDEX "idx_solvia_record_outbox_pending"
      ON "solvia_records"."record_outbox" ("occurred_at", "id")
      WHERE "dispatched_at" IS NULL
    `);
    await queryRunner.query(`
      CREATE TABLE "solvia_records"."record_audit" (
        "id" uuid PRIMARY KEY,
        "workspace_id" uuid NOT NULL,
        "object_id" uuid NOT NULL,
        "record_id" uuid NOT NULL,
        "actor_id" varchar(200),
        "operation" varchar(24) NOT NULL,
        "record_version" integer NOT NULL,
        "occurred_at" timestamptz NOT NULL
      )
    `);
    await queryRunner.query(`
      CREATE INDEX "idx_solvia_record_audit_record"
      ON "solvia_records"."record_audit" ("workspace_id", "object_id", "record_id", "occurred_at")
    `);
  }

  async down(): Promise<void> {
    throw new Error(
      'Record schema and audit data may contain user data; use a reviewed backup and migration before removal.',
    );
  }
}
