import { createHash } from 'node:crypto';
import { EntityManager } from 'typeorm';

import {
  MetadataObjectWithChildren,
  MetadataRelationDefinition,
  MetadataSchemaSnapshot,
} from '@solvia/metadata-engine';

import { PostgresRecordSchemaManager } from './postgres-record-schema-manager';

const EMPTY_FIELD_FINGERPRINT = createHash('sha256').update('[]').digest('hex');

function object(id: string): MetadataObjectWithChildren {
  return {
    id,
    workspaceId: '20000000-0000-4000-8000-000000000001',
    universalId: null,
    name: `object_${id.slice(-1)}`,
    label: 'Object',
    description: null,
    origin: 'custom',
    version: 1,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    fields: [],
    relations: [],
  };
}

describe('PostgresRecordSchemaManager', () => {
  it('does not take an exclusive advisory lock when an object schema is current', async () => {
    const manager = {
      query: jest
        .fn()
        .mockResolvedValue([
          { fingerprint: EMPTY_FIELD_FINGERPRINT, fields: [] },
        ]),
    } as unknown as EntityManager;
    const schemaManager = new PostgresRecordSchemaManager();

    await expect(
      schemaManager.ensureObjectTable(
        manager,
        '20000000-0000-4000-8000-000000000001',
        object('10000000-0000-4000-8000-000000000001'),
      ),
    ).resolves.toBe('r_10000000000040008000000000000001');

    expect(manager.query).toHaveBeenCalledTimes(1);
    expect(manager.query).not.toHaveBeenCalledWith(
      expect.stringContaining('pg_advisory_xact_lock'),
      expect.anything(),
    );
  });

  it('ensures several object schemas in stable identifier order', async () => {
    const schemaManager = new PostgresRecordSchemaManager();
    const ensureObjectTable = jest
      .spyOn(schemaManager, 'ensureObjectTable')
      .mockImplementation(
        async (_manager, _workspaceId, value) => `r_${value.id}`,
      );
    const objects = [
      object('10000000-0000-4000-8000-000000000003'),
      object('10000000-0000-4000-8000-000000000001'),
      object('10000000-0000-4000-8000-000000000002'),
    ];

    await schemaManager.ensureObjectTables(
      {} as EntityManager,
      '20000000-0000-4000-8000-000000000001',
      objects,
    );

    expect(ensureObjectTable.mock.calls.map(([, , value]) => value.id)).toEqual(
      objects.map((value) => value.id).sort(),
    );
  });

  it('does not take an exclusive advisory lock when a relation schema is current', async () => {
    const source = object('10000000-0000-4000-8000-000000000001');
    const target = object('10000000-0000-4000-8000-000000000002');
    const relation = {
      id: '30000000-0000-4000-8000-000000000001',
      workspaceId: source.workspaceId,
      sourceObjectId: source.id,
      targetObjectId: target.id,
      universalId: null,
      sourceName: 'target',
      targetName: 'sources',
      cardinality: 'ONE_TO_MANY',
      required: false,
      onDelete: 'RESTRICT',
      origin: 'custom',
      version: 1,
      createdAt: new Date(0),
      updatedAt: new Date(0),
    } satisfies MetadataRelationDefinition;
    const relationFingerprint = createHash('sha256')
      .update(
        '{"cardinality":"ONE_TO_MANY","sourceObjectId":"10000000-0000-4000-8000-000000000001","targetObjectId":"10000000-0000-4000-8000-000000000002"}',
      )
      .digest('hex');
    const manager = {
      query: jest.fn(async (sql: string) => {
        if (sql.includes('record_relation_schema_state')) {
          return [{ fingerprint: relationFingerprint }];
        }
        return [{ fingerprint: EMPTY_FIELD_FINGERPRINT, fields: [] }];
      }),
    } as unknown as EntityManager;
    const snapshot = {
      workspaceId: source.workspaceId,
      rootObjectId: source.id,
      objects: [source, target],
      objectVersionById: { [source.id]: 1, [target.id]: 1 },
    } satisfies MetadataSchemaSnapshot;

    await new PostgresRecordSchemaManager().ensureRelationTable(
      manager,
      source.workspaceId,
      relation,
      snapshot,
    );

    expect(manager.query).toHaveBeenCalledTimes(3);
    expect(manager.query).not.toHaveBeenCalledWith(
      expect.stringContaining('pg_advisory_xact_lock'),
      expect.anything(),
    );
  });
});
