import { MigrationInterface, QueryRunner } from 'typeorm';

export class BoundAuthenticationRateLimitStorage1710000008000 implements MigrationInterface {
  name = 'BoundAuthenticationRateLimitStorage1710000008000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "solvia_auth"."authentication_rate_limit"
      ADD COLUMN "bucket_kind" varchar(16) NOT NULL DEFAULT 'LEGACY',
      ADD CONSTRAINT "ck_solvia_auth_rate_limit_bucket_kind"
        CHECK ("bucket_kind" IN ('SOURCE', 'IDENTIFIER', 'LEGACY'))
    `);
    await queryRunner.query(`
      CREATE TABLE "solvia_auth"."authentication_rate_limit_capacity" (
        "bucket_kind" varchar(16) PRIMARY KEY,
        "bucket_count" integer NOT NULL,
        "maximum_buckets" integer NOT NULL,
        CONSTRAINT "ck_solvia_auth_rate_limit_capacity_kind"
          CHECK ("bucket_kind" IN ('SOURCE', 'IDENTIFIER', 'LEGACY')),
        CONSTRAINT "ck_solvia_auth_rate_limit_capacity_count"
          CHECK ("bucket_count" >= 0 AND "maximum_buckets" > 0
            AND "bucket_count" <= "maximum_buckets")
      )
    `);
    await queryRunner.query(`
      INSERT INTO "solvia_auth"."authentication_rate_limit_capacity"
        ("bucket_kind", "bucket_count", "maximum_buckets")
      VALUES ('SOURCE', 0, 25000), ('IDENTIFIER', 0, 75000)
    `);
    await queryRunner.query(`
      INSERT INTO "solvia_auth"."authentication_rate_limit_capacity"
        ("bucket_kind", "bucket_count", "maximum_buckets")
      SELECT 'LEGACY', count(*)::integer,
        GREATEST(100000, count(*)::integer)
      FROM "solvia_auth"."authentication_rate_limit"
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'DROP TABLE "solvia_auth"."authentication_rate_limit_capacity"',
    );
    await queryRunner.query(`
      ALTER TABLE "solvia_auth"."authentication_rate_limit"
      DROP CONSTRAINT "ck_solvia_auth_rate_limit_bucket_kind",
      DROP COLUMN "bucket_kind"
    `);
  }
}
