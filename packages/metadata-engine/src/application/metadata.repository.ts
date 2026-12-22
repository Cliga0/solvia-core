import {
  CreateFieldInput,
  CreateObjectInput,
  CreateRelationInput,
  MetadataFieldDefinition,
  MetadataObjectDefinition,
  MetadataObjectPage,
  MetadataObjectWithChildren,
  MetadataRelationDefinition,
  MetadataSchemaSnapshot,
  MetadataScope,
  UpdateFieldInput,
  UpdateObjectInput,
  UpdateRelationInput,
} from '../domain/metadata.types';

export type CreateObjectRecord = Omit<CreateObjectInput, 'fields'> & {
  fields: CreateFieldRecord[];
  origin: 'system' | 'custom';
  universalId: string | null;
};

export type CreateFieldRecord = CreateFieldInput & {
  origin: 'system' | 'custom';
  universalId: string | null;
};

export type CreateRelationRecord = Omit<
  CreateRelationInput,
  'targetObjectId'
> & {
  targetObjectId: string;
  origin: 'system' | 'custom';
  universalId: string | null;
};

export const METADATA_TRANSACTION_BRAND: unique symbol = Symbol(
  'METADATA_TRANSACTION_BRAND',
);

export interface MetadataTransaction {
  readonly [METADATA_TRANSACTION_BRAND]: true;
}

export interface MetadataRepository {
  createObject(
    scope: MetadataScope,
    input: CreateObjectRecord,
    transaction?: MetadataTransaction,
  ): Promise<MetadataObjectWithChildren>;
  getObject(
    scope: MetadataScope,
    objectId: string,
    transaction?: MetadataTransaction,
  ): Promise<MetadataObjectWithChildren | null>;
  getSchemaSnapshot(
    scope: MetadataScope,
    objectId: string,
    transaction: MetadataTransaction,
  ): Promise<MetadataSchemaSnapshot | null>;
  listObjects(
    scope: MetadataScope,
    options: { limit: number; after?: string },
    transaction?: MetadataTransaction,
  ): Promise<MetadataObjectPage>;
  updateObject(
    scope: MetadataScope,
    objectId: string,
    expectedVersion: number,
    patch: UpdateObjectInput,
    transaction?: MetadataTransaction,
  ): Promise<MetadataObjectDefinition>;
  deleteObject(
    scope: MetadataScope,
    objectId: string,
    expectedVersion: number,
    transaction?: MetadataTransaction,
  ): Promise<void>;

  createField(
    scope: MetadataScope,
    objectId: string,
    input: CreateFieldRecord,
    transaction?: MetadataTransaction,
  ): Promise<MetadataFieldDefinition>;
  getField(
    scope: MetadataScope,
    objectId: string,
    fieldId: string,
    transaction?: MetadataTransaction,
  ): Promise<MetadataFieldDefinition | null>;
  listFields(
    scope: MetadataScope,
    objectId: string,
    transaction?: MetadataTransaction,
  ): Promise<MetadataFieldDefinition[]>;
  updateField(
    scope: MetadataScope,
    objectId: string,
    fieldId: string,
    expectedVersion: number,
    patch: UpdateFieldInput,
    transaction?: MetadataTransaction,
  ): Promise<MetadataFieldDefinition>;
  deleteField(
    scope: MetadataScope,
    objectId: string,
    fieldId: string,
    expectedVersion: number,
    transaction?: MetadataTransaction,
  ): Promise<void>;

  createRelation(
    scope: MetadataScope,
    sourceObjectId: string,
    input: CreateRelationRecord,
    transaction?: MetadataTransaction,
  ): Promise<MetadataRelationDefinition>;
  getRelation(
    scope: MetadataScope,
    sourceObjectId: string,
    relationId: string,
    transaction?: MetadataTransaction,
  ): Promise<MetadataRelationDefinition | null>;
  listRelations(
    scope: MetadataScope,
    objectId: string,
    transaction?: MetadataTransaction,
  ): Promise<MetadataRelationDefinition[]>;
  updateRelation(
    scope: MetadataScope,
    sourceObjectId: string,
    relationId: string,
    expectedVersion: number,
    patch: UpdateRelationInput,
    transaction?: MetadataTransaction,
  ): Promise<MetadataRelationDefinition>;
  deleteRelation(
    scope: MetadataScope,
    sourceObjectId: string,
    relationId: string,
    expectedVersion: number,
    transaction?: MetadataTransaction,
  ): Promise<void>;
}
