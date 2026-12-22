import { MetadataObjectWithChildren } from '@solvia/metadata-engine';

import { RecordEngineError } from '../domain/record-engine.error';
import {
  assertReadableQueryField,
  assertWritableFields,
  assertWritableRelations,
  isReadableField,
  normalizeAuthorizationConstraints,
} from './record-authorization';

const workspaceId = '10000000-0000-4000-8000-000000000001';
const object: MetadataObjectWithChildren = {
  id: '20000000-0000-4000-8000-000000000001',
  workspaceId,
  universalId: null,
  name: 'document',
  label: 'Document',
  description: null,
  origin: 'custom',
  version: 1,
  createdAt: new Date(0),
  updatedAt: new Date(0),
  fields: [
    {
      id: '30000000-0000-4000-8000-000000000001',
      workspaceId,
      objectId: '20000000-0000-4000-8000-000000000001',
      universalId: null,
      name: 'ownerId',
      label: 'Owner',
      dataType: 'TEXT',
      description: null,
      constraints: { required: true, unique: false },
      origin: 'custom',
      version: 1,
      createdAt: new Date(0),
      updatedAt: new Date(0),
    },
  ],
  relations: [],
};

describe('Record authorization constraints', () => {
  it('normalizes a policy field name to a metadata field ID', () => {
    expect(
      normalizeAuthorizationConstraints(object, {
        recordFilter: {
          op: 'eq',
          path: ['record', 'ownerId'],
          value: 'account-1',
        },
      }),
    ).toEqual({
      recordFilter: {
        op: 'eq',
        path: ['record', object.fields[0].id],
        value: 'account-1',
      },
    });
  });

  it('rejects an unknown field and an incompatible value fail closed', () => {
    expect(() =>
      normalizeAuthorizationConstraints(object, {
        recordFilter: {
          op: 'eq',
          path: ['record', 'missing'],
          value: 'account-1',
        },
      }),
    ).toThrow(RecordEngineError);
    expect(() =>
      normalizeAuthorizationConstraints(object, {
        recordFilter: {
          op: 'eq',
          path: ['record', 'ownerId'],
          value: 12,
        },
      }),
    ).toThrow(RecordEngineError);
  });

  it('rejects impossible dates and datetimes in database authorization filters', () => {
    const datedObject: MetadataObjectWithChildren = {
      ...object,
      fields: [
        ...object.fields,
        {
          ...object.fields[0]!,
          id: '40000000-0000-4000-8000-000000000001',
          name: 'dueDate',
          dataType: 'DATE',
        },
        {
          ...object.fields[0]!,
          id: '40000000-0000-4000-8000-000000000002',
          name: 'occurredAt',
          dataType: 'DATETIME',
        },
      ],
    };

    expect(() =>
      normalizeAuthorizationConstraints(datedObject, {
        recordFilter: {
          op: 'eq',
          path: ['record', 'dueDate'],
          value: '2025-02-31',
        },
      }),
    ).toThrow(RecordEngineError);
    expect(() =>
      normalizeAuthorizationConstraints(datedObject, {
        recordFilter: {
          op: 'eq',
          path: ['record', 'occurredAt'],
          value: '2025-03-01T25:00:00Z',
        },
      }),
    ).toThrow(RecordEngineError);
  });

  it('distinguishes an absent allowlist from an empty deny-all allowlist', () => {
    expect(isReadableField({}, object.fields[0].id)).toBe(true);
    expect(isReadableField({ readableFieldIds: [] }, object.fields[0].id)).toBe(
      false,
    );
    expect(() =>
      assertReadableQueryField({ readableFieldIds: [] }, object.fields[0].id),
    ).toThrow(RecordEngineError);
  });

  it('preserves absent filter and sort allowlists but treats empty lists as deny-all', () => {
    expect(normalizeAuthorizationConstraints(object, {})).toEqual({});
    expect(
      normalizeAuthorizationConstraints(object, {
        filterableFieldIds: [],
        sortableFieldIds: [],
      }),
    ).toEqual({ filterableFieldIds: [], sortableFieldIds: [] });
    expect(() =>
      normalizeAuthorizationConstraints(object, {
        filterableFieldIds: ['40000000-0000-4000-8000-000000000001'],
      }),
    ).toThrow(RecordEngineError);
    expect(() =>
      normalizeAuthorizationConstraints(object, {
        sortableFieldIds: ['40000000-0000-4000-8000-000000000001'],
      }),
    ).toThrow(RecordEngineError);
  });

  it('rejects mutations outside explicit field and relation allowlists', () => {
    expect(() =>
      assertWritableFields({ writableFieldIds: [] }, [object.fields[0].id]),
    ).toThrow(RecordEngineError);
    expect(() =>
      assertWritableRelations({}, ['40000000-0000-4000-8000-000000000001']),
    ).toThrow(RecordEngineError);
    expect(() =>
      assertWritableRelations(
        { relationIds: ['40000000-0000-4000-8000-000000000001'] },
        ['40000000-0000-4000-8000-000000000001'],
      ),
    ).not.toThrow();
  });
});
