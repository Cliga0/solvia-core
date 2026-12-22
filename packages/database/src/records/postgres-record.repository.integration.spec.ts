import 'reflect-metadata';

import {
  MetadataAuthorizationPort,
  MetadataEngine,
  MetadataScope,
} from '@solvia/metadata-engine';
import {
  MetadataEngineRecordCatalog,
  RecordAuthorizationPort,
  RecordAuthorizationConstraints,
  RecordEngine,
  RecordOutboxPort,
  RecordTransaction,
} from '@solvia/record-engine';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';

import { CreateMetadataEngine1710000000000 } from '../migrations/1710000000000-CreateMetadataEngine';
import { RemoveRedundantMetadataFieldIndex1710000001000 } from '../migrations/1710000001000-RemoveRedundantMetadataFieldIndex';
import { CreateRecordEngineInfrastructure1710000002000 } from '../migrations/1710000002000-CreateRecordEngineInfrastructure';
import { ProtectRecordMetadataReferences1710000003000 } from '../migrations/1710000003000-ProtectRecordMetadataReferences';
import {
  MetadataFieldEntity,
  MetadataObjectEntity,
  MetadataRelationEntity,
} from '../metadata/metadata.entities';
import { PostgresMetadataRepository } from '../metadata/postgres-metadata.repository';
import { PostgresMetadataTransaction } from '../metadata/postgres-metadata.transaction';
import { PostgresRecordOutbox } from './postgres-record-outbox';
import { PostgresRecordRepository } from './postgres-record.repository';
import {
  assertSafeRecordTestDatabaseUrl,
  assertVerifiedRecordTestConnection,
} from './record-test-database';
import { PostgresRecordTransactionManager } from './postgres-record-transaction';

const databaseUrl = process.env.RECORD_TEST_DATABASE_URL;
const integration = databaseUrl ? describe : describe.skip;

integration('PostgresRecordRepository integration', () => {
  let dataSource: DataSource;
  let metadata: MetadataEngine;
  let records: RecordEngine;
  let scope: MetadataScope;
  let objectId: string;
  let categoryObjectId: string;
  let relationId: string;
  let notesFieldId: string;
  let categoryTitleFieldId: string;
  let skuFieldId: string;
  let priceFieldId: string;
  let recordAuthorizationConstraints: RecordAuthorizationConstraints = {};
  let relatedAuthorizationConstraints: RecordAuthorizationConstraints = {};
  let repository: PostgresRecordRepository;
  let transactionManager: PostgresRecordTransactionManager;
  const testContext = (workspaceId: string) => ({
    workspaceId,
    principal: { testIntegrationPrincipal: true },
  });

  beforeAll(async () => {
    const url = assertSafeRecordTestDatabaseUrl(databaseUrl!);
    dataSource = new DataSource({
      type: 'postgres',
      url: url.toString(),
      entities: [
        MetadataObjectEntity,
        MetadataFieldEntity,
        MetadataRelationEntity,
      ],
      migrations: [
        CreateMetadataEngine1710000000000,
        RemoveRedundantMetadataFieldIndex1710000001000,
        CreateRecordEngineInfrastructure1710000002000,
        ProtectRecordMetadataReferences1710000003000,
      ],
      migrationsTableName: 'solvia_migrations',
      synchronize: false,
      migrationsRun: false,
      extra: { max: 5 },
    });
    await dataSource.initialize();
    try {
      const identity = (await dataSource.query(
        `SELECT current_database() AS "databaseName",
          inet_server_addr()::text AS "serverAddress",
          inet_client_addr()::text AS "clientAddress"`,
      )) as Array<{
        databaseName: string;
        serverAddress: string | null;
        clientAddress: string | null;
      }>;
      assertVerifiedRecordTestConnection(identity[0]);
      await dataSource.runMigrations({ transaction: 'all' });
    } catch (error) {
      await dataSource.destroy();
      throw error;
    }

    scope = { workspaceId: randomUUID() };
    const metadataAuthorization: MetadataAuthorizationPort = {
      execute: async (_requests, operation) =>
        await dataSource.transaction(
          async (manager) =>
            await operation(new PostgresMetadataTransaction(manager)),
        ),
    };
    metadata = new MetadataEngine(
      new PostgresMetadataRepository(dataSource),
      metadataAuthorization,
    );
    repository = new PostgresRecordRepository();
    transactionManager = new PostgresRecordTransactionManager(dataSource);
    const authorization: RecordAuthorizationPort = {
      execute(context, _objectId, _operation, work) {
        if (
          context.principal === null ||
          typeof context.principal !== 'object'
        ) {
          throw new Error('Untrusted test workspace');
        }
        return transactionManager.transaction(
          async (transaction) =>
            await work(transaction, {
              constraints: recordAuthorizationConstraints,
              authorizeRelatedObject: async (relatedObjectId) =>
                relatedObjectId === categoryObjectId
                  ? relatedAuthorizationConstraints
                  : recordAuthorizationConstraints,
            }),
        );
      },
    };
    records = new RecordEngine(
      new MetadataEngineRecordCatalog(metadata),
      repository,
      authorization,
      new PostgresRecordOutbox(),
    );

    const product = await metadata.createObject(scope, {
      name: `product_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
      label: 'Product',
      fields: [
        {
          name: 'sku',
          label: 'SKU',
          dataType: 'TEXT',
          constraints: { required: true, unique: true },
        },
        {
          name: 'price',
          label: 'Price',
          dataType: 'NUMBER',
          constraints: { required: true, minimum: 0 },
        },
        { name: 'notes', label: 'Notes', dataType: 'TEXT' },
      ],
    });
    objectId = product.id;
    const category = await metadata.createObject(scope, {
      name: `category_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
      label: 'Category',
      fields: [{ name: 'title', label: 'Title', dataType: 'TEXT' }],
    });
    categoryObjectId = category.id;
    categoryTitleFieldId = category.fields.find(
      (field) => field.name === 'title',
    )!.id;
    const relation = await metadata.createRelation(scope, product.id, {
      targetObjectId: category.id,
      sourceName: 'category',
      targetName: 'products',
      cardinality: 'MANY_TO_ONE',
      required: false,
      onDelete: 'RESTRICT',
    });
    relationId = relation.id;
    recordAuthorizationConstraints = { relationIds: [relationId] };
    notesFieldId = product.fields.find((field) => field.name === 'notes')!.id;
    skuFieldId = product.fields.find((field) => field.name === 'sku')!.id;
    priceFieldId = product.fields.find((field) => field.name === 'price')!.id;
  }, 30_000);

  afterAll(async () => {
    if (dataSource?.isInitialized && scope) {
      const relationRows = (await dataSource.query(
        'SELECT "id" FROM "solvia_metadata"."metadata_relation" WHERE "workspace_id" = $1',
        [scope.workspaceId],
      )) as Array<{ id: string }>;
      const objectRows = (await dataSource.query(
        'SELECT "id" FROM "solvia_metadata"."metadata_object" WHERE "workspace_id" = $1',
        [scope.workspaceId],
      )) as Array<{ id: string }>;
      for (const { id } of relationRows) {
        const table = `l_${id.replace(/-/g, '')}`;
        await dataSource.query(
          `DROP TABLE IF EXISTS "solvia_records"."${table}"`,
        );
      }
      for (const { id } of objectRows) {
        const table = `r_${id.replace(/-/g, '')}`;
        await dataSource.query(
          `DROP TABLE IF EXISTS "solvia_records"."${table}"`,
        );
      }
      await dataSource.query(
        'DELETE FROM "solvia_records"."record_outbox" WHERE "workspace_id" = $1',
        [scope.workspaceId],
      );
      await dataSource.query(
        'DELETE FROM "solvia_records"."record_audit" WHERE "workspace_id" = $1',
        [scope.workspaceId],
      );
      await dataSource.query(
        'DELETE FROM "solvia_records"."record_relation_schema_state" WHERE "workspace_id" = $1',
        [scope.workspaceId],
      );
      await dataSource.query(
        'DELETE FROM "solvia_records"."record_schema_state" WHERE "workspace_id" = $1',
        [scope.workspaceId],
      );
      await dataSource.query(
        'DELETE FROM "solvia_metadata"."metadata_relation" WHERE "workspace_id" = $1',
        [scope.workspaceId],
      );
      await dataSource.query(
        'DELETE FROM "solvia_metadata"."metadata_field" WHERE "workspace_id" = $1',
        [scope.workspaceId],
      );
      await dataSource.query(
        'DELETE FROM "solvia_metadata"."metadata_object" WHERE "workspace_id" = $1',
        [scope.workspaceId],
      );
    }
    if (dataSource?.isInitialized) {
      await dataSource.destroy();
    }
  });

  it('creates, reads, filters, updates and soft deletes records in PostgreSQL', async () => {
    const context = testContext(scope.workspaceId);
    const category = await records.create(context, categoryObjectId, {
      data: { title: 'Hardware' },
    });
    const created = await records.create(context, objectId, {
      data: { sku: 'sku-001', price: 19.95 },
      relations: { category: category.id },
    });
    await expect(
      records.get(context, categoryObjectId, category.id),
    ).resolves.toMatchObject({ version: 2 });
    const second = await records.create(context, objectId, {
      data: { sku: 'sku-002', price: 5 },
    });

    expect(created.data).toMatchObject({ sku: 'sku-001', price: 19.95 });
    await expect(
      records.get(context, objectId, created.id),
    ).resolves.toMatchObject({
      id: created.id,
      data: { sku: 'sku-001', price: 19.95 },
    });
    await expect(
      records.get(context, objectId, created.id, { includeRelations: true }),
    ).resolves.toMatchObject({
      relations: {
        category: [{ id: category.id, data: { title: 'Hardware' } }],
      },
    });
    await expect(
      records.find(context, objectId, {
        filter: { sku: { contains: '001' } },
        sort: { field: 'price', direction: 'DESC' },
      }),
    ).resolves.toMatchObject({ items: [{ id: created.id }] });
    const firstPage = await records.find(context, objectId, {
      limit: 1,
      sort: { field: 'price', direction: 'DESC' },
    });
    expect(firstPage.items.map((item) => item.id)).toEqual([created.id]);
    expect(firstPage.nextCursor).toEqual(expect.any(String));
    await expect(
      records.find(context, objectId, {
        limit: 1,
        after: firstPage.nextCursor!,
        sort: { field: 'price', direction: 'DESC' },
      }),
    ).resolves.toMatchObject({ items: [{ id: second.id }] });

    const persistedEvents = (await dataSource.query(
      'SELECT "operation", "snapshot" FROM "solvia_records"."record_outbox" WHERE "workspace_id" = $1 AND "record_id" = $2',
      [scope.workspaceId, created.id],
    )) as Array<{ operation: string; snapshot: Record<string, unknown> }>;
    expect(persistedEvents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          operation: 'created',
          snapshot: expect.objectContaining({ id: created.id }),
        }),
      ]),
    );
    expect(persistedEvents[0]?.snapshot).not.toHaveProperty('data');

    const updated = await records.update(context, objectId, created.id, 1, {
      data: { price: 24.5 },
    });
    expect(updated).toMatchObject({
      version: 2,
      data: { sku: 'sku-001', price: 24.5 },
    });
    const detached = await records.update(context, objectId, created.id, 2, {
      data: {},
      relations: { category: null },
    });
    expect(detached.version).toBe(3);
    await records.delete(context, objectId, created.id, 3, 'soft');
    await expect(
      records.get(context, objectId, created.id),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('enforces record and field constraints inside PostgreSQL queries and mutations', async () => {
    const context = testContext(scope.workspaceId);
    const allowed = await records.create(context, objectId, {
      data: { sku: 'constraint-visible', price: 31 },
    });
    const hidden = await records.create(context, objectId, {
      data: { sku: 'constraint-hidden', price: 32 },
    });

    recordAuthorizationConstraints = {
      recordFilter: {
        op: 'eq',
        path: ['record', skuFieldId],
        value: 'constraint-visible',
      },
      readableFieldIds: [skuFieldId],
      writableFieldIds: [skuFieldId],
    };
    try {
      const page = await records.find(context, objectId, {
        limit: 1,
        sort: { field: 'sku', direction: 'ASC' },
      });
      expect(page.items.map((item) => item.id)).toEqual([allowed.id]);
      expect(page.nextCursor).toBeNull();
      expect(page.items[0]?.data).toEqual({ sku: 'constraint-visible' });

      await expect(
        records.get(context, objectId, hidden.id),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(
        records.update(context, objectId, hidden.id, 1, {
          data: { sku: 'changed-hidden' },
        }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(
        records.update(context, objectId, allowed.id, 1, {
          data: { price: 999 },
        }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(
        records.find(context, objectId, {
          filter: { price: { gt: 0 } },
        }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(
        records.find(context, objectId, { sort: { field: 'price' } }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(
        records.get(context, objectId, allowed.id, { fields: ['price'] }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      expect(priceFieldId).not.toBe(skuFieldId);

      recordAuthorizationConstraints = {
        readableFieldIds: [skuFieldId, priceFieldId],
        filterableFieldIds: [skuFieldId],
        sortableFieldIds: [],
      };
      await expect(
        records.find(context, objectId, {
          filter: { price: { gt: 0 } },
        }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(
        records.find(context, objectId, { sort: { field: 'sku' } }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(
        records.find(context, objectId, {
          filter: { sku: { eq: 'constraint-visible' } },
        }),
      ).resolves.toMatchObject({ items: [{ id: allowed.id }] });
    } finally {
      recordAuthorizationConstraints = { relationIds: [relationId] };
    }
  });

  it('applies row restrictions before PostgreSQL aggregates and suppresses small groups', async () => {
    const context = testContext(scope.workspaceId);
    for (let index = 0; index < 6; index += 1) {
      await records.create(context, objectId, {
        data: { sku: `aggregate-visible-${index}`, price: 7 },
      });
    }
    for (let index = 0; index < 4; index += 1) {
      await records.create(context, objectId, {
        data: { sku: `aggregate-hidden-${index}`, price: 9 },
      });
    }
    recordAuthorizationConstraints = {
      recordFilter: {
        op: 'eq',
        path: ['record', priceFieldId],
        value: 7,
      },
      readableFieldIds: [priceFieldId],
      aggregatableFieldIds: [priceFieldId],
      groupableFieldIds: [priceFieldId],
    };
    try {
      await expect(
        records.aggregate(context, objectId, {
          operations: [
            { operation: 'COUNT', as: 'count' },
            { operation: 'SUM', field: 'price', as: 'total' },
          ],
          groupBy: ['price'],
        }),
      ).resolves.toEqual({
        groups: [{ key: { price: 7 }, values: { count: '6', total: 42 } }],
      });

      recordAuthorizationConstraints = {
        recordFilter: {
          op: 'eq',
          path: ['record', priceFieldId],
          value: 9,
        },
        readableFieldIds: [priceFieldId],
        aggregatableFieldIds: [priceFieldId],
        groupableFieldIds: [priceFieldId],
      };
      await expect(
        records.aggregate(context, objectId, {
          operations: [{ operation: 'COUNT', as: 'count' }],
          groupBy: ['price'],
        }),
      ).resolves.toEqual({ groups: [] });
      await expect(
        records.aggregate(context, objectId, {
          operations: [{ operation: 'COUNT', as: 'count' }],
        }),
      ).resolves.toEqual({ groups: [] });
    } finally {
      recordAuthorizationConstraints = { relationIds: [relationId] };
    }
  });

  it('keeps bulk writes atomic when a later row is denied or conflicts', async () => {
    const context = testContext(scope.workspaceId);
    const first = await records.create(context, objectId, {
      data: { sku: 'bulk-first-visible', price: 10 },
    });
    const second = await records.create(context, objectId, {
      data: { sku: 'bulk-second-hidden', price: 20 },
    });

    recordAuthorizationConstraints = {
      recordFilter: {
        op: 'eq',
        path: ['record', skuFieldId],
        value: 'bulk-first-visible',
      },
      writableFieldIds: [priceFieldId],
      relationIds: [],
    };
    try {
      await expect(
        records.bulkUpdate(context, objectId, [
          {
            recordId: first.id,
            expectedVersion: 1,
            input: { data: { price: 11 } },
          },
          {
            recordId: second.id,
            expectedVersion: 1,
            input: { data: { price: 21 } },
          },
        ]),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      recordAuthorizationConstraints = {};
      await expect(
        records.get(context, objectId, first.id),
      ).resolves.toMatchObject({
        version: 1,
        data: { price: 10 },
      });
    } finally {
      recordAuthorizationConstraints = { relationIds: [relationId] };
    }
  });

  it('rolls back earlier bulk creates if a later insert violates a PostgreSQL constraint', async () => {
    const context = testContext(scope.workspaceId);
    await records.create(context, objectId, {
      data: { sku: 'bulk-existing-unique', price: 1 },
    });
    const table = `"solvia_records"."r_${objectId.replace(/-/g, '')}"`;
    const skuColumn = `f_${skuFieldId.replace(/-/g, '')}`;
    try {
      await expect(
        records.bulkCreate(context, objectId, [
          { data: { sku: 'bulk-create-rollback', price: 2 } },
          { data: { sku: 'bulk-existing-unique', price: 3 } },
        ]),
      ).rejects.toMatchObject({ code: 'UNIQUE_CONFLICT' });
      const rows = (await dataSource.query(
        `SELECT count(*)::int AS "count" FROM ${table} WHERE "workspace_id" = $1 AND "${skuColumn}" = $2`,
        [scope.workspaceId, 'bulk-create-rollback'],
      )) as Array<{ count: number }>;
      expect(rows[0]?.count).toBe(0);
    } finally {
      recordAuthorizationConstraints = { relationIds: [relationId] };
    }
  });

  it('rolls back the whole bulk relation mutation when a later target is restricted', async () => {
    const context = testContext(scope.workspaceId);
    const allowedCategory = await records.create(context, categoryObjectId, {
      data: { title: 'bulk-relation-visible' },
    });
    const hiddenCategory = await records.create(context, categoryObjectId, {
      data: { title: 'bulk-relation-hidden' },
    });
    const first = await records.create(context, objectId, {
      data: { sku: 'bulk-relation-first', price: 10 },
    });
    const second = await records.create(context, objectId, {
      data: { sku: 'bulk-relation-second', price: 20 },
    });
    recordAuthorizationConstraints = {
      writableFieldIds: [priceFieldId],
      relationIds: [relationId],
    };
    relatedAuthorizationConstraints = {
      recordFilter: {
        op: 'eq',
        path: ['record', categoryTitleFieldId],
        value: 'bulk-relation-visible',
      },
    };
    try {
      await expect(
        records.bulkUpdate(context, objectId, [
          {
            recordId: first.id,
            expectedVersion: 1,
            input: {
              data: { price: 11 },
              relations: { category: allowedCategory.id },
            },
          },
          {
            recordId: second.id,
            expectedVersion: 1,
            input: {
              data: { price: 21 },
              relations: { category: hiddenCategory.id },
            },
          },
        ]),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });

      recordAuthorizationConstraints = { relationIds: [relationId] };
      relatedAuthorizationConstraints = {};
      await expect(
        records.get(context, objectId, first.id, { includeRelations: true }),
      ).resolves.toMatchObject({
        version: 1,
        data: { price: 10 },
        relations: { category: [] },
      });
      await expect(
        records.get(context, objectId, second.id, { includeRelations: true }),
      ).resolves.toMatchObject({
        version: 1,
        data: { price: 20 },
        relations: { category: [] },
      });
    } finally {
      recordAuthorizationConstraints = { relationIds: [relationId] };
      relatedAuthorizationConstraints = {};
    }
  });

  it('rolls back a create that falls outside its PostgreSQL row authorization constraint', async () => {
    const context = testContext(scope.workspaceId);
    recordAuthorizationConstraints = {
      recordFilter: {
        op: 'eq',
        path: ['record', skuFieldId],
        value: 'row-filter-allowed',
      },
    };
    const table = `"solvia_records"."r_${objectId.replace(/-/g, '')}"`;
    const skuColumn = `f_${skuFieldId.replace(/-/g, '')}`;
    try {
      await expect(
        records.create(context, objectId, {
          data: { sku: 'row-filter-rejected', price: 14 },
        }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      const rows = (await dataSource.query(
        `SELECT count(*)::int AS count FROM ${table} WHERE "workspace_id" = $1 AND "${skuColumn}" = $2`,
        [scope.workspaceId, 'row-filter-rejected'],
      )) as Array<{ count: number }>;
      expect(rows[0]?.count).toBe(0);
    } finally {
      recordAuthorizationConstraints = { relationIds: [relationId] };
    }
  });

  it('applies relation allowlists and target-record constraints to link reads and writes', async () => {
    const context = testContext(scope.workspaceId);
    const allowedCategory = await records.create(context, categoryObjectId, {
      data: { title: 'category-visible' },
    });
    const hiddenCategory = await records.create(context, categoryObjectId, {
      data: { title: 'category-hidden' },
    });
    const product = await records.create(context, objectId, {
      data: { sku: 'relation-visible', price: 8 },
      relations: { category: allowedCategory.id },
    });

    recordAuthorizationConstraints = { relationIds: [relationId] };
    relatedAuthorizationConstraints = {
      recordFilter: {
        op: 'eq',
        path: ['record', 'title'],
        value: 'category-visible',
      },
    };
    try {
      await expect(
        records.get(context, objectId, product.id, { includeRelations: true }),
      ).resolves.toMatchObject({
        relations: { category: [{ id: allowedCategory.id }] },
      });

      relatedAuthorizationConstraints = { readableFieldIds: [] };
      await expect(
        records.get(context, objectId, product.id, { includeRelations: true }),
      ).resolves.toMatchObject({
        relations: { category: [{ id: allowedCategory.id, data: {} }] },
      });

      recordAuthorizationConstraints = { relationIds: [] };
      await expect(
        records.get(context, objectId, product.id, { includeRelations: true }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });

      recordAuthorizationConstraints = { relationIds: [relationId] };
      relatedAuthorizationConstraints = {
        recordFilter: {
          op: 'eq',
          path: ['record', 'title'],
          value: 'category-visible',
        },
      };
      await expect(
        records.create(context, objectId, {
          data: { sku: 'relation-hidden', price: 9 },
          relations: { category: hiddenCategory.id },
        }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    } finally {
      recordAuthorizationConstraints = { relationIds: [relationId] };
      relatedAuthorizationConstraints = {};
    }
  });

  it('masks hidden roots before inspecting relation state for update or delete', async () => {
    const context = testContext(scope.workspaceId);
    const category = await records.create(context, categoryObjectId, {
      data: { title: 'hidden-root-linked-category' },
    });
    const product = await records.create(context, objectId, {
      data: { sku: 'hidden-root-with-link', price: 8 },
      relations: { category: category.id },
    });

    recordAuthorizationConstraints = {
      recordFilter: {
        op: 'eq',
        path: ['record', skuFieldId],
        value: 'a-different-record',
      },
      relationIds: [],
    };
    relatedAuthorizationConstraints = {
      recordFilter: {
        op: 'eq',
        path: ['record', 'title'],
        value: 'a-different-category',
      },
    };
    try {
      await expect(
        records.update(context, objectId, product.id, product.version, {
          data: {},
          relations: { category: null },
        }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(
        records.delete(context, objectId, product.id, product.version),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    } finally {
      recordAuthorizationConstraints = { relationIds: [relationId] };
      relatedAuthorizationConstraints = {};
    }
  });

  it('checks target-record constraints before detaching links on deletion', async () => {
    const root = await metadata.createObject(scope, {
      name: `delete_root_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
      label: 'Delete root',
      fields: [
        {
          name: 'title',
          label: 'Title',
          dataType: 'TEXT',
          constraints: { required: true },
        },
      ],
    });
    const target = await metadata.createObject(scope, {
      name: `delete_target_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
      label: 'Delete target',
      fields: [
        {
          name: 'title',
          label: 'Title',
          dataType: 'TEXT',
          constraints: { required: true },
        },
      ],
    });
    const relation = await metadata.createRelation(scope, root.id, {
      targetObjectId: target.id,
      sourceName: 'target',
      targetName: 'roots',
      cardinality: 'MANY_TO_ONE',
      required: false,
      onDelete: 'SET_NULL',
    });
    const context = testContext(scope.workspaceId);
    const targetRecord = await records.create(context, target.id, {
      data: { title: 'target-visible' },
    });
    recordAuthorizationConstraints = { relationIds: [relation.id] };
    relatedAuthorizationConstraints = {};
    const rootRecord = await records.create(context, root.id, {
      data: { title: 'root-visible' },
      relations: { target: targetRecord.id },
    });

    const relationTable = `"solvia_records"."l_${relation.id.replace(/-/g, '')}"`;
    const targetTable = `"solvia_records"."r_${target.id.replace(/-/g, '')}"`;
    try {
      relatedAuthorizationConstraints = {
        recordFilter: {
          op: 'eq',
          path: ['record', 'title'],
          value: 'another-target',
        },
      };
      await expect(
        records.delete(context, root.id, rootRecord.id, 1, 'soft'),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      const afterDenied = (await dataSource.query(
        `SELECT root_record."deleted_at" AS "deletedAt", target_record."version" AS "targetVersion", (SELECT count(*)::int FROM ${relationTable} WHERE "workspace_id" = $1) AS "linkCount" FROM "solvia_records"."r_${root.id.replace(/-/g, '')}" AS root_record CROSS JOIN ${targetTable} AS target_record WHERE root_record."workspace_id" = $1 AND root_record."id" = $2 AND target_record."workspace_id" = $1 AND target_record."id" = $3`,
        [scope.workspaceId, rootRecord.id, targetRecord.id],
      )) as Array<{
        deletedAt: Date | null;
        targetVersion: number;
        linkCount: number;
      }>;
      expect(afterDenied[0]).toMatchObject({
        deletedAt: null,
        targetVersion: 2,
        linkCount: 1,
      });

      relatedAuthorizationConstraints = {};
      await records.delete(context, root.id, rootRecord.id, 1, 'soft');
      const afterAllowed = (await dataSource.query(
        `SELECT root_record."deleted_at" AS "deletedAt", target_record."version" AS "targetVersion", (SELECT count(*)::int FROM ${relationTable} WHERE "workspace_id" = $1) AS "linkCount" FROM "solvia_records"."r_${root.id.replace(/-/g, '')}" AS root_record CROSS JOIN ${targetTable} AS target_record WHERE root_record."workspace_id" = $1 AND root_record."id" = $2 AND target_record."workspace_id" = $1 AND target_record."id" = $3`,
        [scope.workspaceId, rootRecord.id, targetRecord.id],
      )) as Array<{
        deletedAt: Date | null;
        targetVersion: number;
        linkCount: number;
      }>;
      expect(afterAllowed[0]?.deletedAt).toBeInstanceOf(Date);
      expect(afterAllowed[0]).toMatchObject({
        targetVersion: 3,
        linkCount: 0,
      });
    } finally {
      recordAuthorizationConstraints = { relationIds: [relationId] };
      relatedAuthorizationConstraints = {};
    }
  });

  it('authorizes nested relationship traversal and applies each target projection', async () => {
    const root = await metadata.createObject(scope, {
      name: `nested_root_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
      label: 'Nested root',
      fields: [
        {
          name: 'title',
          label: 'Title',
          dataType: 'TEXT',
          constraints: { required: true },
        },
      ],
    });
    const middle = await metadata.createObject(scope, {
      name: `nested_middle_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
      label: 'Nested middle',
      fields: [
        {
          name: 'title',
          label: 'Title',
          dataType: 'TEXT',
          constraints: { required: true },
        },
      ],
    });
    const leaf = await metadata.createObject(scope, {
      name: `nested_leaf_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
      label: 'Nested leaf',
      fields: [
        {
          name: 'title',
          label: 'Title',
          dataType: 'TEXT',
          constraints: { required: true },
        },
      ],
    });
    const rootRelation = await metadata.createRelation(scope, root.id, {
      targetObjectId: middle.id,
      sourceName: 'middle',
      targetName: 'root',
      cardinality: 'MANY_TO_ONE',
      required: false,
      onDelete: 'RESTRICT',
    });
    const nestedRelation = await metadata.createRelation(scope, middle.id, {
      targetObjectId: leaf.id,
      sourceName: 'leaf',
      targetName: 'middle',
      cardinality: 'MANY_TO_MANY',
      required: false,
      onDelete: 'RESTRICT',
    });
    const constraintsByObjectId = new Map<
      string,
      RecordAuthorizationConstraints
    >([
      [root.id, { relationIds: [rootRelation.id] }],
      [middle.id, { relationIds: [rootRelation.id, nestedRelation.id] }],
      [leaf.id, { relationIds: [nestedRelation.id], readableFieldIds: [] }],
    ]);
    const nestedEngine = new RecordEngine(
      new MetadataEngineRecordCatalog(metadata),
      repository,
      {
        execute: async (context, objectId, _operation, work) =>
          await transactionManager.transaction(
            async (transaction) =>
              await work(transaction, {
                constraints: constraintsByObjectId.get(objectId) ?? {},
                authorizeRelatedObject: async (relatedObjectId) =>
                  constraintsByObjectId.get(relatedObjectId) ?? {},
              }),
          ),
      },
      new PostgresRecordOutbox(),
    );
    const context = testContext(scope.workspaceId);
    const leafRecord = await nestedEngine.create(context, leaf.id, {
      data: { title: 'leaf-secret' },
    });
    const middleRecord = await nestedEngine.create(context, middle.id, {
      data: { title: 'middle-visible' },
      relations: { leaf: leafRecord.id },
    });
    const rootRecord = await nestedEngine.create(context, root.id, {
      data: { title: 'root-visible' },
      relations: { middle: middleRecord.id },
    });

    await expect(
      nestedEngine.get(context, root.id, rootRecord.id, {
        includeRelations: { middle: { leaf: true } },
      }),
    ).resolves.toMatchObject({
      relations: {
        middle: [
          {
            id: middleRecord.id,
            relations: { leaf: [{ id: leafRecord.id, data: {} }] },
          },
        ],
      },
    });
  });

  it('creates the first records concurrently while initializing an object schema', async () => {
    const concurrentObject = await metadata.createObject(scope, {
      name: `concurrent_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
      label: 'Concurrent',
      fields: [
        {
          name: 'value',
          label: 'Value',
          dataType: 'TEXT',
          constraints: { required: true },
        },
      ],
    });
    const context = testContext(scope.workspaceId);

    const created = await Promise.all([
      records.create(context, concurrentObject.id, {
        data: { value: 'first' },
      }),
      records.create(context, concurrentObject.id, {
        data: { value: 'second' },
      }),
    ]);

    expect(created.map((record) => record.data.value).sort()).toEqual([
      'first',
      'second',
    ]);
    expect(new Set(created.map((record) => record.id)).size).toBe(2);
  });

  it('enforces workspace scoping, uniqueness, relation cardinality and delete restrictions', async () => {
    const context = testContext(scope.workspaceId);
    const categoryA = await records.create(context, categoryObjectId, {
      data: { title: 'A' },
    });
    const categoryB = await records.create(context, categoryObjectId, {
      data: { title: 'B' },
    });
    const product = await records.create(context, objectId, {
      data: { sku: 'sku-unique', price: 4 },
      relations: { category: categoryA.id },
    });

    await expect(
      records.create(context, objectId, {
        data: { sku: 'sku-unique', price: 5 },
      }),
    ).rejects.toMatchObject({ code: 'UNIQUE_CONFLICT' });
    await expect(
      records.update(context, objectId, product.id, 1, {
        data: { price: 5 },
        relations: { category: [categoryA.id, categoryB.id] },
      }),
    ).rejects.toMatchObject({ code: 'INVALID_RELATION' });
    const linkedCategory = await records.get(
      context,
      categoryObjectId,
      categoryA.id,
    );
    await expect(
      records.delete(
        context,
        categoryObjectId,
        categoryA.id,
        linkedCategory.version,
        'soft',
      ),
    ).rejects.toMatchObject({ code: 'RELATION_RESTRICTED' });
    const foreignWorkspaceId = randomUUID();
    const linkTable = `"solvia_records"."l_${relationId.replace(/-/g, '')}"`;
    await expect(
      dataSource.query(
        `INSERT INTO ${linkTable} ("workspace_id", "source_record_id", "target_record_id") VALUES ($1, $2, $3)`,
        [foreignWorkspaceId, product.id, categoryB.id],
      ),
    ).rejects.toBeDefined();
    await expect(
      dataSource.query(
        `INSERT INTO ${linkTable} ("workspace_id", "source_record_id", "target_record_id") VALUES ($1, $2, $3)`,
        [scope.workspaceId, product.id, categoryB.id],
      ),
    ).rejects.toBeDefined();
    // Workspace-scoped metadata lookup masks foreign object existence as NOT_FOUND.
    await expect(
      records.get(testContext(randomUUID()), objectId, product.id),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      records.get(testContext(foreignWorkspaceId), objectId, product.id),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      records.update(
        testContext(foreignWorkspaceId),
        objectId,
        product.id,
        product.version,
        { data: { price: 6 } },
      ),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      records.delete(
        testContext(foreignWorkspaceId),
        objectId,
        product.id,
        product.version,
      ),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      records.find(testContext(foreignWorkspaceId), objectId),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(relationId).toBeTruthy();
  });

  it('allows only one concurrent update for a given expected version', async () => {
    const context = testContext(scope.workspaceId);
    const product = await records.create(context, objectId, {
      data: { sku: 'sku-concurrent', price: 1 },
    });
    const outcomes = await Promise.allSettled([
      records.update(context, objectId, product.id, 1, { data: { price: 2 } }),
      records.update(context, objectId, product.id, 1, { data: { price: 3 } }),
    ]);
    expect(
      outcomes.filter((outcome) => outcome.status === 'fulfilled'),
    ).toHaveLength(1);
    expect(
      outcomes.filter((outcome) => outcome.status === 'rejected'),
    ).toHaveLength(1);
  });

  it('rechecks target authorization after waiting for a target row lock', async () => {
    const context = testContext(scope.workspaceId);
    const title = `relation-race-${randomUUID()}`;
    const category = await records.create(context, categoryObjectId, {
      data: { title },
    });
    const queryRunner = dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction('READ COMMITTED');
    let createPromise: Promise<unknown> | undefined;
    const targetTable = `"solvia_records"."r_${categoryObjectId.replace(/-/g, '')}"`;
    const titleColumn = `f_${categoryTitleFieldId.replace(/-/g, '')}`;
    const productTable = `"solvia_records"."r_${objectId.replace(/-/g, '')}"`;
    const skuColumn = `f_${skuFieldId.replace(/-/g, '')}`;
    const sku = `relation-race-${randomUUID()}`;
    try {
      await queryRunner.query(
        `SELECT "id" FROM ${targetTable} WHERE "workspace_id" = $1 AND "id" = $2 FOR UPDATE`,
        [scope.workspaceId, category.id],
      );
      recordAuthorizationConstraints = { relationIds: [relationId] };
      relatedAuthorizationConstraints = {
        recordFilter: {
          op: 'eq',
          path: ['record', categoryTitleFieldId],
          value: title,
        },
      };
      createPromise = records.create(context, objectId, {
        data: { sku, price: 17 },
        relations: { category: category.id },
      });

      let blocked = false;
      for (let attempt = 0; attempt < 150; attempt += 1) {
        const waits = (await dataSource.query(
          `SELECT count(*)::int AS "count" FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> pg_backend_pid()`,
        )) as Array<{ count: number }>;
        if (Number(waits[0]?.count ?? 0) > 0) {
          blocked = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(blocked).toBe(true);

      await queryRunner.query(
        `UPDATE ${targetTable} SET "${titleColumn}" = $1 WHERE "workspace_id" = $2 AND "id" = $3`,
        ['relation-race-hidden', scope.workspaceId, category.id],
      );
      await queryRunner.commitTransaction();
      await expect(createPromise).rejects.toMatchObject({ code: 'FORBIDDEN' });

      const rows = (await dataSource.query(
        `SELECT count(*)::int AS "count" FROM ${productTable} WHERE "workspace_id" = $1 AND "${skuColumn}" = $2`,
        [scope.workspaceId, sku],
      )) as Array<{ count: number }>;
      expect(rows[0]?.count).toBe(0);
    } finally {
      if (queryRunner.isTransactionActive) {
        await queryRunner.rollbackTransaction();
      }
      await queryRunner.release();
      recordAuthorizationConstraints = { relationIds: [relationId] };
      relatedAuthorizationConstraints = {};
      await createPromise?.catch(() => undefined);
    }
  }, 30_000);

  it('rolls back record writes when the transactional outbox append fails', async () => {
    const context = testContext(scope.workspaceId);
    const outbox: RecordOutboxPort = {
      append: jest
        .fn()
        .mockRejectedValue(new Error('simulated outbox failure')),
    };
    const failingEngine = new RecordEngine(
      new MetadataEngineRecordCatalog(metadata),
      repository,
      {
        execute: (_context, _objectId, _operation, work) =>
          transactionManager.transaction(
            async (transaction) =>
              await work(transaction, {
                constraints: {},
                authorizeRelatedObject: async () => ({}),
              }),
          ),
      },
      outbox,
    );
    const table = `"solvia_records"."r_${objectId.replace(/-/g, '')}"`;
    const before = (await dataSource.query(
      `SELECT count(*)::int AS count FROM ${table} WHERE "workspace_id" = $1`,
      [scope.workspaceId],
    )) as Array<{ count: number }>;

    await expect(
      failingEngine.create(context, objectId, {
        data: { sku: 'sku-rollback', price: 2 },
      }),
    ).rejects.toThrow('simulated outbox failure');
    const after = (await dataSource.query(
      `SELECT count(*)::int AS count FROM ${table} WHERE "workspace_id" = $1`,
      [scope.workspaceId],
    )) as Array<{ count: number }>;
    expect(after[0]?.count).toBe(before[0]?.count);
  });

  it('physically removes an unreferenced record and retains its deletion event', async () => {
    const context = testContext(scope.workspaceId);
    const product = await records.create(context, objectId, {
      data: { sku: 'sku-hard-delete', price: 7 },
    });

    await records.delete(context, objectId, product.id, 1, 'hard');
    await expect(
      records.get(context, objectId, product.id),
    ).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    const rows = (await dataSource.query(
      `SELECT count(*)::int AS count FROM "solvia_records"."r_${objectId.replace(/-/g, '')}" WHERE "workspace_id" = $1 AND "id" = $2`,
      [scope.workspaceId, product.id],
    )) as Array<{ count: number }>;
    const events = (await dataSource.query(
      'SELECT "operation", "snapshot" FROM "solvia_records"."record_outbox" WHERE "workspace_id" = $1 AND "record_id" = $2',
      [scope.workspaceId, product.id],
    )) as Array<{
      operation: string;
      snapshot: Record<string, unknown>;
    }>;

    expect(rows[0]?.count).toBe(0);
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          operation: 'hard-deleted',
          snapshot: expect.objectContaining({
            id: product.id,
          }),
        }),
      ]),
    );
    expect(events[0]?.snapshot).not.toHaveProperty('data');
  });

  it('releases retired required columns while retaining historical values', async () => {
    const context = testContext(scope.workspaceId);
    const legacyObject = await metadata.createObject(scope, {
      name: `retired_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
      label: 'Retired field regression',
      fields: [
        {
          name: 'legacy_code',
          label: 'Legacy code',
          dataType: 'TEXT',
          constraints: { required: true },
        },
      ],
    });
    const field = legacyObject.fields[0]!;
    const oldRecord = await records.create(context, legacyObject.id, {
      data: { legacy_code: 'preserve-me' },
    });

    await metadata.deleteField(scope, legacyObject.id, field.id, field.version);

    await expect(
      records.create(context, legacyObject.id, { data: {} }),
    ).resolves.toMatchObject({ data: {} });
    const column = `f_${field.id.replace(/-/g, '')}`;
    const historical = (await dataSource.query(
      `SELECT "${column}" AS value FROM "solvia_records"."r_${legacyObject.id.replace(/-/g, '')}" WHERE "workspace_id" = $1 AND "id" = $2`,
      [scope.workspaceId, oldRecord.id],
    )) as Array<{ value: string }>;
    expect(historical[0]?.value).toBe('preserve-me');
  });

  it('prevents deleting metadata while physical record schemas still depend on it', async () => {
    const context = testContext(scope.workspaceId);
    const protectedObject = await metadata.createObject(scope, {
      name: `protected_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
      label: 'Protected metadata',
      fields: [{ name: 'title', label: 'Title', dataType: 'TEXT' }],
    });
    const record = await records.create(context, protectedObject.id, {
      data: { title: 'retained' },
    });

    await expect(
      metadata.deleteObject(scope, protectedObject.id, protectedObject.version),
    ).rejects.toMatchObject({ code: 'METADATA_REFERENCED' });
    await expect(
      records.get(context, protectedObject.id, record.id),
    ).resolves.toMatchObject({ data: { title: 'retained' } });
  });

  it('prevents deleting relation metadata while its physical junction state exists', async () => {
    const context = testContext(scope.workspaceId);
    const relation = await metadata.createRelation(scope, categoryObjectId, {
      targetObjectId: objectId,
      sourceName: `products_${randomUUID().replace(/-/g, '').slice(0, 8)}`,
      targetName: `categories_${randomUUID().replace(/-/g, '').slice(0, 8)}`,
      cardinality: 'MANY_TO_MANY',
      required: false,
      onDelete: 'RESTRICT',
    });
    await records.create(context, categoryObjectId, {
      data: { title: 'Materialize relation table' },
      relations: { [relation.sourceName]: [] },
    });

    await expect(
      metadata.deleteRelation(
        scope,
        categoryObjectId,
        relation.id,
        relation.version,
      ),
    ).rejects.toMatchObject({ code: 'METADATA_REFERENCED' });
  });

  it('rejects direct repository calls whose principal and snapshot workspaces differ', async () => {
    const snapshot = await transactionManager.transaction((transaction) =>
      metadata.getSchemaSnapshot(scope, objectId, transaction),
    );
    const foreignWorkspaceId = randomUUID();

    await expect(
      repository.get(
        {} as RecordTransaction,
        testContext(foreignWorkspaceId),
        snapshot,
        randomUUID(),
        [],
        false,
        {},
        new Map(),
      ),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('rejects cursor values that are not real calendar dates', async () => {
    const context = testContext(scope.workspaceId);
    const datedObject = await metadata.createObject(scope, {
      name: `dated_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
      label: 'Dated records',
      fields: [{ name: 'due_date', label: 'Due date', dataType: 'DATE' }],
    });
    await records.create(context, datedObject.id, {
      data: { due_date: '2025-03-01' },
    });
    const field = datedObject.fields[0]!;
    const after = Buffer.from(
      JSON.stringify({
        v: 1,
        value: '2025-02-31',
        id: randomUUID(),
        fieldId: field.id,
        direction: 'ASC',
      }),
    ).toString('base64url');

    await expect(
      records.find(context, datedObject.id, {
        after,
        sort: { field: field.name },
      }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('round-trips JSON, date and timestamp values through PostgreSQL', async () => {
    const context = testContext(scope.workspaceId);
    const typedObject = await metadata.createObject(scope, {
      name: `typed_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
      label: 'Typed values',
      fields: [
        { name: 'due_date', label: 'Due date', dataType: 'DATE' },
        { name: 'occurred_at', label: 'Occurred at', dataType: 'DATETIME' },
        { name: 'attributes', label: 'Attributes', dataType: 'JSON' },
      ],
    });
    const created = await records.create(context, typedObject.id, {
      data: {
        due_date: '2025-03-01',
        occurred_at: '2025-03-01T10:11:12+02:00',
        attributes: { nested: [1, true, null], label: 'Preserved' },
      },
    });
    const later = await records.create(context, typedObject.id, {
      data: {
        due_date: '2025-03-02',
        occurred_at: '2025-03-02T10:11:12Z',
        attributes: {},
      },
    });

    await expect(
      records.get(context, typedObject.id, created.id),
    ).resolves.toMatchObject({
      data: {
        due_date: '2025-03-01',
        occurred_at: '2025-03-01T08:11:12.000Z',
        attributes: { nested: [1, true, null], label: 'Preserved' },
      },
    });
    const firstPage = await records.find(context, typedObject.id, {
      limit: 1,
      sort: { field: 'due_date' },
    });
    expect(firstPage.items[0]?.id).toBe(created.id);
    await expect(
      records.find(context, typedObject.id, {
        limit: 1,
        after: firstPage.nextCursor!,
        sort: { field: 'due_date' },
      }),
    ).resolves.toMatchObject({ items: [{ id: later.id }] });
  });

  it('refuses a required-field change that needs a backfill', async () => {
    await metadata.updateField(scope, objectId, notesFieldId, 1, {
      constraints: { required: true, unique: false },
    });
    await expect(
      records.find(testContext(scope.workspaceId), objectId),
    ).rejects.toMatchObject({ code: 'SCHEMA_MIGRATION_REQUIRED' });
  });
});
