import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';

import { MetadataEngineError } from '@solvia/metadata-engine';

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

const testDatabaseUrl = process.env.METADATA_TEST_DATABASE_URL;
const describeIfPostgres = testDatabaseUrl ? describe : describe.skip;

describeIfPostgres('PostgresMetadataRepository integration', () => {
  let dataSource: DataSource;
  let repository: PostgresMetadataRepository;
  let workspaceId = '';

  beforeAll(async () => {
    if (!testDatabaseUrl) {
      return;
    }

    assertSafeMetadataTestDatabaseUrl(testDatabaseUrl, 'integration');
    workspaceId = randomUUID();

    dataSource = new DataSource({
      type: 'postgres',
      url: testDatabaseUrl,
      entities: [
        MetadataObjectEntity,
        MetadataFieldEntity,
        MetadataRelationEntity,
      ],
      migrations: [
        CreateMetadataEngine1710000000000,
        RemoveRedundantMetadataFieldIndex1710000001000,
      ],
      migrationsTableName: 'solvia_metadata_integration_migrations',
      synchronize: false,
    });
    await dataSource.initialize();
    try {
      const rows = (await dataSource.query(
        `SELECT current_database() AS "databaseName",
          inet_server_addr()::text AS "serverAddress",
          inet_client_addr()::text AS "clientAddress"`,
      )) as Array<{
        databaseName: string;
        serverAddress: string | null;
        clientAddress: string | null;
      }>;
      assertVerifiedMetadataTestConnection(rows[0]);
      await dataSource.runMigrations({ transaction: 'all' });
    } catch (error) {
      await dataSource.destroy();
      throw error;
    }
    repository = new PostgresMetadataRepository(dataSource);
  });

  afterAll(async () => {
    if (dataSource?.isInitialized) {
      try {
        if (workspaceId) {
          await dataSource
            .getRepository(MetadataRelationEntity)
            .delete({ workspaceId });
          await dataSource
            .getRepository(MetadataObjectEntity)
            .delete({ workspaceId });
        }
      } finally {
        await dataSource.destroy();
      }
    }
  });

  it('persists an object and its initial fields atomically', async () => {
    const created = await repository.createObject(
      { workspaceId },
      {
        name: 'product',
        label: 'Product',
        description: null,
        origin: 'custom',
        universalId: null,
        fields: [
          {
            name: 'sku',
            label: 'SKU',
            dataType: 'TEXT',
            description: null,
            constraints: { required: true, unique: true },
            origin: 'custom',
            universalId: null,
          },
        ],
      },
    );

    expect(created.fields).toHaveLength(1);
    expect(created.fields[0].objectId).toBe(created.id);
    expect(
      await repository.getObject({ workspaceId }, created.id),
    ).toMatchObject({
      name: 'product',
      fields: [{ name: 'sku', dataType: 'TEXT' }],
    });
  });

  it('removes the duplicate field lookup index while retaining its unique index', async () => {
    const indexes = (await dataSource.query(
      `SELECT indexname
       FROM pg_indexes
       WHERE schemaname = 'solvia_metadata'
         AND tablename = 'metadata_field'
         AND indexname IN (
           'idx_solvia_metadata_field_workspace_object',
           'uq_solvia_metadata_field_workspace_object_name'
         )`,
    )) as Array<{ indexname: string }>;

    expect(indexes.map(({ indexname }) => indexname)).toEqual([
      'uq_solvia_metadata_field_workspace_object_name',
    ]);
  });

  it('rolls back an object if an initial field violates a unique constraint', async () => {
    const name = `rollback_${randomUUID().replace(/-/g, '').slice(0, 18)}`;

    await expect(
      repository.createObject(
        { workspaceId },
        {
          name,
          label: 'Rollback',
          description: null,
          origin: 'custom',
          universalId: null,
          fields: [
            {
              name: 'same_name',
              label: 'One',
              dataType: 'TEXT',
              description: null,
              constraints: { required: false, unique: false },
              origin: 'custom',
              universalId: null,
            },
            {
              name: 'same_name',
              label: 'Two',
              dataType: 'TEXT',
              description: null,
              constraints: { required: false, unique: false },
              origin: 'custom',
              universalId: null,
            },
          ],
        },
      ),
    ).rejects.toMatchObject({ code: 'NAME_CONFLICT' });

    expect(
      await dataSource.getRepository(MetadataObjectEntity).countBy({
        workspaceId,
        name,
      }),
    ).toBe(0);
  });

  it('allows only one concurrent create for a workspace object name', async () => {
    const name = `race_${randomUUID().replace(/-/g, '').slice(0, 18)}`;
    const input = {
      name,
      label: 'Race',
      description: null,
      origin: 'custom' as const,
      universalId: null,
      fields: [],
    };
    const results = await Promise.allSettled([
      repository.createObject({ workspaceId }, input),
      repository.createObject({ workspaceId }, input),
    ]);

    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    expect(
      results.filter((result) => result.status === 'rejected'),
    ).toHaveLength(1);
  });

  it('enforces workspace isolation on cross-object relations', async () => {
    const source = await repository.createObject(
      { workspaceId },
      {
        name: 'source',
        label: 'Source',
        description: null,
        origin: 'custom',
        universalId: null,
        fields: [],
      },
    );
    const otherWorkspaceId = randomUUID();
    const target = await repository.createObject(
      { workspaceId: otherWorkspaceId },
      {
        name: 'target',
        label: 'Target',
        description: null,
        origin: 'custom',
        universalId: null,
        fields: [],
      },
    );

    await expect(
      repository.createRelation({ workspaceId }, source.id, {
        targetObjectId: target.id,
        sourceName: 'target',
        targetName: 'sources',
        cardinality: 'MANY_TO_ONE',
        required: false,
        onDelete: 'RESTRICT',
        origin: 'custom',
        universalId: null,
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    await dataSource
      .getRepository(MetadataRelationEntity)
      .delete({ workspaceId: otherWorkspaceId });
    await dataSource
      .getRepository(MetadataObjectEntity)
      .delete({ workspaceId: otherWorkspaceId });
  });

  it('scopes UUID lookups and child writes to the owning workspace', async () => {
    const otherWorkspaceId = randomUUID();
    const ownObject = await repository.createObject(
      { workspaceId },
      {
        name: `own_${randomUUID().replace(/-/g, '').slice(0, 10)}`,
        label: 'Own object',
        description: null,
        origin: 'custom',
        universalId: null,
        fields: [],
      },
    );
    const foreignObject = await repository.createObject(
      { workspaceId: otherWorkspaceId },
      {
        name: 'foreign_object',
        label: 'Foreign object',
        description: null,
        origin: 'custom',
        universalId: null,
        fields: [
          {
            name: 'foreign_field',
            label: 'Foreign field',
            dataType: 'TEXT',
            description: null,
            constraints: { required: false, unique: false },
            origin: 'custom',
            universalId: null,
          },
        ],
      },
    );
    const foreignField = foreignObject.fields[0];
    const foreignTarget = await repository.createObject(
      { workspaceId: otherWorkspaceId },
      {
        name: 'foreign_target',
        label: 'Foreign target',
        description: null,
        origin: 'custom',
        universalId: null,
        fields: [],
      },
    );
    const foreignRelation = await repository.createRelation(
      { workspaceId: otherWorkspaceId },
      foreignObject.id,
      {
        targetObjectId: foreignTarget.id,
        sourceName: 'target',
        targetName: 'source',
        cardinality: 'MANY_TO_ONE',
        required: false,
        onDelete: 'RESTRICT',
        origin: 'custom',
        universalId: null,
      },
    );

    expect(await repository.getObject({ workspaceId }, foreignObject.id)).toBe(
      null,
    );
    expect(
      await repository.getField({ workspaceId }, ownObject.id, foreignField.id),
    ).toBeNull();
    await expect(
      repository.listFields({ workspaceId }, foreignObject.id),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      repository.createField({ workspaceId }, foreignObject.id, {
        name: 'injected_field',
        label: 'Injected field',
        dataType: 'TEXT',
        description: null,
        constraints: { required: false, unique: false },
        origin: 'custom',
        universalId: null,
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      repository.updateField(
        { workspaceId },
        ownObject.id,
        foreignField.id,
        1,
        { label: 'Changed' },
      ),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    expect(
      await repository.getRelation(
        { workspaceId },
        foreignObject.id,
        foreignRelation.id,
      ),
    ).toBeNull();
    await expect(
      repository.updateRelation(
        { workspaceId },
        foreignObject.id,
        foreignRelation.id,
        1,
        { required: true },
      ),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      repository.deleteRelation(
        { workspaceId },
        foreignObject.id,
        foreignRelation.id,
        1,
      ),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      repository.deleteField({ workspaceId }, ownObject.id, foreignField.id, 1),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    await expect(
      dataSource.query(
        `INSERT INTO solvia_metadata.metadata_field
           (workspace_id, object_id, name, label, data_type, constraints, origin, version)
         VALUES ($1, $2, 'cross_workspace', 'Cross workspace', 'TEXT', '{}'::jsonb, 'custom', 1)`,
        [workspaceId, foreignObject.id],
      ),
    ).rejects.toMatchObject({ driverError: { code: '23503' } });
    await expect(
      dataSource.query(
        `INSERT INTO solvia_metadata.metadata_relation
           (workspace_id, source_object_id, target_object_id, source_name, target_name, cardinality, origin, version)
         VALUES ($1, $2, $3, 'foreign_target', 'own_source', 'MANY_TO_ONE', 'custom', 1)`,
        [workspaceId, ownObject.id, foreignTarget.id],
      ),
    ).rejects.toMatchObject({ driverError: { code: '23503' } });

    expect(
      await repository.getObject(
        { workspaceId: otherWorkspaceId },
        foreignObject.id,
      ),
    ).not.toBeNull();

    await dataSource
      .getRepository(MetadataRelationEntity)
      .delete({ workspaceId: otherWorkspaceId });
    await dataSource
      .getRepository(MetadataObjectEntity)
      .delete({ workspaceId: otherWorkspaceId });
  });

  it('serializes duplicate field creation and reports the unique-name conflict', async () => {
    const object = await repository.createObject(
      { workspaceId },
      {
        name: `field_race_${randomUUID().replace(/-/g, '').slice(0, 10)}`,
        label: 'Field race',
        description: null,
        origin: 'custom',
        universalId: null,
        fields: [],
      },
    );
    const input = {
      name: 'same_field',
      label: 'Same field',
      dataType: 'TEXT' as const,
      description: null,
      constraints: { required: false, unique: false },
      origin: 'custom' as const,
      universalId: null,
    };

    const results = await Promise.allSettled([
      repository.createField({ workspaceId }, object.id, input),
      repository.createField({ workspaceId }, object.id, input),
    ]);
    const rejected = results.find((result) => result.status === 'rejected');

    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    expect(rejected).toMatchObject({
      status: 'rejected',
      reason: expect.objectContaining<Partial<MetadataEngineError>>({
        code: 'NAME_CONFLICT',
      }),
    });
  });

  it('caps fields per object under the parent lock', async () => {
    const object = await repository.createObject(
      { workspaceId },
      {
        name: `field_limit_${randomUUID().replace(/-/g, '').slice(0, 10)}`,
        label: 'Field limit',
        description: null,
        origin: 'custom',
        universalId: null,
        fields: Array.from({ length: 100 }, (_, index) => ({
          name: `field_${index}`,
          label: `Field ${index}`,
          dataType: 'TEXT' as const,
          description: null,
          constraints: { required: false, unique: false },
          origin: 'custom' as const,
          universalId: null,
        })),
      },
    );

    await expect(
      repository.createField({ workspaceId }, object.id, {
        name: 'field_101',
        label: 'Field 101',
        dataType: 'TEXT',
        description: null,
        constraints: { required: false, unique: false },
        origin: 'custom',
        universalId: null,
      }),
    ).rejects.toMatchObject({ code: 'METADATA_LIMIT_REACHED' });
  });

  it('serializes concurrent field updates against the same expected version', async () => {
    const object = await repository.createObject(
      { workspaceId },
      {
        name: `field_update_${randomUUID().replace(/-/g, '').slice(0, 10)}`,
        label: 'Field update',
        description: null,
        origin: 'custom',
        universalId: null,
        fields: [
          {
            name: 'status',
            label: 'Status',
            dataType: 'TEXT',
            description: null,
            constraints: { required: false, unique: false },
            origin: 'custom',
            universalId: null,
          },
        ],
      },
    );
    const field = object.fields[0];
    const results = await Promise.allSettled([
      repository.updateField({ workspaceId }, object.id, field.id, 1, {
        label: 'Status A',
      }),
      repository.updateField({ workspaceId }, object.id, field.id, 1, {
        label: 'Status B',
      }),
    ]);
    const rejected = results.find((result) => result.status === 'rejected');

    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    expect(rejected).toMatchObject({
      status: 'rejected',
      reason: expect.objectContaining<Partial<MetadataEngineError>>({
        code: 'STALE_VERSION',
      }),
    });
  });

  it('persists all declared relation cardinalities and permits self-relations', async () => {
    const source = await repository.createObject(
      { workspaceId },
      {
        name: `cardinality_${randomUUID().replace(/-/g, '').slice(0, 10)}`,
        label: 'Cardinality source',
        description: null,
        origin: 'custom',
        universalId: null,
        fields: [],
      },
    );
    const target = await repository.createObject(
      { workspaceId },
      {
        name: `target_${randomUUID().replace(/-/g, '').slice(0, 10)}`,
        label: 'Cardinality target',
        description: null,
        origin: 'custom',
        universalId: null,
        fields: [],
      },
    );
    const cardinalities = [
      'ONE_TO_ONE',
      'ONE_TO_MANY',
      'MANY_TO_ONE',
      'MANY_TO_MANY',
    ] as const;

    for (const cardinality of cardinalities) {
      const suffix = cardinality.toLowerCase();
      await repository.createRelation({ workspaceId }, source.id, {
        targetObjectId: target.id,
        sourceName: `target_${suffix}`,
        targetName: `source_${suffix}`,
        cardinality,
        required: false,
        onDelete: 'RESTRICT',
        origin: 'custom',
        universalId: null,
      });
    }

    const selfRelation = await repository.createRelation(
      { workspaceId },
      source.id,
      {
        targetObjectId: source.id,
        sourceName: 'manager',
        targetName: 'reports',
        cardinality: 'MANY_TO_ONE',
        required: false,
        onDelete: 'RESTRICT',
        origin: 'custom',
        universalId: null,
      },
    );

    expect(
      (await repository.listRelations({ workspaceId }, source.id)).map(
        ({ cardinality }) => cardinality,
      ),
    ).toEqual(expect.arrayContaining(cardinalities));
    expect(selfRelation).toMatchObject({
      sourceObjectId: source.id,
      targetObjectId: source.id,
      sourceName: 'manager',
      targetName: 'reports',
    });
  });

  it('caps the number of relations incident to an object', async () => {
    const source = await repository.createObject(
      { workspaceId },
      {
        name: `relation_limit_${randomUUID().replace(/-/g, '').slice(0, 10)}`,
        label: 'Relation limit',
        description: null,
        origin: 'custom',
        universalId: null,
        fields: [],
      },
    );

    for (let index = 0; index < 100; index += 1) {
      const target = await repository.createObject(
        { workspaceId },
        {
          name: `target_${index}_${randomUUID().replace(/-/g, '').slice(0, 6)}`,
          label: `Target ${index}`,
          description: null,
          origin: 'custom',
          universalId: null,
          fields: [],
        },
      );
      await repository.createRelation({ workspaceId }, source.id, {
        targetObjectId: target.id,
        sourceName: `target_${index}`,
        targetName: 'source',
        cardinality: 'MANY_TO_ONE',
        required: false,
        onDelete: 'RESTRICT',
        origin: 'custom',
        universalId: null,
      });
    }

    const extraTarget = await repository.createObject(
      { workspaceId },
      {
        name: `target_extra_${randomUUID().replace(/-/g, '').slice(0, 6)}`,
        label: 'Extra target',
        description: null,
        origin: 'custom',
        universalId: null,
        fields: [],
      },
    );

    await expect(
      repository.createRelation({ workspaceId }, source.id, {
        targetObjectId: extraTarget.id,
        sourceName: 'target_extra',
        targetName: 'source',
        cardinality: 'MANY_TO_ONE',
        required: false,
        onDelete: 'RESTRICT',
        origin: 'custom',
        universalId: null,
      }),
    ).rejects.toMatchObject({ code: 'METADATA_LIMIT_REACHED' });
  });

  it('uses a stable object lock order for concurrent reciprocal relations', async () => {
    const suffix = randomUUID().replace(/-/g, '').slice(0, 10);
    const first = await repository.createObject(
      { workspaceId },
      {
        name: `reciprocal_a_${suffix}`,
        label: 'Reciprocal A',
        description: null,
        origin: 'custom',
        universalId: null,
        fields: [],
      },
    );
    const second = await repository.createObject(
      { workspaceId },
      {
        name: `reciprocal_b_${suffix}`,
        label: 'Reciprocal B',
        description: null,
        origin: 'custom',
        universalId: null,
        fields: [],
      },
    );

    const results = await Promise.all([
      repository.createRelation({ workspaceId }, first.id, {
        targetObjectId: second.id,
        sourceName: 'second',
        targetName: 'first',
        cardinality: 'MANY_TO_ONE',
        required: false,
        onDelete: 'RESTRICT',
        origin: 'custom',
        universalId: null,
      }),
      repository.createRelation({ workspaceId }, second.id, {
        targetObjectId: first.id,
        sourceName: 'first',
        targetName: 'second',
        cardinality: 'MANY_TO_ONE',
        required: false,
        onDelete: 'RESTRICT',
        origin: 'custom',
        universalId: null,
      }),
    ]);

    expect(results).toHaveLength(2);
    expect(
      await repository.listRelations({ workspaceId }, first.id),
    ).toHaveLength(2);
  });

  it('rejects stale concurrent relation updates without persisting invalid options', async () => {
    const suffix = randomUUID().replace(/-/g, '').slice(0, 10);
    const source = await repository.createObject(
      { workspaceId },
      {
        name: `relation_update_s_${suffix}`,
        label: 'Relation update source',
        description: null,
        origin: 'custom',
        universalId: null,
        fields: [],
      },
    );
    const target = await repository.createObject(
      { workspaceId },
      {
        name: `relation_update_t_${suffix}`,
        label: 'Relation update target',
        description: null,
        origin: 'custom',
        universalId: null,
        fields: [],
      },
    );
    const relation = await repository.createRelation(
      { workspaceId },
      source.id,
      {
        targetObjectId: target.id,
        sourceName: 'target',
        targetName: 'source',
        cardinality: 'MANY_TO_ONE',
        required: false,
        onDelete: 'RESTRICT',
        origin: 'custom',
        universalId: null,
      },
    );
    const results = await Promise.allSettled([
      repository.updateRelation(
        { workspaceId },
        source.id,
        relation.id,
        relation.version,
        { required: true },
      ),
      repository.updateRelation(
        { workspaceId },
        source.id,
        relation.id,
        relation.version,
        { onDelete: 'SET_NULL' },
      ),
    ]);
    const rejected = results.find((result) => result.status === 'rejected');

    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    expect(rejected).toMatchObject({
      status: 'rejected',
      reason: expect.objectContaining<Partial<MetadataEngineError>>({
        code: 'STALE_VERSION',
      }),
    });

    const persisted = await repository.getRelation(
      { workspaceId },
      source.id,
      relation.id,
    );
    expect(persisted?.required && persisted.onDelete === 'SET_NULL').toBe(
      false,
    );
  });

  it('keeps a parent and its relation consistent during concurrent deletion', async () => {
    const source = await repository.createObject(
      { workspaceId },
      {
        name: `delete_race_s_${randomUUID().replace(/-/g, '').slice(0, 10)}`,
        label: 'Delete race source',
        description: null,
        origin: 'custom',
        universalId: null,
        fields: [],
      },
    );
    const target = await repository.createObject(
      { workspaceId },
      {
        name: `delete_race_t_${randomUUID().replace(/-/g, '').slice(0, 10)}`,
        label: 'Delete race target',
        description: null,
        origin: 'custom',
        universalId: null,
        fields: [],
      },
    );
    const relation = await repository.createRelation(
      { workspaceId },
      source.id,
      {
        targetObjectId: target.id,
        sourceName: 'target',
        targetName: 'source',
        cardinality: 'MANY_TO_ONE',
        required: false,
        onDelete: 'RESTRICT',
        origin: 'custom',
        universalId: null,
      },
    );

    const results = await Promise.allSettled([
      repository.deleteRelation(
        { workspaceId },
        source.id,
        relation.id,
        relation.version,
      ),
      repository.deleteObject({ workspaceId }, source.id, source.version + 1),
    ]);
    const objectDelete = results[1];

    expect(results[0].status).toBe('fulfilled');
    expect(objectDelete.status).toBe('rejected');
    if (objectDelete.status === 'rejected') {
      expect(objectDelete.reason).toMatchObject({
        code: expect.stringMatching(/METADATA_REFERENCED|STALE_VERSION/),
      });
    }
    expect(
      await repository.getObject({ workspaceId }, source.id),
    ).not.toBeNull();
    expect(
      await repository.getRelation({ workspaceId }, source.id, relation.id),
    ).toBeNull();
  });

  it('blocks object deletion until its relations are removed', async () => {
    const source = await repository.createObject(
      { workspaceId },
      {
        name: `source_${randomUUID().replace(/-/g, '').slice(0, 14)}`,
        label: 'Source',
        description: null,
        origin: 'custom',
        universalId: null,
        fields: [],
      },
    );
    const target = await repository.createObject(
      { workspaceId },
      {
        name: `target_${randomUUID().replace(/-/g, '').slice(0, 14)}`,
        label: 'Target',
        description: null,
        origin: 'custom',
        universalId: null,
        fields: [],
      },
    );
    const relation = await repository.createRelation(
      { workspaceId },
      source.id,
      {
        targetObjectId: target.id,
        sourceName: 'target',
        targetName: 'sources',
        cardinality: 'MANY_TO_ONE',
        required: false,
        onDelete: 'RESTRICT',
        origin: 'custom',
        universalId: null,
      },
    );

    await expect(
      repository.deleteObject({ workspaceId }, source.id, 2),
    ).rejects.toMatchObject({ code: 'METADATA_REFERENCED' });
    await repository.deleteRelation({ workspaceId }, source.id, relation.id, 1);
    await repository.deleteObject({ workspaceId }, source.id, 3);
  });

  it('cascades an object deletion to its owned fields', async () => {
    const object = await repository.createObject(
      { workspaceId },
      {
        name: `delete_fields_${randomUUID().replace(/-/g, '').slice(0, 10)}`,
        label: 'Delete fields',
        description: null,
        origin: 'custom',
        universalId: null,
        fields: [
          {
            name: 'one',
            label: 'One',
            dataType: 'TEXT',
            description: null,
            constraints: { required: false, unique: false },
            origin: 'custom',
            universalId: null,
          },
          {
            name: 'two',
            label: 'Two',
            dataType: 'NUMBER',
            description: null,
            constraints: { required: false, unique: false },
            origin: 'custom',
            universalId: null,
          },
        ],
      },
    );

    await repository.deleteObject({ workspaceId }, object.id, object.version);

    expect(
      await dataSource.getRepository(MetadataFieldEntity).countBy({
        workspaceId,
        objectId: object.id,
      }),
    ).toBe(0);
  });

  it('serializes concurrent writes and rejects a stale object revision', async () => {
    const object = await repository.createObject(
      { workspaceId },
      {
        name: `concurrent_${randomUUID().replace(/-/g, '').slice(0, 18)}`,
        label: 'Concurrent',
        description: null,
        origin: 'custom',
        universalId: null,
        fields: [],
      },
    );

    const results = await Promise.allSettled([
      repository.updateObject({ workspaceId }, object.id, 1, {
        label: 'First update',
      }),
      repository.updateObject({ workspaceId }, object.id, 1, {
        label: 'Second update',
      }),
    ]);
    const rejected = results.find((result) => result.status === 'rejected');

    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    expect(rejected).toMatchObject({
      status: 'rejected',
      reason: expect.objectContaining<Partial<MetadataEngineError>>({
        code: 'STALE_VERSION',
      }),
    });
  });
});
