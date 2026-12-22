import {
  MetadataScope,
  MetadataSchemaSnapshot,
  MetadataTransaction,
} from '@solvia/metadata-engine';

import {
  RecordDeleteMode,
  RecordAggregatePlan,
  RecordAggregateResult,
  RecordAuthorizationConstraints,
  RecordExecutionContext,
  RecordPage,
  RecordQueryPlan,
  RecordRelationOperation,
  RecordSnapshot,
} from '../domain/record.types';

export const RECORD_TRANSACTION_BRAND: unique symbol = Symbol(
  'RECORD_TRANSACTION_BRAND',
);
export const RECORD_METADATA_PROVIDER = Symbol('RECORD_METADATA_PROVIDER');
export const RECORD_REPOSITORY = Symbol('RECORD_REPOSITORY');
export const RECORD_TRANSACTION_MANAGER = Symbol('RECORD_TRANSACTION_MANAGER');
export const RECORD_AUTHORIZATION = Symbol('RECORD_AUTHORIZATION');
export const RECORD_OUTBOX = Symbol('RECORD_OUTBOX');

export interface RecordTransaction extends MetadataTransaction {
  readonly [RECORD_TRANSACTION_BRAND]: true;
}

export interface RecordMetadataProvider {
  getSchemaSnapshot(
    scope: MetadataScope,
    objectId: string,
    transaction: RecordTransaction,
  ): Promise<MetadataSchemaSnapshot>;
}

export interface RecordAuthorizationPort {
  /** Runs the complete callback in the authorization-scoped transaction. */
  execute<T>(
    context: RecordExecutionContext,
    objectId: string,
    operation: 'create' | 'read' | 'aggregate' | 'update' | 'delete',
    work: (
      transaction: RecordTransaction,
      authorization: RecordAuthorizationContext,
    ) => Promise<T>,
  ): Promise<T>;
}

export type RecordAuthorizationContext = {
  constraints: RecordAuthorizationConstraints;
  authorizeRelatedObject(
    objectId: string,
    operation: 'read',
  ): Promise<RecordAuthorizationConstraints>;
};

export interface RecordTransactionManager {
  transaction<T>(
    work: (transaction: RecordTransaction) => Promise<T>,
  ): Promise<T>;
}

export interface RecordRepository {
  assertSnapshotCurrent(
    transaction: RecordTransaction,
    snapshot: MetadataSchemaSnapshot,
  ): Promise<void>;
  create(
    transaction: RecordTransaction,
    context: RecordExecutionContext,
    snapshot: MetadataSchemaSnapshot,
    dataByFieldId: Record<string, unknown>,
    relationOperations: RecordRelationOperation[],
    constraints: RecordAuthorizationConstraints,
    relatedRecordConstraintsByObjectId: ReadonlyMap<
      string,
      RecordAuthorizationConstraints
    >,
  ): Promise<RecordSnapshot>;
  get(
    transaction: RecordTransaction,
    context: RecordExecutionContext,
    snapshot: MetadataSchemaSnapshot,
    recordId: string,
    fields: string[],
    includeRelations: boolean,
    constraints: RecordAuthorizationConstraints,
    relatedRecordConstraintsByRelationId: ReadonlyMap<
      string,
      RecordAuthorizationConstraints
    >,
  ): Promise<RecordSnapshot | null>;
  find(
    transaction: RecordTransaction,
    context: RecordExecutionContext,
    snapshot: MetadataSchemaSnapshot,
    plan: RecordQueryPlan,
    constraints: RecordAuthorizationConstraints,
  ): Promise<RecordPage>;
  aggregate(
    transaction: RecordTransaction,
    context: RecordExecutionContext,
    snapshot: MetadataSchemaSnapshot,
    plan: RecordAggregatePlan,
    constraints: RecordAuthorizationConstraints,
  ): Promise<RecordAggregateResult>;
  update(
    transaction: RecordTransaction,
    context: RecordExecutionContext,
    snapshot: MetadataSchemaSnapshot,
    recordId: string,
    expectedVersion: number,
    dataByFieldId: Record<string, unknown>,
    relationOperations: RecordRelationOperation[],
    constraints: RecordAuthorizationConstraints,
    relatedRecordConstraintsByObjectId: ReadonlyMap<
      string,
      RecordAuthorizationConstraints
    >,
  ): Promise<RecordSnapshot>;
  delete(
    transaction: RecordTransaction,
    context: RecordExecutionContext,
    snapshot: MetadataSchemaSnapshot,
    recordId: string,
    expectedVersion: number,
    mode: RecordDeleteMode,
    constraints: RecordAuthorizationConstraints,
    relatedRecordConstraintsByRelationId: ReadonlyMap<
      string,
      RecordAuthorizationConstraints
    >,
  ): Promise<RecordSnapshot>;
}

export type RecordOutboxEvent = {
  id: string;
  workspaceId: string;
  objectId: string;
  recordId: string;
  actorId: string | null;
  operation: 'created' | 'updated' | 'soft-deleted' | 'hard-deleted';
  recordVersion: number;
  occurredAt: Date;
  snapshot: Omit<RecordSnapshot, 'data' | 'relations'>;
};

export interface RecordOutboxPort {
  append(
    transaction: RecordTransaction,
    event: RecordOutboxEvent,
  ): Promise<void>;
}
