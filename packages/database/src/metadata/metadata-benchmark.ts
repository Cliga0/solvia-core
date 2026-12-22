import { randomUUID } from 'crypto';
import { config as loadDotEnv } from 'dotenv';
import { performance } from 'perf_hooks';
import { DataSource } from 'typeorm';

import { CreateMetadataEngine1710000000000 } from '../migrations/1710000000000-CreateMetadataEngine';
import { RemoveRedundantMetadataFieldIndex1710000001000 } from '../migrations/1710000001000-RemoveRedundantMetadataFieldIndex';
import {
  assertSafeMetadataTestDatabaseUrl,
  assertVerifiedMetadataTestConnection,
} from './metadata-test-database';
import {
  MetadataFieldEntity,
  MetadataObjectEntity,
  MetadataRelationEntity,
} from './metadata.entities';
import { PostgresMetadataRepository } from './postgres-metadata.repository';

type BenchmarkResult = {
  scenario: string;
  samples: number;
  p50Milliseconds: number;
  p95Milliseconds: number;
};

function percentile(sorted: number[], quantile: number): number {
  const index = Math.min(
    sorted.length - 1,
    Math.ceil(sorted.length * quantile) - 1,
  );

  return sorted[index];
}

async function measure(
  scenario: string,
  samples: number,
  operation: (index: number) => Promise<unknown>,
): Promise<BenchmarkResult> {
  const durations: number[] = [];

  for (let index = 0; index < samples; index += 1) {
    const start = performance.now();
    await operation(index);
    durations.push(performance.now() - start);
  }

  const sorted = durations.sort((left, right) => left - right);

  return {
    scenario,
    samples,
    p50Milliseconds: Number(percentile(sorted, 0.5).toFixed(3)),
    p95Milliseconds: Number(percentile(sorted, 0.95).toFixed(3)),
  };
}

async function run(): Promise<void> {
  loadDotEnv();

  const databaseUrl = process.env.METADATA_TEST_DATABASE_URL;

  if (!databaseUrl) {
    throw new Error(
      'Set METADATA_TEST_DATABASE_URL to run metadata benchmarks',
    );
  }

  assertSafeMetadataTestDatabaseUrl(databaseUrl, 'benchmark');

  const dataSource = new DataSource({
    type: 'postgres',
    url: databaseUrl,
    entities: [
      MetadataObjectEntity,
      MetadataFieldEntity,
      MetadataRelationEntity,
    ],
    migrations: [
      CreateMetadataEngine1710000000000,
      RemoveRedundantMetadataFieldIndex1710000001000,
    ],
    migrationsTableName: 'solvia_metadata_benchmark_migrations',
    synchronize: false,
  });
  const workspaceId = randomUUID();
  let repository: PostgresMetadataRepository | undefined;

  try {
    await dataSource.initialize();
    const rows = (await dataSource.query(
      `SELECT current_database() AS "databaseName",
        inet_server_addr()::text AS "serverAddress",
        inet_client_addr()::text AS "clientAddress"`,
    )) as Array<{
      databaseName: string;
      serverAddress: string | null;
      clientAddress: string | null;
    }>;
    assertVerifiedMetadataTestConnection(rows[0], 'benchmark');
    await dataSource.runMigrations({ transaction: 'all' });
    repository = new PostgresMetadataRepository(dataSource);

    const objects = [];

    for (let index = 0; index < 50; index += 1) {
      objects.push(
        await repository.createObject(
          { workspaceId },
          {
            name: `object_${index}`,
            label: `Object ${index}`,
            description: null,
            origin: 'custom',
            universalId: null,
            fields: Array.from({ length: 5 }, (_, fieldIndex) => ({
              name: `field_${fieldIndex}`,
              label: `Field ${fieldIndex}`,
              dataType: 'TEXT' as const,
              description: null,
              constraints: { required: false, unique: false },
              origin: 'custom' as const,
              universalId: null,
            })),
          },
        ),
      );
    }

    for (let index = 0; index < 25; index += 1) {
      await repository.createRelation({ workspaceId }, objects[index].id, {
        targetObjectId: objects[index + 25].id,
        sourceName: `relation_${index}`,
        targetName: `inverse_${index}`,
        cardinality: 'MANY_TO_ONE',
        required: false,
        onDelete: 'RESTRICT',
        origin: 'custom',
        universalId: null,
      });
    }

    const results: BenchmarkResult[] = [];
    const firstObject = objects[0];

    results.push(
      await measure('read one object with fields and relations', 40, async () =>
        repository?.getObject({ workspaceId }, firstObject.id),
      ),
    );
    results.push(
      await measure('read a 25-object page with children', 30, async () =>
        repository?.listObjects({ workspaceId }, { limit: 25 }),
      ),
    );
    results.push(
      await measure('read fields for one object', 40, async () =>
        repository?.listFields({ workspaceId }, firstObject.id),
      ),
    );
    results.push(
      await measure('read relations for one object', 40, async () =>
        repository?.listRelations({ workspaceId }, firstObject.id),
      ),
    );
    results.push(
      await measure(
        'repeat object read without an application cache',
        100,
        async () => repository?.getObject({ workspaceId }, firstObject.id),
      ),
    );
    results.push(
      await measure('create one field in a transaction', 20, async (index) =>
        repository?.createField({ workspaceId }, firstObject.id, {
          name: `benchmark_field_${index}`,
          label: `Benchmark field ${index}`,
          dataType: 'NUMBER',
          description: null,
          constraints: { required: false, unique: false },
          origin: 'custom',
          universalId: null,
        }),
      ),
    );

    process.stdout.write(
      JSON.stringify(
        {
          node: process.version,
          workspaceId,
          seed: { objects: 50, fieldsPerObject: 5, relations: 25 },
          results,
        },
        null,
        2,
      ) + '\n',
    );
  } finally {
    if (dataSource.isInitialized) {
      await dataSource
        .getRepository(MetadataRelationEntity)
        .delete({ workspaceId });
      await dataSource
        .getRepository(MetadataObjectEntity)
        .delete({ workspaceId });
      await dataSource.destroy();
    }
  }
}

void run().catch((error: unknown) => {
  process.stderr.write(
    `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
  );
  process.exitCode = 1;
});
