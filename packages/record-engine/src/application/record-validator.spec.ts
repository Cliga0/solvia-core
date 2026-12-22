import {
  MetadataFieldDefinition,
  MetadataObjectWithChildren,
  MetadataSchemaSnapshot,
} from '@solvia/metadata-engine';

import { RecordEngineError } from '../domain/record-engine.error';
import {
  buildAggregatePlan,
  buildQueryPlan,
  getRootObject,
  validateFieldValue,
  validateWrite,
} from './record-validator';

const field = (
  overrides: Partial<MetadataFieldDefinition>,
): MetadataFieldDefinition => ({
  id: '86bad240-0058-4ea3-94be-aab19480a671',
  workspaceId: 'f3030f09-6e68-4c2c-b6d6-0a4d5f71d050',
  objectId: '81c68d3d-6804-42c7-9547-07442bb12f41',
  universalId: null,
  name: 'price',
  label: 'Price',
  dataType: 'NUMBER',
  description: null,
  constraints: { required: true, unique: false, minimum: 0 },
  origin: 'custom',
  version: 1,
  createdAt: new Date(0),
  updatedAt: new Date(0),
  ...overrides,
});

const object: MetadataObjectWithChildren = {
  id: '81c68d3d-6804-42c7-9547-07442bb12f41',
  workspaceId: 'f3030f09-6e68-4c2c-b6d6-0a4d5f71d050',
  universalId: null,
  name: 'product',
  label: 'Product',
  description: null,
  origin: 'custom',
  version: 1,
  createdAt: new Date(0),
  updatedAt: new Date(0),
  fields: [field({})],
  relations: [],
};

const snapshot = {
  workspaceId: object.workspaceId,
  rootObjectId: object.id,
  objects: [object],
  objectVersionById: { [object.id]: object.version },
};

describe('record validator', () => {
  it('applies defaults and rejects missing required fields', () => {
    const withDefault = {
      ...object,
      fields: [
        field({
          constraints: { required: true, unique: false, defaultValue: 12 },
        }),
      ],
    };
    expect(
      validateWrite(
        { ...snapshot, objects: [withDefault] },
        withDefault,
        { data: {} },
        'create',
      ).dataByFieldId,
    ).toEqual({
      [withDefault.fields[0].id]: 12,
    });
    expect(() =>
      validateWrite(snapshot, object, { data: {} }, 'create'),
    ).toThrow('Required field price is missing');
  });

  it('enforces types and configured numeric constraints', () => {
    expect(validateFieldValue(object.fields[0], 2)).toBe(2);
    expect(() => validateFieldValue(object.fields[0], -1)).toThrow(
      RecordEngineError,
    );
    expect(() => validateFieldValue(object.fields[0], '2')).toThrow(
      RecordEngineError,
    );
  });

  it('rejects impossible and timezone-less date-time values', () => {
    const dateTime = field({ dataType: 'DATETIME', name: 'occurredAt' });
    expect(validateFieldValue(dateTime, '2024-02-29T12:30:00Z')).toBe(
      '2024-02-29T12:30:00.000Z',
    );
    expect(() => validateFieldValue(dateTime, '2025-02-31T12:30:00Z')).toThrow(
      RecordEngineError,
    );
    expect(() => validateFieldValue(dateTime, '2025-02-28T12:30:00')).toThrow(
      RecordEngineError,
    );
  });

  it('rejects fields not declared by metadata', () => {
    expect(() =>
      validateWrite(
        snapshot,
        object,
        { data: { internal_sql: 'x' } },
        'create',
      ),
    ).toThrow('Unknown field internal_sql');
  });

  it('builds a bounded, metadata-validated filter and sort plan', () => {
    expect(
      buildQueryPlan(object, {
        filter: { price: { gte: 2, lt: 8 } },
        sort: { field: 'price', direction: 'DESC' },
        limit: 20,
      }),
    ).toMatchObject({
      limit: 20,
      filters: [
        { operator: 'gte', value: 2 },
        { operator: 'lt', value: 8 },
      ],
      sort: { direction: 'DESC' },
    });
    expect(() => buildQueryPlan(object, { limit: 101 })).toThrow(
      RecordEngineError,
    );
  });

  it('rejects unsupported query operations instead of silently ignoring them', () => {
    expect(() =>
      buildQueryPlan(object, { aggregate: { price: 'sum' } }),
    ).toThrow(RecordEngineError);
    expect(() => buildQueryPlan(object, { search: 'private-value' })).toThrow(
      RecordEngineError,
    );
  });

  it('validates aggregate operators, field types, aliases, and grouping', () => {
    expect(
      buildAggregatePlan(object, {
        operations: [
          { operation: 'COUNT', as: 'rows' },
          { operation: 'SUM', field: 'price', as: 'total' },
        ],
        groupBy: ['price'],
        filter: { price: { gte: 0 } },
      }),
    ).toMatchObject({
      operations: [
        { operation: 'COUNT', alias: 'rows' },
        { operation: 'SUM', alias: 'total', field: { name: 'price' } },
      ],
      groupBy: [{ name: 'price' }],
      filters: [{ field: { name: 'price' }, operator: 'gte', value: 0 }],
    });
    expect(() =>
      buildAggregatePlan(object, {
        operations: [{ operation: 'COUNT', field: 'price' }],
      }),
    ).toThrow(RecordEngineError);
    expect(() =>
      buildAggregatePlan(object, {
        operations: [{ operation: 'COUNT', as: 'count; DROP TABLE x' }],
      }),
    ).toThrow(RecordEngineError);
  });

  it('accepts one-hop snapshots when related objects have further relations', () => {
    const neighborId = '70000000-0000-4000-8000-000000000002';
    const externalId = '70000000-0000-4000-8000-000000000003';
    const rootRelation = {
      id: '80000000-0000-4000-8000-000000000001',
      workspaceId: object.workspaceId,
      universalId: null,
      sourceObjectId: object.id,
      targetObjectId: neighborId,
      sourceName: 'neighbor',
      targetName: 'root',
      cardinality: 'MANY_TO_ONE' as const,
      required: false,
      onDelete: 'RESTRICT' as const,
      origin: 'custom' as const,
      version: 1,
      createdAt: new Date(0),
      updatedAt: new Date(0),
    };
    const externalRelation = {
      ...rootRelation,
      id: '80000000-0000-4000-8000-000000000002',
      sourceObjectId: neighborId,
      targetObjectId: externalId,
      sourceName: 'external',
      targetName: 'neighbors',
    };
    const neighbor: MetadataObjectWithChildren = {
      ...object,
      id: neighborId,
      fields: [],
      relations: [rootRelation, externalRelation],
    };
    const rootWithRelation: MetadataObjectWithChildren = {
      ...object,
      relations: [rootRelation],
    };
    const adjacentSnapshot: MetadataSchemaSnapshot = {
      workspaceId: object.workspaceId,
      rootObjectId: object.id,
      objects: [rootWithRelation, neighbor],
      objectVersionById: { [object.id]: 1, [neighborId]: 1 },
    };

    expect(getRootObject(adjacentSnapshot).id).toBe(object.id);
  });
});
