import { MigrationInterface, QueryRunner } from 'typeorm';

export class RemoveRedundantMetadataFieldIndex1710000001000 implements MigrationInterface {
  name = 'RemoveRedundantMetadataFieldIndex1710000001000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'DROP INDEX IF EXISTS "solvia_metadata"."idx_solvia_metadata_field_workspace_object"',
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_solvia_metadata_field_workspace_object"
      ON "solvia_metadata"."metadata_field" ("workspace_id", "object_id", "name")
    `);
  }
}
