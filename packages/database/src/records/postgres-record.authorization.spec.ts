import { MetadataObjectWithChildren } from '@solvia/metadata-engine';

import { compileRecordPredicate } from './postgres-record.repository';

const workspaceId = '10000000-0000-4000-8000-000000000001';
const ownerId = '20000000-0000-4000-8000-000000000001';
const object: MetadataObjectWithChildren = {
  id: ownerId,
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
      objectId: ownerId,
      universalId: null,
      name: 'ownerId',
      label: 'Owner',
      dataType: 'TEXT',
      description: null,
      constraints: { required: false, unique: false },
      origin: 'custom',
      version: 1,
      createdAt: new Date(0),
      updatedAt: new Date(0),
    },
  ],
  relations: [],
};

describe('PostgreSQL record authorization predicate compiler', () => {
  it('binds policy values and never interpolates them into SQL', () => {
    const parameters: unknown[] = [];
    const value = "x' OR TRUE --";
    const sql = compileRecordPredicate(
      { op: 'eq', path: ['record', object.fields[0].id], value },
      object,
      parameters,
    );

    expect(sql).toContain('IS NOT DISTINCT FROM $1');
    expect(sql).not.toContain(value);
    expect(parameters).toEqual([value]);
  });

  it('uses total null-safe equality and membership predicates', () => {
    const equalityParameters: unknown[] = [];
    const equality = compileRecordPredicate(
      { op: 'neq', path: ['record', object.fields[0].id], value: null },
      object,
      equalityParameters,
    );
    expect(equality).toContain('IS NOT NULL');
    expect(equalityParameters).toEqual([]);

    const inParameters: unknown[] = [];
    const included = compileRecordPredicate(
      {
        op: 'notIn',
        path: ['record', object.fields[0].id],
        value: ['a', null],
      },
      object,
      inParameters,
    );
    expect(included).toContain('IS DISTINCT FROM $1');
    expect(included).toContain('IS DISTINCT FROM $2');
    expect(inParameters).toEqual(['a', null]);
  });

  it('bounds nested boolean SQL while parameterizing all values', () => {
    const parameters: unknown[] = [];
    const sql = compileRecordPredicate(
      {
        op: 'or',
        terms: [
          { op: 'eq', path: ['record', object.fields[0].id], value: 'a' },
          {
            op: 'not',
            term: {
              op: 'eq',
              path: ['record', object.fields[0].id],
              value: 'b',
            },
          },
        ],
      },
      object,
      parameters,
    );
    expect(sql).toContain(' OR ');
    expect(sql).toContain('NOT');
    expect(parameters).toEqual(['a', 'b']);
  });
});
