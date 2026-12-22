import { MetadataEngine } from './metadata-engine';
import {
  METADATA_TRANSACTION_BRAND,
  MetadataRepository,
  MetadataTransaction,
} from './metadata.repository';
import {
  type MetadataAuthorizationPort,
  type MetadataAuthorizationRequest,
} from './metadata-authorization';
import {
  MetadataObjectWithChildren,
  MetadataScope,
} from '../domain/metadata.types';
const workspaceId = 'f3030f09-6e68-4c2c-b6d6-0a4d5f71d050';
const objectId = '81c68d3d-6804-42c7-9547-07442bb12f41';

const customObject: MetadataObjectWithChildren = {
  id: objectId,
  workspaceId,
  universalId: null,
  name: 'product',
  label: 'Product',
  description: null,
  origin: 'custom',
  version: 1,
  createdAt: new Date('2026-12-01T00:00:00.000Z'),
  updatedAt: new Date('2026-12-01T00:00:00.000Z'),
  fields: [],
  relations: [],
};

describe('MetadataEngine', () => {
  let repository: jest.Mocked<MetadataRepository>;
  let engine: MetadataEngine;
  let authorization: MetadataAuthorizationPort;
  let authorizationRequests: MetadataAuthorizationRequest[];
  const transaction = { [METADATA_TRANSACTION_BRAND]: true as const };

  beforeEach(() => {
    repository = {
      createObject: jest.fn().mockResolvedValue(customObject),
      getObject: jest.fn().mockResolvedValue(customObject),
      getSchemaSnapshot: jest.fn(),
      listObjects: jest.fn(),
      updateObject: jest.fn(),
      deleteObject: jest.fn(),
      createField: jest.fn(),
      getField: jest.fn(),
      listFields: jest.fn(),
      updateField: jest.fn(),
      deleteField: jest.fn(),
      createRelation: jest.fn(),
      getRelation: jest.fn(),
      listRelations: jest.fn(),
      updateRelation: jest.fn(),
      deleteRelation: jest.fn(),
    };
    authorizationRequests = [];
    authorization = {
      execute: async <T>(
        requests: readonly MetadataAuthorizationRequest[],
        operation: (transaction: MetadataTransaction) => Promise<T>,
      ) => {
        authorizationRequests.push(...requests);
        return await operation(transaction);
      },
    };
    engine = new MetadataEngine(repository, authorization);
  });

  it('creates a custom object and its initial fields as one repository command', async () => {
    const input = {
      name: 'product',
      label: 'Product',
      fields: [
        {
          name: 'price',
          label: 'Price',
          dataType: 'NUMBER',
          constraints: { minimum: 0, required: true },
        },
      ],
    };

    await engine.createObject({ workspaceId }, input);

    expect(repository.createObject).toHaveBeenCalledWith(
      { workspaceId },
      expect.objectContaining({
        origin: 'custom',
        universalId: null,
        fields: [
          expect.objectContaining({
            name: 'price',
            origin: 'custom',
            universalId: null,
          }),
        ],
      }),
      transaction,
    );
    expect(authorizationRequests.map(({ action }) => action)).toEqual([
      'metadata.object.create',
      'metadata.field.create',
    ]);
  });

  it('fails closed when the authorization boundary denies object creation', async () => {
    const denied = new MetadataEngine(repository, {
      execute: async () => {
        throw new Error('metadata permission denied');
      },
    });

    await expect(
      denied.createObject(
        { workspaceId },
        {
          name: 'blocked',
          label: 'Blocked',
          fields: [],
        },
        { forged: true },
      ),
    ).rejects.toThrow('metadata permission denied');
    expect(repository.createObject).not.toHaveBeenCalled();
  });

  it('returns a coherent schema snapshot through the repository port', async () => {
    const snapshot = {
      workspaceId,
      rootObjectId: objectId,
      objects: [customObject],
      objectVersionById: { [objectId]: customObject.version },
    };
    repository.getSchemaSnapshot.mockResolvedValue(snapshot);

    await expect(
      engine.getSchemaSnapshot({ workspaceId }, objectId, transaction),
    ).resolves.toEqual(snapshot);
    expect(repository.getSchemaSnapshot).toHaveBeenCalledWith(
      { workspaceId },
      objectId,
      transaction,
    );
  });

  it('rejects malformed scope before requesting a schema snapshot', async () => {
    await expect(
      engine.getSchemaSnapshot(
        { workspaceId: 'not-a-uuid' },
        objectId,
        transaction,
      ),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(repository.getSchemaSnapshot).not.toHaveBeenCalled();
  });

  it('rejects incompatible field constraints before persistence', async () => {
    await expect(
      engine.createObject(
        { workspaceId },
        {
          name: 'product',
          label: 'Product',
          fields: [
            {
              name: 'price',
              label: 'Price',
              dataType: 'NUMBER',
              constraints: { minLength: 1 },
            },
          ],
        },
      ),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });

    expect(repository.createObject).not.toHaveBeenCalled();
  });

  it('rejects defaults that violate the field constraints', async () => {
    await expect(
      engine.createObject(
        { workspaceId },
        {
          name: 'product',
          label: 'Product',
          fields: [
            {
              name: 'sku',
              label: 'SKU',
              dataType: 'TEXT',
              constraints: { minLength: 4, defaultValue: 'ab' },
            },
          ],
        },
      ),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(repository.createObject).not.toHaveBeenCalled();
  });

  it('rejects a null default for a required field', async () => {
    await expect(
      engine.createObject(
        { workspaceId },
        {
          name: 'product',
          label: 'Product',
          fields: [
            {
              name: 'sku',
              label: 'SKU',
              dataType: 'TEXT',
              constraints: { required: true, defaultValue: null },
            },
          ],
        },
      ),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(repository.createObject).not.toHaveBeenCalled();
  });

  it('bounds raw description input before trimming it', async () => {
    await expect(
      engine.createObject(
        { workspaceId },
        {
          name: 'product',
          label: 'Product',
          description: ' '.repeat(10_001),
        },
      ),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(repository.createObject).not.toHaveBeenCalled();
  });

  it('rejects impossible calendar dates in DATETIME defaults', async () => {
    await expect(
      engine.createObject(
        { workspaceId },
        {
          name: 'product',
          label: 'Product',
          fields: [
            {
              name: 'created_on',
              label: 'Created on',
              dataType: 'DATETIME',
              constraints: { defaultValue: '2026-02-31T12:00:00Z' },
            },
          ],
        },
      ),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });

    expect(repository.createObject).not.toHaveBeenCalled();
  });

  it('rejects excessively deep JSON defaults as domain validation errors', async () => {
    let defaultValue: unknown = 'value';

    for (let depth = 0; depth < 1_000; depth += 1) {
      defaultValue = [defaultValue];
    }

    await expect(
      engine.createObject(
        { workspaceId },
        {
          name: 'product',
          label: 'Product',
          fields: [
            {
              name: 'settings',
              label: 'Settings',
              dataType: 'JSON',
              constraints: { defaultValue },
            },
          ],
        },
      ),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });

    expect(repository.createObject).not.toHaveBeenCalled();
  });

  it('rejects oversized JSON defaults before persistence', async () => {
    await expect(
      engine.createObject(
        { workspaceId },
        {
          name: 'product',
          label: 'Product',
          fields: [
            {
              name: 'settings',
              label: 'Settings',
              dataType: 'JSON',
              constraints: { defaultValue: 'x'.repeat(17_000) },
            },
          ],
        },
      ),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });

    expect(repository.createObject).not.toHaveBeenCalled();
  });

  it('bounds enum size and value lengths', async () => {
    await expect(
      engine.createObject(
        { workspaceId },
        {
          name: 'product',
          label: 'Product',
          fields: [
            {
              name: 'status',
              label: 'Status',
              dataType: 'ENUM',
              constraints: {
                allowedValues: Array.from({ length: 101 }, (_, i) => `v${i}`),
              },
            },
          ],
        },
      ),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });

    await expect(
      engine.createObject(
        { workspaceId },
        {
          name: 'product',
          label: 'Product',
          fields: [
            {
              name: 'status',
              label: 'Status',
              dataType: 'ENUM',
              constraints: { allowedValues: ['v'.repeat(256)] },
            },
          ],
        },
      ),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });

    expect(repository.createObject).not.toHaveBeenCalled();
  });

  it('requires allowed values for enum fields and validates their defaults', async () => {
    await expect(
      engine.createObject(
        { workspaceId },
        {
          name: 'product',
          label: 'Product',
          fields: [{ name: 'status', label: 'Status', dataType: 'ENUM' }],
        },
      ),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });

    await expect(
      engine.createObject(
        { workspaceId },
        {
          name: 'product',
          label: 'Product',
          fields: [
            {
              name: 'status',
              label: 'Status',
              dataType: 'ENUM',
              constraints: {
                allowedValues: ['active', 'archived'],
                defaultValue: 'missing',
              },
            },
          ],
        },
      ),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });

    expect(repository.createObject).not.toHaveBeenCalled();
  });

  it('keeps system universal identifiers stable and blocks user updates', async () => {
    const systemObject = { ...customObject, origin: 'system' as const };
    repository.createObject.mockResolvedValueOnce(systemObject);
    repository.getObject.mockResolvedValueOnce(systemObject);

    const registered = await engine.registerSystemObject(
      { workspaceId },
      'solvia:object:product',
      {
        name: 'product',
        label: 'Product',
        fields: [{ name: 'sku', label: 'SKU', dataType: 'TEXT' }],
      },
    );

    expect(registered.origin).toBe('system');
    expect(repository.createObject).toHaveBeenCalledWith(
      { workspaceId },
      expect.objectContaining({
        universalId: 'solvia:object:product',
        fields: [
          expect.objectContaining({
            universalId: 'solvia:object:product:field:sku',
            origin: 'system',
          }),
        ],
      }),
      transaction,
    );

    await expect(
      engine.updateObject({ workspaceId }, objectId, 1, { label: 'Changed' }),
    ).rejects.toMatchObject({ code: 'SYSTEM_METADATA_PROTECTED' });
    expect(repository.updateObject).not.toHaveBeenCalled();
  });

  it('rejects system object IDs that would overflow generated field IDs', async () => {
    await expect(
      engine.registerSystemObject(
        { workspaceId },
        `system:${'a'.repeat(185)}`,
        {
          name: 'product',
          label: 'Product',
          fields: [{ name: 'f'.repeat(63), label: 'Field', dataType: 'TEXT' }],
        },
      ),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });

    expect(repository.createObject).not.toHaveBeenCalled();
  });

  it('allows system fields only on system objects', async () => {
    await expect(
      engine.registerSystemField(
        { workspaceId },
        objectId,
        'solvia:field:product:sku',
        { name: 'sku', label: 'SKU', dataType: 'TEXT' },
      ),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });

    expect(repository.createField).not.toHaveBeenCalled();
  });

  it('allows system relations only between system objects', async () => {
    await expect(
      engine.registerSystemRelation(
        { workspaceId },
        objectId,
        'solvia:relation:product:category',
        {
          targetObjectId: 'ca154d4a-9766-4c6a-bb42-a7b9020b9ed0',
          sourceName: 'category',
          targetName: 'products',
          cardinality: 'MANY_TO_ONE',
        },
      ),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });

    expect(repository.createRelation).not.toHaveBeenCalled();
  });

  it('does not accept a client supplied system origin', async () => {
    await expect(
      engine.createObject(
        { workspaceId },
        {
          name: 'product',
          label: 'Product',
          origin: 'system',
        },
      ),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(repository.createObject).not.toHaveBeenCalled();
  });

  it('rejects client changes to a system field', async () => {
    repository.getField.mockResolvedValueOnce({
      id: 'f45d0853-98ee-488d-9c1d-11f8ba867985',
      workspaceId,
      objectId,
      universalId: 'solvia:field:product:sku',
      name: 'sku',
      label: 'SKU',
      dataType: 'TEXT',
      description: null,
      constraints: { required: true, unique: true },
      origin: 'system',
      version: 1,
      createdAt: new Date('2026-12-01T00:00:00.000Z'),
      updatedAt: new Date('2026-12-01T00:00:00.000Z'),
    });

    await expect(
      engine.deleteField(
        { workspaceId },
        objectId,
        'f45d0853-98ee-488d-9c1d-11f8ba867985',
        1,
      ),
    ).rejects.toMatchObject({ code: 'SYSTEM_METADATA_PROTECTED' });
    expect(repository.deleteField).not.toHaveBeenCalled();
  });

  it('does not merge field constraints from a version older than expectedVersion', async () => {
    repository.getField.mockResolvedValueOnce({
      id: 'f45d0853-98ee-488d-9c1d-11f8ba867985',
      workspaceId,
      objectId,
      universalId: null,
      name: 'sku',
      label: 'SKU',
      dataType: 'TEXT',
      description: null,
      constraints: { required: false, unique: false, maxLength: 100 },
      origin: 'custom',
      version: 1,
      createdAt: new Date('2026-12-01T00:00:00.000Z'),
      updatedAt: new Date('2026-12-01T00:00:00.000Z'),
    });

    await expect(
      engine.updateField(
        { workspaceId },
        objectId,
        'f45d0853-98ee-488d-9c1d-11f8ba867985',
        2,
        { label: 'Stock keeping unit' },
      ),
    ).rejects.toMatchObject({ code: 'STALE_VERSION' });

    expect(repository.updateField).not.toHaveBeenCalled();
  });

  it('does not merge relation options from a version older than expectedVersion', async () => {
    repository.getRelation.mockResolvedValueOnce({
      id: 'e257270e-0500-4ad4-8a45-60e2fe66f1b1',
      workspaceId,
      sourceObjectId: objectId,
      targetObjectId: 'ca154d4a-9766-4c6a-bb42-a7b9020b9ed0',
      universalId: null,
      sourceName: 'category',
      targetName: 'products',
      cardinality: 'MANY_TO_ONE',
      required: false,
      onDelete: 'RESTRICT',
      origin: 'custom',
      version: 1,
      createdAt: new Date('2026-12-01T00:00:00.000Z'),
      updatedAt: new Date('2026-12-01T00:00:00.000Z'),
    });

    await expect(
      engine.updateRelation(
        { workspaceId },
        objectId,
        'e257270e-0500-4ad4-8a45-60e2fe66f1b1',
        2,
        { onDelete: 'SET_NULL' },
      ),
    ).rejects.toMatchObject({ code: 'STALE_VERSION' });

    expect(repository.updateRelation).not.toHaveBeenCalled();
  });

  it('rejects workspace IDs that are not UUIDs before querying storage', async () => {
    await expect(
      engine.listObjects({ workspaceId: 'another-workspace' } as MetadataScope),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(repository.listObjects).not.toHaveBeenCalled();
  });

  it('refuses a required relation with SET_NULL deletion behavior', async () => {
    await expect(
      engine.createRelation({ workspaceId }, objectId, {
        targetObjectId: 'ca154d4a-9766-4c6a-bb42-a7b9020b9ed0',
        sourceName: 'category',
        targetName: 'products',
        cardinality: 'MANY_TO_ONE',
        required: true,
        onDelete: 'SET_NULL',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(repository.createRelation).not.toHaveBeenCalled();
  });

  it('passes expected versions to the persistence boundary', async () => {
    repository.getObject.mockResolvedValueOnce(customObject);
    repository.updateObject.mockRejectedValueOnce(
      Object.assign(new Error('stale'), { code: 'STALE_VERSION' }),
    );

    await expect(
      engine.updateObject({ workspaceId }, objectId, 2, { label: 'New label' }),
    ).rejects.toMatchObject({ code: 'STALE_VERSION' });
    expect(repository.updateObject).toHaveBeenCalledWith(
      { workspaceId },
      objectId,
      2,
      { label: 'New label' },
      expect.anything(),
    );
  });
});
