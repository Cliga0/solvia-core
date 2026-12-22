import { MigrationInterface, QueryRunner } from 'typeorm';

export class ProtectRecordMetadataReferences1710000003000 implements MigrationInterface {
  name = 'ProtectRecordMetadataReferences1710000003000';

  async up(queryRunner: QueryRunner): Promise<void> {
    const orphanedObjects = (await queryRunner.query(`
      SELECT count(*)::int AS "count"
      FROM "solvia_records"."record_schema_state" AS state
      LEFT JOIN "solvia_metadata"."metadata_object" AS object
        ON object."workspace_id" = state."workspace_id"
       AND object."id" = state."object_id"
      WHERE object."id" IS NULL
    `)) as Array<{ count: number | string }>;
    const orphanedRelations = (await queryRunner.query(`
      SELECT count(*)::int AS "count"
      FROM "solvia_records"."record_relation_schema_state" AS state
      LEFT JOIN "solvia_metadata"."metadata_relation" AS relation
        ON relation."workspace_id" = state."workspace_id"
       AND relation."id" = state."relation_id"
      WHERE relation."id" IS NULL
    `)) as Array<{ count: number | string }>;

    if (
      Number(orphanedObjects[0]?.count ?? 0) > 0 ||
      Number(orphanedRelations[0]?.count ?? 0) > 0
    ) {
      throw new Error(
        'Orphaned record schema state exists; inspect retained record tables and resolve it with a reviewed migration before adding metadata foreign keys.',
      );
    }

    await queryRunner.query(`
      ALTER TABLE "solvia_records"."record_schema_state"
      ADD CONSTRAINT "fk_solvia_record_schema_state_object_workspace"
      FOREIGN KEY ("workspace_id", "object_id")
      REFERENCES "solvia_metadata"."metadata_object" ("workspace_id", "id")
      ON DELETE RESTRICT
    `);
    await queryRunner.query(`
      ALTER TABLE "solvia_records"."record_relation_schema_state"
      ADD CONSTRAINT "fk_solvia_record_relation_state_relation_workspace"
      FOREIGN KEY ("workspace_id", "relation_id")
      REFERENCES "solvia_metadata"."metadata_relation" ("workspace_id", "id")
      ON DELETE RESTRICT
    `);
  }

  async down(): Promise<void> {
    throw new Error(
      'Record schema state protects persisted record data; constraint removal requires a reviewed migration.',
    );
  }
}
