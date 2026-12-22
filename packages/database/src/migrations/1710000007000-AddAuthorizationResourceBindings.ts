import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddAuthorizationResourceBindings1710000007000 implements MigrationInterface {
  name = 'AddAuthorizationResourceBindings1710000007000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "solvia_authorization"."authorization_role_permission"
      ADD COLUMN "resource_id" uuid
    `);
    await queryRunner.query(`
      ALTER TABLE "solvia_authorization"."authorization_policy_rule"
      ADD COLUMN "resource_id" uuid
    `);
    await queryRunner.query(`
      CREATE INDEX "idx_solvia_authorization_role_permission_resource"
      ON "solvia_authorization"."authorization_role_permission"
        ("role_id", "action", "resource_type", "resource_id")
    `);
    await queryRunner.query(`
      CREATE INDEX "idx_solvia_authorization_policy_rule_resource"
      ON "solvia_authorization"."authorization_policy_rule"
        ("policy_id", "action", "resource_type", "resource_id")
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const rows = (await queryRunner.query(`
      SELECT
        EXISTS (
          SELECT 1 FROM "solvia_authorization"."authorization_role_permission"
          WHERE "resource_id" IS NOT NULL
        ) AS "role_bindings_exist",
        EXISTS (
          SELECT 1 FROM "solvia_authorization"."authorization_policy_rule"
          WHERE "resource_id" IS NOT NULL
        ) AS "policy_bindings_exist"
    `)) as Array<{
      role_bindings_exist: boolean;
      policy_bindings_exist: boolean;
    }>;

    if (rows[0]?.role_bindings_exist || rows[0]?.policy_bindings_exist) {
      throw new Error(
        'Resource-bound authorization rules exist; rollback requires a reviewed data migration.',
      );
    }

    await queryRunner.query(
      'DROP INDEX "solvia_authorization"."idx_solvia_authorization_policy_rule_resource"',
    );
    await queryRunner.query(
      'DROP INDEX "solvia_authorization"."idx_solvia_authorization_role_permission_resource"',
    );
    await queryRunner.query(`
      ALTER TABLE "solvia_authorization"."authorization_policy_rule"
      DROP COLUMN "resource_id"
    `);
    await queryRunner.query(`
      ALTER TABLE "solvia_authorization"."authorization_role_permission"
      DROP COLUMN "resource_id"
    `);
  }
}
