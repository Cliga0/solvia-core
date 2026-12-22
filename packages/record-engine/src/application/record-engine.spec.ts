import {
  MetadataObjectWithChildren,
  MetadataSchemaSnapshot,
} from '@solvia/metadata-engine';

import { RecordEngineError } from '../domain/record-engine.error';
import {
  RECORD_SYSTEM_FIELD_POLICIES,
  RecordAuthorizationConstraints,
  RecordSnapshot,
} from '../domain/record.types';
import {
  RecordAuthorizationPort,
  RecordMetadataProvider,
  RecordOutboxPort,
  RecordRepository,
  RecordTransaction,
} from './record.ports';
import { RecordEngine } from './record-engine';

const workspaceId = 'f3030f09-6e68-4c2c-b6d6-0a4d5f71d050';
const object: MetadataObjectWithChildren = {
  id: '81c68d3d-6804-42c7-9547-07442bb12f41',
  workspaceId,
  universalId: null,
  name: 'product',
  label: 'Product',
  description: null,
  origin: 'custom',
  version: 1,
  createdAt: new Date(0),
  updatedAt: new Date(0),
  fields: [
    {
      id: '86bad240-0058-4ea3-94be-aab19480a671',
      workspaceId,
      objectId: '81c68d3d-6804-42c7-9547-07442bb12f41',
      universalId: null,
      name: 'price',
      label: 'Price',
      dataType: 'NUMBER',
      description: null,
      constraints: { required: true, unique: false, defaultValue: 12 },
      origin: 'custom',
      version: 1,
      createdAt: new Date(0),
      updatedAt: new Date(0),
    },
  ],
  relations: [],
};

const schema: MetadataSchemaSnapshot = {
  workspaceId,
  rootObjectId: object.id,
  objects: [object],
  objectVersionById: { [object.id]: object.version },
};

const record = {
  id: 'ca154d4a-9766-4c6a-bb42-a7b9020b9ed0',
  workspaceId,
  objectId: object.id,
  version: 1,
  createdAt: new Date(0),
  updatedAt: new Date(0),
  deletedAt: null,
  data: { price: 12 },
};

describe('RecordEngine', () => {
  function fixture(
    constraints: RecordAuthorizationConstraints = {},
    authorizeRelatedObject: () => Promise<RecordAuthorizationConstraints> = async () => ({}),
  ) {
    const transaction = {} as RecordTransaction;
    const metadataProvider: jest.Mocked<RecordMetadataProvider> = {
      getSchemaSnapshot: jest.fn().mockResolvedValue(schema),
    };
    const repository: jest.Mocked<RecordRepository> = {
      assertSnapshotCurrent: jest.fn().mockResolvedValue(undefined),
      create: jest.fn().mockResolvedValue(record),
      get: jest.fn().mockResolvedValue(record),
      find: jest.fn().mockResolvedValue({ items: [record], nextCursor: null }),
      aggregate: jest.fn().mockResolvedValue({ groups: [] }),
      update: jest.fn().mockResolvedValue({ ...record, version: 2 }),
      delete: jest
        .fn()
        .mockResolvedValue({ ...record, deletedAt: new Date(1), version: 2 }),
    };
    const authorization: RecordAuthorizationPort = {
      execute: jest.fn(
        async (_context, _objectId, _operation, work) =>
          await work(transaction, {
            constraints,
            authorizeRelatedObject,
          }),
      ),
    };
    const outbox: RecordOutboxPort = {
      append: jest.fn().mockResolvedValue(undefined),
    };
    const engine = new RecordEngine(
      metadataProvider,
      repository,
      authorization,
      outbox,
    );
    const context = { workspaceId, principal: { testPrincipal: true } };
    return {
      engine,
      context,
      metadataProvider,
      repository,
      authorization,
      outbox,
    };
  }

  it('validates metadata values, applies defaults, persists and appends an outbox event', async () => {
    const { engine, context, repository, outbox } = fixture();

    const created = await engine.create(context, object.id, { data: {} });
    expect(created).toMatchObject({
      id: record.id,
      objectId: object.id,
      version: record.version,
      data: { price: 12 },
    });
    expect(created).not.toHaveProperty('workspaceId');
    expect(created).not.toHaveProperty('deletedAt');

    expect(repository.create).toHaveBeenCalledWith(
      expect.anything(),
      context,
      schema,
      { [object.fields[0].id]: 12 },
      [],
      {},
      new Map(),
    );
    expect(outbox.append).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        operation: 'created',
        snapshot: expect.objectContaining({
          id: record.id,
          version: record.version,
        }),
      }),
    );
    const event = (outbox.append as jest.Mock).mock.calls[0]?.[1] as {
      snapshot: Record<string, unknown>;
    };
    expect(event.snapshot).not.toHaveProperty('data');
  });

  it('rejects a missing or malformed execution principal before metadata access', async () => {
    const { engine, metadataProvider } = fixture();

    await expect(
      engine.get(
        {
          workspaceId,
          principal: null,
        },
        object.id,
        record.id,
      ),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(metadataProvider.getSchemaSnapshot).not.toHaveBeenCalled();
  });

  it('declares system field exposure, query and internal-use policy explicitly', async () => {
    expect(RECORD_SYSTEM_FIELD_POLICIES.id).toMatchObject({
      classification: 'PUBLIC_SYSTEM',
      readable: true,
      projectable: true,
      filterable: false,
      sortable: false,
      writable: false,
      internalUse: true,
    });
    expect(RECORD_SYSTEM_FIELD_POLICIES.workspaceId).toMatchObject({
      classification: 'RESTRICTED_SYSTEM',
      readable: false,
      projectable: false,
      filterable: false,
      sortable: false,
      writable: false,
      internalUse: true,
    });
    expect(RECORD_SYSTEM_FIELD_POLICIES.deletedAt).toMatchObject({
      classification: 'INTERNAL_SYSTEM',
      readable: false,
      projectable: false,
      filterable: false,
      sortable: false,
      writable: false,
      internalUse: true,
    });
  });

  it('refuses projection of restricted system fields and omits them from public results', async () => {
    const { engine, context, repository } = fixture();
    await expect(
      engine.get(context, object.id, record.id, { fields: ['workspaceId'] }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(repository.get).not.toHaveBeenCalled();

    const visible = await engine.get(context, object.id, record.id);
    expect(visible).toMatchObject({ id: record.id, version: record.version });
    expect(visible).not.toHaveProperty('workspaceId');
    expect(visible).not.toHaveProperty('deletedAt');
  });

  it('omits internal system fields from lists as well as direct reads', async () => {
    const { engine, context } = fixture();
    const page = await engine.find(context, object.id);
    expect(page.items[0]).toMatchObject({ id: record.id, objectId: object.id });
    expect(page.items[0]).not.toHaveProperty('workspaceId');
    expect(page.items[0]).not.toHaveProperty('deletedAt');
  });

  it('requires explicit PDP field grants for aggregation and grouping', async () => {
    const denied = fixture();
    await expect(
      denied.engine.aggregate(denied.context, object.id, {
        operations: [{ operation: 'SUM', field: 'price' }],
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(denied.repository.aggregate).not.toHaveBeenCalled();

    const allowed = fixture({
      readableFieldIds: [object.fields[0]!.id],
      aggregatableFieldIds: [object.fields[0]!.id],
      groupableFieldIds: [object.fields[0]!.id],
    });
    await expect(
      allowed.engine.aggregate(allowed.context, object.id, {
        operations: [{ operation: 'SUM', field: 'price', as: 'total' }],
        groupBy: ['price'],
      }),
    ).resolves.toEqual({ groups: [] });
    expect(allowed.repository.aggregate).toHaveBeenCalledWith(
      expect.anything(),
      allowed.context,
      schema,
      expect.objectContaining({
        operations: [
          expect.objectContaining({ operation: 'SUM', alias: 'total' }),
        ],
        groupBy: [object.fields[0]],
      }),
      expect.objectContaining({
        aggregatableFieldIds: [object.fields[0]!.id],
        groupableFieldIds: [object.fields[0]!.id],
      }),
    );

    const filterRestricted = fixture({
      readableFieldIds: [object.fields[0]!.id],
      filterableFieldIds: [],
      aggregatableFieldIds: [object.fields[0]!.id],
    });
    await expect(
      filterRestricted.engine.aggregate(filterRestricted.context, object.id, {
        operations: [{ operation: 'SUM', field: 'price' }],
        filter: { price: { gte: 0 } },
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(filterRestricted.repository.aggregate).not.toHaveBeenCalled();

    const aggregateOnly = fixture({
      readableFieldIds: [object.fields[0]!.id],
      aggregatableFieldIds: [object.fields[0]!.id],
      groupableFieldIds: [],
    });
    await expect(
      aggregateOnly.engine.aggregate(aggregateOnly.context, object.id, {
        operations: [{ operation: 'SUM', field: 'price' }],
      }),
    ).resolves.toEqual({ groups: [] });
    await expect(
      aggregateOnly.engine.aggregate(aggregateOnly.context, object.id, {
        operations: [{ operation: 'SUM', field: 'price' }],
        groupBy: ['price'],
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });

    const hiddenAggregateField = fixture({
      readableFieldIds: [],
      aggregatableFieldIds: [object.fields[0]!.id],
    });
    await expect(
      hiddenAggregateField.engine.aggregate(
        hiddenAggregateField.context,
        object.id,
        { operations: [{ operation: 'SUM', field: 'price' }] },
      ),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(hiddenAggregateField.repository.aggregate).not.toHaveBeenCalled();
  });

  it('runs bulk updates through one authorization transaction and aborts on a denied target', async () => {
    const constraints = {
      writableFieldIds: [object.fields[0]!.id],
      recordFilter: {
        op: 'eq' as const,
        path: ['record', object.fields[0]!.id],
        value: 12,
      },
    };
    const { engine, context, repository, authorization } = fixture(constraints);
    (repository.update as jest.Mock)
      .mockResolvedValueOnce({ ...record, version: 2 })
      .mockRejectedValueOnce(
        new RecordEngineError('NOT_FOUND', 'Record was not found'),
      );

    await expect(
      engine.bulkUpdate(context, object.id, [
        {
          recordId: record.id,
          expectedVersion: 1,
          input: { data: { price: 15 } },
        },
        {
          recordId: 'da154d4a-9766-4c6a-bb42-a7b9020b9ed0',
          expectedVersion: 1,
          input: { data: { price: 16 } },
        },
      ]),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(authorization.execute).toHaveBeenCalledTimes(1);
    expect(repository.update).toHaveBeenCalledTimes(2);
  });

  it('does not bypass the authorization port on a direct Record Engine call', async () => {
    const { context, repository, metadataProvider, outbox } = fixture();
    const deniedAuthorization: RecordAuthorizationPort = {
      execute: jest.fn(async () => {
        throw new RecordEngineError('FORBIDDEN', 'No applicable grant');
      }),
    };
    const engine = new RecordEngine(
      metadataProvider,
      repository,
      deniedAuthorization,
      outbox,
    );

    await expect(
      engine.create(context, object.id, { data: { price: 12 } }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(deniedAuthorization.execute).toHaveBeenCalledWith(
      context,
      object.id,
      'create',
      expect.any(Function),
    );
    expect(repository.create).not.toHaveBeenCalled();
  });

  it('returns only identifiers from bulk delete and never exposes deleted data', async () => {
    const { engine, context, repository } = fixture();
    await expect(
      engine.bulkDelete(context, object.id, [
        { recordId: record.id, expectedVersion: 1 },
      ]),
    ).resolves.toEqual({ affected: 1, recordIds: [record.id] });
    expect(repository.delete).toHaveBeenCalledTimes(1);
  });

  it('rejects malformed runtime principals and snapshots before repository access', async () => {
    const { engine, context, metadataProvider, repository } = fixture();

    await expect(
      engine.get(null as unknown as typeof context, object.id, record.id),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      engine.get(
        { ...context, actorId: 'x'.repeat(201) },
        object.id,
        record.id,
      ),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });

    metadataProvider.getSchemaSnapshot.mockResolvedValueOnce({
      ...schema,
      workspaceId: 'e05070ec-2a3f-465f-af18-8e3a08ce5d77',
    });
    await expect(
      engine.get(context, object.id, record.id),
    ).rejects.toMatchObject({ code: 'INVALID_METADATA' });
    expect(repository.get).not.toHaveBeenCalled();
  });

  it('checks expected versions and writes the updated snapshot to the outbox', async () => {
    const { engine, context, repository, outbox } = fixture();
    repository.get.mockResolvedValueOnce({
      ...record,
      version: 2,
      data: { price: 18 },
    });

    await expect(
      engine.update(context, object.id, record.id, 1, { data: { price: 18 } }),
    ).resolves.toMatchObject({ version: 2 });
    expect(repository.update).toHaveBeenCalledWith(
      expect.anything(),
      context,
      schema,
      record.id,
      1,
      { [object.fields[0].id]: 18 },
      [],
      {},
      new Map(),
    );
    expect(outbox.append).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ operation: 'updated', recordVersion: 2 }),
    );
    expect(repository.get).toHaveBeenCalledWith(
      expect.anything(),
      context,
      schema,
      record.id,
      ['price'],
      false,
      {},
      new Map(),
    );
  });

  it('rejects invalid versions and metadata identifiers as domain errors', async () => {
    const { engine, context } = fixture();

    await expect(
      engine.update(context, object.id, record.id, 0, { data: { price: 18 } }),
    ).rejects.toBeInstanceOf(RecordEngineError);
    await expect(
      engine.get(context, 'bad-id', record.id),
    ).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });

  it('applies row and field constraints before returning records', async () => {
    const readableFieldIds = [object.fields[0].id];
    const constraints: RecordAuthorizationConstraints = {
      readableFieldIds,
      recordFilter: {
        op: 'eq',
        path: ['record', object.fields[0].name],
        value: 12,
      },
    };
    const { engine, context, repository } = fixture(constraints);

    await expect(
      engine.get(context, object.id, record.id),
    ).resolves.toMatchObject({
      data: { price: 12 },
    });
    expect(repository.get).toHaveBeenNthCalledWith(
      1,
      expect.anything(),
      context,
      schema,
      record.id,
      ['price'],
      false,
      expect.objectContaining({
        readableFieldIds,
        recordFilter: {
          op: 'eq',
          path: ['record', object.fields[0].id],
          value: 12,
        },
      }),
      new Map(),
    );
  });

  it('applies readable field allowlists before pagination and rejects filtered or sorted hidden fields', async () => {
    const constraints: RecordAuthorizationConstraints = {
      readableFieldIds: [object.fields[0].id],
    };
    const { engine, context, repository } = fixture(constraints);

    await engine.find(context, object.id);
    const plan = (repository.find as jest.Mock).mock.calls[0]?.[3] as {
      fields: Array<{ id: string }>;
    };
    expect(plan.fields.map((field) => field.id)).toEqual([object.fields[0].id]);
    expect(repository.find).toHaveBeenCalledWith(
      expect.anything(),
      context,
      schema,
      expect.anything(),
      constraints,
    );

    const restricted = fixture({ readableFieldIds: [] });
    await expect(
      restricted.engine.find(restricted.context, object.id, {
        sort: { field: 'price' },
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      restricted.engine.find(restricted.context, object.id, {
        filter: { price: { gt: 0 } },
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(restricted.repository.find).not.toHaveBeenCalled();
  });

  it('enforces explicit filter and sort field allowlists independently of projection', async () => {
    const { engine, context, repository } = fixture({
      readableFieldIds: [object.fields[0]!.id],
      filterableFieldIds: [],
      sortableFieldIds: [],
    });

    await expect(
      engine.find(context, object.id, { filter: { price: { gt: 0 } } }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      engine.find(context, object.id, { sort: { field: 'price' } }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      engine.get(context, object.id, record.id, { fields: ['price'] }),
    ).resolves.toMatchObject({ data: { price: 12 } });
    expect(repository.find).not.toHaveBeenCalled();

    const explicitlyAllowed = fixture({
      readableFieldIds: [object.fields[0]!.id],
      filterableFieldIds: [object.fields[0]!.id],
      sortableFieldIds: [object.fields[0]!.id],
    });
    await expect(
      explicitlyAllowed.engine.find(explicitlyAllowed.context, object.id, {
        filter: { price: { gt: 0 } },
      }),
    ).resolves.toMatchObject({ items: [{ id: record.id }] });
    await expect(
      explicitlyAllowed.engine.find(explicitlyAllowed.context, object.id, {
        sort: { field: 'price' },
      }),
    ).resolves.toMatchObject({ items: [{ id: record.id }] });
    expect(explicitlyAllowed.repository.find).toHaveBeenCalledTimes(2);

    const operationGrantWithoutRead = fixture({
      readableFieldIds: [],
      filterableFieldIds: [object.fields[0]!.id],
      sortableFieldIds: [object.fields[0]!.id],
    });
    await expect(
      operationGrantWithoutRead.engine.find(
        operationGrantWithoutRead.context,
        object.id,
        { filter: { price: { gt: 0 } } },
      ),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(operationGrantWithoutRead.repository.find).not.toHaveBeenCalled();
  });

  it('preserves the historical readable-field fallback when filter and sort allowlists are absent', async () => {
    const { engine, context, repository } = fixture({
      readableFieldIds: [object.fields[0]!.id],
    });

    await expect(
      engine.find(context, object.id, {
        filter: { price: { gt: 0 } },
      }),
    ).resolves.toMatchObject({ items: [{ id: record.id }] });
    await expect(
      engine.find(context, object.id, { sort: { field: 'price' } }),
    ).resolves.toMatchObject({ items: [{ id: record.id }] });
    expect(repository.find).toHaveBeenCalledTimes(2);
  });

  it('rejects mixed permitted and forbidden filters before repository execution', async () => {
    const privateField = {
      ...object.fields[0]!,
      id: '9fc11419-66aa-4bea-8328-e57c1708625a',
      name: 'privatePrice',
    };
    const extendedObject = {
      ...object,
      fields: [...object.fields, privateField],
    };
    const extendedSchema = { ...schema, objects: [extendedObject] };
    const { engine, context, repository, metadataProvider } = fixture({
      readableFieldIds: [object.fields[0]!.id],
      filterableFieldIds: [object.fields[0]!.id],
    });
    metadataProvider.getSchemaSnapshot.mockResolvedValue(extendedSchema);

    await expect(
      engine.find(context, object.id, {
        filter: {
          price: { gt: 0 },
          privatePrice: { gt: 0 },
        },
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(repository.find).not.toHaveBeenCalled();
  });

  it('rejects restricted system fields in filters, sorts, aggregation, and grouping', async () => {
    const { engine, context, repository } = fixture({ readableFieldIds: [] });

    await expect(
      engine.find(context, object.id, {
        filter: { workspaceId: workspaceId },
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      engine.find(context, object.id, { sort: { field: 'deletedAt' } }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      engine.aggregate(context, object.id, {
        operations: [{ operation: 'MAX', field: 'deletedAt' }],
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      engine.aggregate(context, object.id, {
        operations: [{ operation: 'COUNT' }],
        groupBy: ['workspaceId'],
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(repository.find).not.toHaveBeenCalled();
    expect(repository.aggregate).not.toHaveBeenCalled();
  });

  it('rejects writes to fields outside the decision allowlist', async () => {
    const { engine, context, repository } = fixture({ writableFieldIds: [] });

    await expect(
      engine.update(context, object.id, record.id, 1, {
        data: { price: 18 },
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(repository.update).not.toHaveBeenCalled();
  });

  it('denies forbidden fields before validating their values or query operators', async () => {
    const restricted = fixture({ writableFieldIds: [], readableFieldIds: [] });

    await expect(
      restricted.engine.update(restricted.context, object.id, record.id, 1, {
        data: { price: 'not-a-number' },
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      restricted.engine.find(restricted.context, object.id, {
        filter: { price: { contains: 'schema-probe' } },
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(restricted.repository.update).not.toHaveBeenCalled();
    expect(restricted.repository.find).not.toHaveBeenCalled();
  });

  it('does not disclose or accept field names outside an explicit allowlist', async () => {
    const restricted = fixture({
      readableFieldIds: [],
      writableFieldIds: [],
    });

    await expect(
      restricted.engine.get(restricted.context, object.id, record.id, {
        fields: ['guessed_field'],
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      restricted.engine.find(restricted.context, object.id, {
        filter: { guessed_field: 'value' },
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      restricted.engine.find(restricted.context, object.id, {
        sort: { field: 'guessed_field' },
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      restricted.engine.update(restricted.context, object.id, record.id, 1, {
        data: { guessed_field: 'value' },
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(restricted.repository.get).not.toHaveBeenCalled();
    expect(restricted.repository.find).not.toHaveBeenCalled();
    expect(restricted.repository.update).not.toHaveBeenCalled();
  });

  it('denies creation when an inaccessible required field has no default', async () => {
    const requiredFieldObject: MetadataObjectWithChildren = {
      ...object,
      fields: [
        {
          ...object.fields[0]!,
          constraints: { required: true, unique: false },
        },
      ],
    };
    const requiredFieldSnapshot: MetadataSchemaSnapshot = {
      ...schema,
      objects: [requiredFieldObject],
    };
    const restricted = fixture({ writableFieldIds: [] });
    restricted.metadataProvider.getSchemaSnapshot.mockResolvedValue(
      requiredFieldSnapshot,
    );

    await expect(
      restricted.engine.create(restricted.context, object.id, { data: {} }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(restricted.repository.create).not.toHaveBeenCalled();
  });

  it('does not return record fields when the write succeeded but read is denied', async () => {
    const { engine, context, repository } = fixture({}, async () => {
      throw new RecordEngineError('FORBIDDEN', 'No read grant');
    });

    await expect(
      engine.create(context, object.id, { data: {} }),
    ).resolves.toMatchObject({ data: {} });
    expect(repository.create).toHaveBeenCalledTimes(1);
  });

  it('does not return updated fields when the write succeeds but read is denied', async () => {
    const { engine, context, repository } = fixture({}, async () => {
      throw new RecordEngineError('FORBIDDEN', 'No read grant');
    });

    await expect(
      engine.update(context, object.id, record.id, 1, {
        data: { price: 18 },
      }),
    ).resolves.toMatchObject({ data: {} });
    expect(repository.update).toHaveBeenCalledTimes(1);
    expect(repository.get).not.toHaveBeenCalled();
  });

  it('re-reads an updated record through the read field allowlist', async () => {
    const { engine, context, repository } = fixture({}, async () => ({
      readableFieldIds: [],
    }));

    await expect(
      engine.update(context, object.id, record.id, 1, {
        data: { price: 18 },
      }),
    ).resolves.toMatchObject({ data: {} });
    expect(repository.get).toHaveBeenCalledWith(
      expect.anything(),
      context,
      schema,
      record.id,
      [],
      false,
      { readableFieldIds: [] },
      new Map(),
    );
  });

  it('requires explicit relation authorization before resolving linked records', async () => {
    const { context } = fixture({});
    const relationSchema: MetadataSchemaSnapshot = {
      ...schema,
      objects: [
        {
          ...object,
          relations: [
            {
              id: 'a14fd53a-20a0-4d34-9fe9-12c4904a0a2b',
              workspaceId,
              universalId: null,
              sourceObjectId: object.id,
              targetObjectId: object.id,
              sourceName: 'children',
              targetName: 'parent',
              cardinality: 'ONE_TO_MANY',
              required: false,
              onDelete: 'SET_NULL',
              origin: 'custom',
              version: 1,
              createdAt: new Date(0),
              updatedAt: new Date(0),
            },
          ],
        },
      ],
    };
    const metadataProvider = {
      getSchemaSnapshot: jest.fn().mockResolvedValue(relationSchema),
    } as unknown as RecordMetadataProvider;
    const repository = {
      assertSnapshotCurrent: jest.fn(),
      create: jest.fn(),
      get: jest.fn(),
      find: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    } as unknown as jest.Mocked<RecordRepository>;
    const authorization: RecordAuthorizationPort = {
      execute: async (_context, _objectId, _operation, work) =>
        await work({} as RecordTransaction, {
          constraints: {},
          authorizeRelatedObject: async () => ({}),
        }),
    };
    const relationEngine = new RecordEngine(
      metadataProvider,
      repository,
      authorization,
      { append: jest.fn() },
    );

    await expect(
      relationEngine.get(context, object.id, record.id, {
        includeRelations: true,
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      relationEngine.create(context, object.id, {
        data: {},
        relations: { children: ['not-a-uuid'] },
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      relationEngine.update(context, object.id, record.id, 1, {
        data: {},
        relations: { children: ['not-a-uuid'] },
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      relationEngine.update(context, object.id, record.id, 1, {
        data: {},
        relations: { guessed_relation: ['not-a-uuid'] },
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(repository.get).not.toHaveBeenCalled();
    expect(repository.create).not.toHaveBeenCalled();
    expect(repository.update).not.toHaveBeenCalled();
  });

  it('returns only the relation projection authorized and loaded by the repository', async () => {
    const context = { workspaceId, principal: { testPrincipal: true } };
    const relationId = 'a14fd53a-20a0-4d34-9fe9-12c4904a0a2b';
    const related = {
      ...record,
      id: 'ba154d4a-9766-4c6a-bb42-a7b9020b9ed0',
    };
    const relationSchema: MetadataSchemaSnapshot = {
      ...schema,
      objects: [
        {
          ...object,
          relations: [
            {
              id: relationId,
              workspaceId,
              universalId: null,
              sourceObjectId: object.id,
              targetObjectId: object.id,
              sourceName: 'children',
              targetName: 'parent',
              cardinality: 'ONE_TO_MANY',
              required: false,
              onDelete: 'SET_NULL',
              origin: 'custom',
              version: 1,
              createdAt: new Date(0),
              updatedAt: new Date(0),
            },
          ],
        },
      ],
    };
    const metadataProvider = {
      getSchemaSnapshot: jest.fn().mockResolvedValue(relationSchema),
    } as unknown as RecordMetadataProvider;
    const repository = {
      assertSnapshotCurrent: jest.fn().mockResolvedValue(undefined),
      create: jest.fn(),
      get: jest.fn().mockResolvedValue({
        ...record,
        relations: { children: [related] },
      }),
      find: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    } as unknown as jest.Mocked<RecordRepository>;
    const authorization: RecordAuthorizationPort = {
      execute: async (_context, _objectId, _operation, work) =>
        await work({} as RecordTransaction, {
          constraints: { relationIds: [relationId] },
          authorizeRelatedObject: async () => ({}),
        }),
    };
    const relationEngine = new RecordEngine(
      metadataProvider,
      repository,
      authorization,
      { append: jest.fn() },
    );

    await expect(
      relationEngine.get(context, object.id, record.id, {
        includeRelations: true,
      }),
    ).resolves.toMatchObject({
      relations: { children: [{ id: related.id }] },
    });
    expect(repository.get).toHaveBeenCalledTimes(1);
    expect(repository.get).toHaveBeenCalledWith(
      expect.anything(),
      context,
      relationSchema,
      record.id,
      ['price'],
      true,
      { relationIds: [relationId] },
      new Map([[relationId, {}]]),
    );
  });

  it('passes target read constraints to deletion so linked records are checked before detaching', async () => {
    const relationId = 'a14fd53a-20a0-4d34-9fe9-12c4904a0a2b';
    const relationSchema: MetadataSchemaSnapshot = {
      ...schema,
      objects: [
        {
          ...object,
          relations: [
            {
              id: relationId,
              workspaceId,
              universalId: null,
              sourceObjectId: object.id,
              targetObjectId: object.id,
              sourceName: 'children',
              targetName: 'parent',
              cardinality: 'ONE_TO_MANY',
              required: false,
              onDelete: 'SET_NULL',
              origin: 'custom',
              version: 1,
              createdAt: new Date(0),
              updatedAt: new Date(0),
            },
          ],
        },
      ],
    };
    const metadataProvider = {
      getSchemaSnapshot: jest.fn().mockResolvedValue(relationSchema),
    } as unknown as RecordMetadataProvider;
    const repository = {
      assertSnapshotCurrent: jest.fn().mockResolvedValue(undefined),
      create: jest.fn(),
      get: jest.fn(),
      find: jest.fn(),
      update: jest.fn(),
      delete: jest.fn().mockResolvedValue(record),
    } as unknown as jest.Mocked<RecordRepository>;
    const relatedConstraints = {
      readableFieldIds: [object.fields[0]!.id],
      recordFilter: {
        op: 'eq' as const,
        path: ['record', object.fields[0]!.id],
        value: 12,
      },
    };
    const authorization: RecordAuthorizationPort = {
      execute: async (_context, _objectId, _operation, work) =>
        await work({} as RecordTransaction, {
          constraints: { relationIds: [relationId] },
          authorizeRelatedObject: async (relatedObjectId) => {
            expect(relatedObjectId).toBe(object.id);
            return relatedConstraints;
          },
        }),
    };
    const engine = new RecordEngine(
      metadataProvider,
      repository,
      authorization,
      { append: jest.fn() },
    );
    const context = { workspaceId, principal: { testPrincipal: true } };

    await engine.delete(context, object.id, record.id, record.version, 'soft');

    expect(repository.delete).toHaveBeenCalledWith(
      expect.anything(),
      context,
      relationSchema,
      record.id,
      record.version,
      'soft',
      { relationIds: [relationId] },
      new Map([[relationId, relatedConstraints]]),
    );
  });

  it('authorizes each nested relation hop and applies target field constraints', async () => {
    const rootId = '50000000-0000-4000-8000-000000000001';
    const middleId = '50000000-0000-4000-8000-000000000002';
    const leafId = '50000000-0000-4000-8000-000000000003';
    const rootRelationId = '60000000-0000-4000-8000-000000000001';
    const nestedRelationId = '60000000-0000-4000-8000-000000000002';
    const relation = (
      id: string,
      sourceObjectId: string,
      targetObjectId: string,
      sourceName: string,
      targetName: string,
    ) => ({
      id,
      workspaceId,
      universalId: null,
      sourceObjectId,
      targetObjectId,
      sourceName,
      targetName,
      cardinality: 'MANY_TO_ONE' as const,
      required: false,
      onDelete: 'RESTRICT' as const,
      origin: 'custom' as const,
      version: 1,
      createdAt: new Date(0),
      updatedAt: new Date(0),
    });
    const rootRelation = relation(
      rootRelationId,
      rootId,
      middleId,
      'profile',
      'root',
    );
    const nestedRelation = relation(
      nestedRelationId,
      middleId,
      leafId,
      'company',
      'members',
    );
    const rootObject: MetadataObjectWithChildren = {
      ...object,
      id: rootId,
      fields: [],
      relations: [rootRelation],
    };
    const middleObject: MetadataObjectWithChildren = {
      ...object,
      id: middleId,
      fields: [],
      relations: [rootRelation, nestedRelation],
    };
    const leafObject: MetadataObjectWithChildren = {
      ...object,
      id: leafId,
      fields: [],
      relations: [nestedRelation],
    };
    const rootSnapshot: MetadataSchemaSnapshot = {
      workspaceId,
      rootObjectId: rootId,
      objects: [rootObject, middleObject],
      objectVersionById: { [rootId]: 1, [middleId]: 1 },
    };
    const middleSnapshot: MetadataSchemaSnapshot = {
      workspaceId,
      rootObjectId: middleId,
      objects: [rootObject, middleObject, leafObject],
      objectVersionById: { [rootId]: 1, [middleId]: 1, [leafId]: 1 },
    };
    const rootRecord: typeof record = { ...record, objectId: rootId };
    const middleRecord: typeof record = { ...record, objectId: middleId };
    const leafRecord: typeof record = { ...record, objectId: leafId };
    const metadataProvider: jest.Mocked<RecordMetadataProvider> = {
      getSchemaSnapshot: jest.fn(async (_scope, objectId, _transaction) =>
        objectId === rootId ? rootSnapshot : middleSnapshot,
      ),
    };
    const repository: jest.Mocked<RecordRepository> = {
      assertSnapshotCurrent: jest.fn().mockResolvedValue(undefined),
      create: jest.fn(),
      get: jest.fn<
        Promise<RecordSnapshot | null>,
        Parameters<RecordRepository['get']>
      >(
        async (
          _transaction,
          _context,
          currentSnapshot,
          _recordId,
          _fields,
          _includeRelations,
          _constraints,
          _relatedConstraints,
        ): Promise<RecordSnapshot | null> =>
          currentSnapshot.rootObjectId === rootId
            ? { ...rootRecord, relations: { profile: [middleRecord] } }
            : { ...middleRecord, relations: { company: [leafRecord] } },
      ),
      find: jest.fn(),
      aggregate: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    };
    let nestedRelationAllowed = true;
    const authorization: RecordAuthorizationPort = {
      execute: async (_context, _objectId, _operation, work) =>
        await work({} as RecordTransaction, {
          constraints: { relationIds: [rootRelationId] },
          authorizeRelatedObject: async (relatedObjectId) => {
            if (relatedObjectId === middleId) {
              return {
                relationIds: nestedRelationAllowed ? [nestedRelationId] : [],
                readableFieldIds: [],
              };
            }
            return { readableFieldIds: [] };
          },
        }),
    };
    const engine = new RecordEngine(
      metadataProvider,
      repository,
      authorization,
      { append: jest.fn() },
    );
    const context = { workspaceId, principal: { testPrincipal: true } };

    await expect(
      engine.get(context, rootId, record.id, {
        includeRelations: { profile: { company: true } },
      }),
    ).resolves.toMatchObject({
      relations: {
        profile: [
          {
            id: middleRecord.id,
            data: {},
            relations: { company: [{ id: leafRecord.id, data: {} }] },
          },
        ],
      },
    });
    expect(repository.get).toHaveBeenCalledTimes(2);
    expect(repository.get).toHaveBeenLastCalledWith(
      expect.anything(),
      context,
      middleSnapshot,
      middleRecord.id,
      [],
      true,
      { relationIds: [nestedRelationId], readableFieldIds: [] },
      new Map([[nestedRelationId, { readableFieldIds: [] }]]),
    );

    nestedRelationAllowed = false;
    await expect(
      engine.get(context, rootId, record.id, {
        includeRelations: { profile: { company: true } },
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});
