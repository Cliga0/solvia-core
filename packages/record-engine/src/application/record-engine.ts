import { randomUUID } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { MetadataSchemaSnapshot } from '@solvia/metadata-engine';

import { RecordEngineError } from '../domain/record-engine.error';
import {
  RecordAggregateRequest,
  RecordAggregateResult,
  RecordBulkDeleteItem,
  RecordBulkDeleteResult,
  RecordBulkResult,
  RecordBulkUpdateItem,
  RecordDeleteMode,
  RecordAuthorizationConstraints,
  RecordExecutionContext,
  RecordFindQuery,
  RecordRelationSelection,
  RecordSystemField,
  RECORD_SYSTEM_FIELD_POLICIES,
  RecordSnapshot,
  RecordView,
  RecordViewPage,
} from '../domain/record.types';
import {
  RecordAuthorizationContext,
  RecordAuthorizationPort,
  RecordMetadataProvider,
  RecordOutboxPort,
  RecordRepository,
} from './record.ports';
import {
  assertTrustedContext,
  buildQueryPlan,
  expectedVersion,
  getRootObject,
  validateWrite,
  buildAggregatePlan,
} from './record-validator';
import {
  assertWritableInput,
  assertReadableQueryField,
  assertWritableFields,
  assertWritableRelations,
  isReadableField,
  normalizeAuthorizationConstraints,
} from './record-authorization';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_RELATION_SELECTION_DEPTH = 4;
const MAX_RELATION_SELECTION_NODES = 32;
const MAX_BULK_RECORDS = 100;
const MAX_BULK_PAYLOAD_BYTES = 1_048_576;

type NormalizedRelationSelection =
  | true
  | Map<string, NormalizedRelationSelection>;

export class RecordEngine {
  constructor(
    private readonly metadataProvider: RecordMetadataProvider,
    private readonly repository: RecordRepository,
    private readonly authorization: RecordAuthorizationPort,
    private readonly outbox: RecordOutboxPort,
  ) {}

  async create(
    context: RecordExecutionContext,
    objectId: string,
    input: unknown,
  ): Promise<RecordView> {
    assertTrustedContext(context);
    return await this.authorization.execute(
      context,
      objectId,
      'create',
      async (transaction, authorization) => {
        const snapshot = await this.loadSnapshot(
          context.workspaceId,
          objectId,
          transaction,
        );
        const object = getRootObject(snapshot);
        const constraints = normalizeAuthorizationConstraints(
          object,
          authorization.constraints,
        );
        assertWritableInput(object, input, constraints, 'create');
        const { dataByFieldId, relationOperations } = validateWrite(
          snapshot,
          object,
          input,
          'create',
        );
        assertWritableFields(constraints, Object.keys(dataByFieldId));
        assertWritableRelations(
          constraints,
          relationOperations.map((operation) => operation.relation.id),
        );
        const relatedRecordConstraintsByObjectId =
          await authorizeRelationTargets(
            snapshot,
            relationOperations,
            authorization,
          );
        await this.repository.assertSnapshotCurrent(transaction, snapshot);
        const record = await this.repository.create(
          transaction,
          context,
          snapshot,
          dataByFieldId,
          relationOperations,
          constraints,
          relatedRecordConstraintsByObjectId,
        );
        await this.outbox.append(
          transaction,
          this.event(context, record, 'created'),
        );
        return toRecordView(
          await this.readAfterWrite(
            transaction,
            context,
            snapshot,
            object,
            record,
            authorization,
          ),
        );
      },
    );
  }

  async get(
    context: RecordExecutionContext,
    objectId: string,
    recordId: string,
    options: {
      fields?: string[];
      includeRelations?: boolean | RecordRelationSelection;
    } = {},
  ): Promise<RecordView> {
    assertTrustedContext(context);
    return await this.authorization.execute(
      context,
      objectId,
      'read',
      async (transaction, authorization) => {
        const snapshot = await this.loadSnapshot(
          context.workspaceId,
          objectId,
          transaction,
        );
        const object = getRootObject(snapshot);
        const constraints = normalizeAuthorizationConstraints(
          object,
          authorization.constraints,
        );
        const relationSelection = normalizeRelationSelection(
          options.includeRelations,
        );
        const includeRelations =
          relationSelection === true ||
          (relationSelection instanceof Map && relationSelection.size > 0);
        if (
          includeRelations &&
          object.relations.some(
            (relation) =>
              relation.sourceObjectId === object.id ||
              relation.targetObjectId === object.id,
          ) &&
          constraints.relationIds === undefined
        ) {
          throw new RecordEngineError(
            'FORBIDDEN',
            'Relation access requires an explicit relation allowlist',
          );
        }
        const relatedRecordConstraintsByRelationId = includeRelations
          ? await authorizeReadableRelations(
              snapshot,
              object,
              constraints,
              authorization,
              relationSelection,
            )
          : new Map();
        const requestedFields =
          options.fields ??
          object.fields
            .filter(
              (field) =>
                field.origin === 'custom' &&
                isReadableField(constraints, field.id),
            )
            .map((field) => field.name);
        if (requestedFields !== undefined && options.fields !== undefined) {
          for (const name of requestedFields) {
            if (isRecordSystemField(name)) {
              const policy = RECORD_SYSTEM_FIELD_POLICIES[name];
              if (!policy.readable || !policy.projectable) {
                throw new RecordEngineError(
                  'FORBIDDEN',
                  'One or more system fields are not available for projection',
                );
              }
              continue;
            }
            const field = object.fields.find(
              (candidate) => candidate.name === name,
            );
            if (!field && constraints.readableFieldIds !== undefined) {
              throw new RecordEngineError(
                'FORBIDDEN',
                'The authorization decision does not permit one or more field reads',
              );
            }
            if (field) {
              assertReadableQueryField(constraints, field.id);
            }
          }
        }
        const fields = requestedFields.filter(
          (name) => !isRecordSystemField(name),
        );
        await this.repository.assertSnapshotCurrent(transaction, snapshot);
        const record = await this.repository.get(
          transaction,
          context,
          snapshot,
          recordId,
          fields,
          includeRelations,
          constraints,
          relatedRecordConstraintsByRelationId,
        );
        if (!record) {
          throw new RecordEngineError('NOT_FOUND', 'Record was not found');
        }
        // The repository has already applied the root row filter, field
        // projection and related-object constraints in this transaction.
        // Re-reading here would discard the authorized relation projection
        // because readAfterWrite intentionally performs a root-only read.
        const result =
          relationSelection instanceof Map
            ? await this.expandSelectedRelations(
                transaction,
                context,
                snapshot,
                object,
                record,
                relationSelection,
                authorization,
              )
            : record;
        return toRecordView(result);
      },
    );
  }

  async find(
    context: RecordExecutionContext,
    objectId: string,
    query: RecordFindQuery = {},
  ): Promise<RecordViewPage> {
    assertTrustedContext(context);
    return await this.authorization.execute(
      context,
      objectId,
      'read',
      async (transaction, authorization) => {
        const snapshot = await this.loadSnapshot(
          context.workspaceId,
          objectId,
          transaction,
        );
        const object = getRootObject(snapshot);
        const constraints = normalizeAuthorizationConstraints(
          object,
          authorization.constraints,
        );
        const plan = buildQueryPlan(
          object,
          query as Record<string, unknown>,
          (field, _name, usage) => {
            if (!field && constraints.readableFieldIds !== undefined) {
              throw new RecordEngineError(
                'FORBIDDEN',
                'A query cannot use a field excluded by the authorization decision',
              );
            }
            if (field) {
              assertReadableQueryField(constraints, field.id);
            }
            const allowlist =
              usage === 'filter'
                ? constraints.filterableFieldIds
                : usage === 'sort'
                  ? constraints.sortableFieldIds
                  : undefined;
            if (
              allowlist !== undefined &&
              (!field || !allowlist.includes(field.id))
            ) {
              throw new RecordEngineError(
                'FORBIDDEN',
                'The authorization decision does not permit this field use',
              );
            }
          },
        );
        if (query.fields === undefined) {
          plan.fields = plan.fields.filter((field) =>
            isReadableField(constraints, field.id),
          );
        }
        await this.repository.assertSnapshotCurrent(transaction, snapshot);
        const page = await this.repository.find(
          transaction,
          context,
          snapshot,
          plan,
          constraints,
        );
        return {
          ...page,
          items: page.items.map((item) =>
            toRecordView(projectRecord(item, object.fields, constraints)),
          ),
        };
      },
    );
  }

  async aggregate(
    context: RecordExecutionContext,
    objectId: string,
    request: RecordAggregateRequest,
  ): Promise<RecordAggregateResult> {
    assertTrustedContext(context);
    return await this.authorization.execute(
      context,
      objectId,
      'aggregate',
      async (transaction, authorization) => {
        const snapshot = await this.loadSnapshot(
          context.workspaceId,
          objectId,
          transaction,
        );
        const object = getRootObject(snapshot);
        const constraints = normalizeAuthorizationConstraints(
          object,
          authorization.constraints,
        );
        const plan = buildAggregatePlan(
          object,
          request,
          (field, name, usage) => {
            if (!field) {
              throw new RecordEngineError(
                'FORBIDDEN',
                'Aggregate access is not permitted for one or more fields',
              );
            }
            assertReadableQueryField(constraints, field.id);
            if (
              usage === 'filter' &&
              constraints.filterableFieldIds !== undefined &&
              !constraints.filterableFieldIds.includes(field.id)
            ) {
              throw new RecordEngineError(
                'FORBIDDEN',
                'The authorization decision does not permit this field use',
              );
            }
            void name;
          },
        );
        for (const operation of plan.operations) {
          if (
            operation.field &&
            !constraints.aggregatableFieldIds?.includes(operation.field.id)
          ) {
            throw new RecordEngineError(
              'FORBIDDEN',
              'Aggregate access is not permitted for one or more fields',
            );
          }
        }
        for (const field of plan.groupBy) {
          if (!constraints.groupableFieldIds?.includes(field.id)) {
            throw new RecordEngineError(
              'FORBIDDEN',
              'Grouping is not permitted for one or more fields',
            );
          }
        }
        await this.repository.assertSnapshotCurrent(transaction, snapshot);
        return await this.repository.aggregate(
          transaction,
          context,
          snapshot,
          plan,
          constraints,
        );
      },
    );
  }

  async update(
    context: RecordExecutionContext,
    objectId: string,
    recordId: string,
    expectedVersionValue: unknown,
    input: unknown,
  ): Promise<RecordView> {
    assertTrustedContext(context);
    const version = expectedVersion(expectedVersionValue);
    return await this.authorization.execute(
      context,
      objectId,
      'update',
      async (transaction, authorization) => {
        const snapshot = await this.loadSnapshot(
          context.workspaceId,
          objectId,
          transaction,
        );
        const object = getRootObject(snapshot);
        const constraints = normalizeAuthorizationConstraints(
          object,
          authorization.constraints,
        );
        assertWritableInput(object, input, constraints, 'update');
        const { dataByFieldId, relationOperations } = validateWrite(
          snapshot,
          object,
          input,
          'update',
        );
        assertWritableFields(constraints, Object.keys(dataByFieldId));
        assertWritableRelations(
          constraints,
          relationOperations.map((operation) => operation.relation.id),
        );
        const relatedRecordConstraintsByObjectId =
          await authorizeRelationTargets(
            snapshot,
            relationOperations,
            authorization,
          );
        await this.repository.assertSnapshotCurrent(transaction, snapshot);
        const record = await this.repository.update(
          transaction,
          context,
          snapshot,
          recordId,
          version,
          dataByFieldId,
          relationOperations,
          constraints,
          relatedRecordConstraintsByObjectId,
        );
        await this.outbox.append(
          transaction,
          this.event(context, record, 'updated'),
        );
        return toRecordView(
          await this.readAfterWrite(
            transaction,
            context,
            snapshot,
            object,
            record,
            authorization,
          ),
        );
      },
    );
  }

  async bulkCreate(
    context: RecordExecutionContext,
    objectId: string,
    inputs: readonly unknown[],
  ): Promise<RecordBulkResult> {
    assertTrustedContext(context);
    assertBulkSize(inputs);
    return await this.authorization.execute(
      context,
      objectId,
      'create',
      async (transaction, authorization) => {
        const snapshot = await this.loadSnapshot(
          context.workspaceId,
          objectId,
          transaction,
        );
        const object = getRootObject(snapshot);
        const constraints = normalizeAuthorizationConstraints(
          object,
          authorization.constraints,
        );
        const writes = inputs.map((input) => {
          assertWritableInput(object, input, constraints, 'create');
          const write = validateWrite(snapshot, object, input, 'create');
          assertWritableFields(constraints, Object.keys(write.dataByFieldId));
          assertWritableRelations(
            constraints,
            write.relationOperations.map((operation) => operation.relation.id),
          );
          return write;
        });
        await this.repository.assertSnapshotCurrent(transaction, snapshot);
        const results: RecordView[] = [];
        for (const write of writes) {
          const relatedConstraints = await authorizeRelationTargets(
            snapshot,
            write.relationOperations,
            authorization,
          );
          const record = await this.repository.create(
            transaction,
            context,
            snapshot,
            write.dataByFieldId,
            write.relationOperations,
            constraints,
            relatedConstraints,
          );
          await this.outbox.append(
            transaction,
            this.event(context, record, 'created'),
          );
          results.push(
            toRecordView(
              await this.readAfterWrite(
                transaction,
                context,
                snapshot,
                object,
                record,
                authorization,
              ),
            ),
          );
        }
        return { affected: results.length, records: results };
      },
    );
  }

  async bulkUpdate(
    context: RecordExecutionContext,
    objectId: string,
    items: readonly RecordBulkUpdateItem[],
  ): Promise<RecordBulkResult> {
    assertTrustedContext(context);
    assertBulkItems(items, true);
    return await this.authorization.execute(
      context,
      objectId,
      'update',
      async (transaction, authorization) => {
        const snapshot = await this.loadSnapshot(
          context.workspaceId,
          objectId,
          transaction,
        );
        const object = getRootObject(snapshot);
        const constraints = normalizeAuthorizationConstraints(
          object,
          authorization.constraints,
        );
        const writes = items.map((item) => {
          const version = expectedVersion(item.expectedVersion);
          assertWritableInput(object, item.input, constraints, 'update');
          const write = validateWrite(snapshot, object, item.input, 'update');
          assertWritableFields(constraints, Object.keys(write.dataByFieldId));
          assertWritableRelations(
            constraints,
            write.relationOperations.map((operation) => operation.relation.id),
          );
          return { item, version, write };
        });
        await this.repository.assertSnapshotCurrent(transaction, snapshot);
        const results: RecordView[] = [];
        for (const { item, version, write } of writes) {
          const relatedConstraints = await authorizeRelationTargets(
            snapshot,
            write.relationOperations,
            authorization,
          );
          const record = await this.repository.update(
            transaction,
            context,
            snapshot,
            item.recordId,
            version,
            write.dataByFieldId,
            write.relationOperations,
            constraints,
            relatedConstraints,
          );
          await this.outbox.append(
            transaction,
            this.event(context, record, 'updated'),
          );
          results.push(
            toRecordView(
              await this.readAfterWrite(
                transaction,
                context,
                snapshot,
                object,
                record,
                authorization,
              ),
            ),
          );
        }
        return { affected: results.length, records: results };
      },
    );
  }

  async bulkDelete(
    context: RecordExecutionContext,
    objectId: string,
    items: readonly RecordBulkDeleteItem[],
    mode: RecordDeleteMode = 'soft',
  ): Promise<RecordBulkDeleteResult> {
    assertTrustedContext(context);
    assertBulkItems(items, false);
    if (mode !== 'soft' && mode !== 'hard') {
      throw new RecordEngineError('INVALID_INPUT', 'Delete mode is invalid');
    }
    return await this.authorization.execute(
      context,
      objectId,
      'delete',
      async (transaction, authorization) => {
        const snapshot = await this.loadSnapshot(
          context.workspaceId,
          objectId,
          transaction,
        );
        const object = getRootObject(snapshot);
        const constraints = normalizeAuthorizationConstraints(
          object,
          authorization.constraints,
        );
        const relatedConstraints = await authorizeDeleteRelatedRecords(
          snapshot,
          object,
          constraints,
          authorization,
        );
        const versions = items.map((item) =>
          expectedVersion(item.expectedVersion),
        );
        await this.repository.assertSnapshotCurrent(transaction, snapshot);
        const recordIds: string[] = [];
        for (const [index, item] of items.entries()) {
          const record = await this.repository.delete(
            transaction,
            context,
            snapshot,
            item.recordId,
            versions[index]!,
            mode,
            constraints,
            relatedConstraints,
          );
          await this.outbox.append(
            transaction,
            this.event(
              context,
              record,
              mode === 'soft' ? 'soft-deleted' : 'hard-deleted',
            ),
          );
          recordIds.push(record.id);
        }
        return { affected: recordIds.length, recordIds };
      },
    );
  }

  async delete(
    context: RecordExecutionContext,
    objectId: string,
    recordId: string,
    expectedVersionValue: unknown,
    mode: RecordDeleteMode = 'soft',
  ): Promise<void> {
    assertTrustedContext(context);
    const version = expectedVersion(expectedVersionValue);
    if (mode !== 'soft' && mode !== 'hard') {
      throw new RecordEngineError('INVALID_INPUT', 'Delete mode is invalid');
    }
    await this.authorization.execute(
      context,
      objectId,
      'delete',
      async (transaction, authorization) => {
        const snapshot = await this.loadSnapshot(
          context.workspaceId,
          objectId,
          transaction,
        );
        const object = getRootObject(snapshot);
        const constraints = normalizeAuthorizationConstraints(
          object,
          authorization.constraints,
        );
        const relatedRecordConstraintsByRelationId =
          await authorizeDeleteRelatedRecords(
            snapshot,
            object,
            constraints,
            authorization,
          );
        await this.repository.assertSnapshotCurrent(transaction, snapshot);
        const result = await this.repository.delete(
          transaction,
          context,
          snapshot,
          recordId,
          version,
          mode,
          constraints,
          relatedRecordConstraintsByRelationId,
        );
        await this.outbox.append(
          transaction,
          this.event(
            context,
            result,
            mode === 'soft' ? 'soft-deleted' : 'hard-deleted',
          ),
        );
      },
    );
  }

  private async loadSnapshot(
    workspaceId: string,
    objectId: string,
    transaction: import('./record.ports').RecordTransaction,
  ): Promise<MetadataSchemaSnapshot> {
    if (!UUID_PATTERN.test(objectId)) {
      throw new RecordEngineError('INVALID_INPUT', 'objectId must be a UUID');
    }
    const snapshot = await this.metadataProvider.getSchemaSnapshot(
      { workspaceId },
      objectId,
      transaction,
    );
    getRootObject(snapshot);
    if (
      snapshot.workspaceId !== workspaceId ||
      snapshot.rootObjectId !== objectId
    ) {
      throw new RecordEngineError(
        'INVALID_METADATA',
        'Metadata provider returned a snapshot for a different workspace or object',
      );
    }
    return snapshot;
  }

  private async readAfterWrite(
    transaction: import('./record.ports').RecordTransaction,
    context: RecordExecutionContext,
    snapshot: MetadataSchemaSnapshot,
    object: MetadataSchemaSnapshot['objects'][number],
    record: RecordSnapshot,
    authorization: RecordAuthorizationContext,
  ): Promise<RecordSnapshot> {
    let constraints: RecordAuthorizationConstraints;
    try {
      constraints = normalizeAuthorizationConstraints(
        object,
        await authorization.authorizeRelatedObject(object.id, 'read'),
      );
    } catch (error) {
      if (error instanceof RecordEngineError && error.code === 'FORBIDDEN') {
        return { ...record, data: {} };
      }
      throw error;
    }
    const fields = object.fields
      .filter(
        (field) =>
          field.origin === 'custom' && isReadableField(constraints, field.id),
      )
      .map((field) => field.name);
    const visible = await this.repository.get(
      transaction,
      context,
      snapshot,
      record.id,
      fields,
      false,
      constraints,
      new Map(),
    );
    return visible ?? { ...record, data: {} };
  }

  private async expandSelectedRelations(
    transaction: import('./record.ports').RecordTransaction,
    context: RecordExecutionContext,
    snapshot: MetadataSchemaSnapshot,
    object: MetadataSchemaSnapshot['objects'][number],
    record: RecordSnapshot,
    selection: Map<string, NormalizedRelationSelection>,
    authorization: RecordAuthorizationContext,
  ): Promise<RecordSnapshot> {
    const relations = Object.fromEntries(
      Object.entries(record.relations ?? {}).filter(([name]) =>
        selection.has(name),
      ),
    );
    const projected: RecordSnapshot = { ...record, relations };

    for (const [name, nestedSelection] of selection) {
      if (nestedSelection === true) {
        continue;
      }
      const relation = object.relations.find(
        (candidate) =>
          (candidate.sourceObjectId === object.id &&
            candidate.sourceName === name) ||
          (candidate.targetObjectId === object.id &&
            candidate.targetName === name),
      );
      if (!relation) {
        throw new RecordEngineError(
          'INVALID_INPUT',
          'A selected relation is not part of the metadata snapshot',
        );
      }
      const relatedObjectId =
        relation.sourceObjectId === object.id && relation.sourceName === name
          ? relation.targetObjectId
          : relation.sourceObjectId;
      const relatedObjectInSnapshot = snapshot.objects.find(
        (candidate) => candidate.id === relatedObjectId,
      );
      if (!relatedObjectInSnapshot) {
        throw new RecordEngineError(
          'INVALID_METADATA',
          'Relation endpoint object is missing',
        );
      }
      const linked = relations[name] ?? [];
      const expanded: RecordSnapshot[] = [];
      for (const linkedRecord of linked) {
        const relatedSnapshot = await this.loadSnapshot(
          context.workspaceId,
          relatedObjectId,
          transaction,
        );
        const relatedObject = getRootObject(relatedSnapshot);
        const relatedConstraints = normalizeAuthorizationConstraints(
          relatedObject,
          await authorization.authorizeRelatedObject(relatedObjectId, 'read'),
        );
        const nestedConstraintsByRelationId = await authorizeReadableRelations(
          relatedSnapshot,
          relatedObject,
          relatedConstraints,
          authorization,
          nestedSelection,
        );
        const fields = relatedObject.fields
          .filter(
            (field) =>
              field.origin === 'custom' &&
              isReadableField(relatedConstraints, field.id),
          )
          .map((field) => field.name);
        const nestedRecord = await this.repository.get(
          transaction,
          context,
          relatedSnapshot,
          linkedRecord.id,
          fields,
          nestedConstraintsByRelationId.size > 0,
          relatedConstraints,
          nestedConstraintsByRelationId,
        );
        if (!nestedRecord) {
          continue;
        }
        expanded.push(
          await this.expandSelectedRelations(
            transaction,
            context,
            relatedSnapshot,
            relatedObject,
            nestedRecord,
            nestedSelection,
            authorization,
          ),
        );
      }
      relations[name] = expanded;
    }
    return projected;
  }

  private event(
    context: RecordExecutionContext,
    record: RecordSnapshot,
    operation: 'created' | 'updated' | 'soft-deleted' | 'hard-deleted',
  ) {
    return {
      id: randomUUID(),
      workspaceId: context.workspaceId,
      objectId: record.objectId,
      recordId: record.id,
      actorId: context.actorId ?? null,
      operation,
      recordVersion: record.version,
      occurredAt: new Date(),
      snapshot: {
        id: record.id,
        workspaceId: record.workspaceId,
        objectId: record.objectId,
        version: record.version,
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
        deletedAt: record.deletedAt,
      },
    };
  }
}

function projectRecord(
  record: RecordSnapshot,
  fields: MetadataSchemaSnapshot['objects'][number]['fields'],
  constraints: RecordAuthorizationConstraints,
): RecordSnapshot {
  if (constraints.readableFieldIds === undefined) {
    return record;
  }
  const readableNames = new Set(
    fields
      .filter(
        (field) =>
          field.origin === 'custom' &&
          constraints.readableFieldIds!.includes(field.id),
      )
      .map((field) => field.name),
  );
  return {
    ...record,
    data: Object.fromEntries(
      Object.entries(record.data).filter(([name]) => readableNames.has(name)),
    ),
  };
}

function toRecordView(record: RecordSnapshot): RecordView {
  for (const field of [
    'id',
    'objectId',
    'version',
    'createdAt',
    'updatedAt',
  ] as const) {
    const policy = RECORD_SYSTEM_FIELD_POLICIES[field];
    if (!policy.readable || !policy.projectable || !policy.internalUse) {
      throw new RecordEngineError(
        'FORBIDDEN',
        'A required public system field is not permitted by its policy',
      );
    }
  }
  return {
    id: record.id,
    objectId: record.objectId,
    version: record.version,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    data: record.data,
    ...(record.relations
      ? {
          relations: Object.fromEntries(
            Object.entries(record.relations).map(([name, linked]) => [
              name,
              linked.map(toRecordView),
            ]),
          ),
        }
      : {}),
  };
}

function isRecordSystemField(value: string): value is RecordSystemField {
  return Object.prototype.hasOwnProperty.call(
    RECORD_SYSTEM_FIELD_POLICIES,
    value,
  );
}

function assertBulkSize(items: readonly unknown[]): void {
  if (
    !Array.isArray(items) ||
    items.length < 1 ||
    items.length > MAX_BULK_RECORDS
  ) {
    throw new RecordEngineError(
      'INVALID_INPUT',
      `Bulk operations must contain between 1 and ${MAX_BULK_RECORDS} items`,
    );
  }
  try {
    const serialized = JSON.stringify(items);
    if (
      serialized === undefined ||
      Buffer.byteLength(serialized, 'utf8') > MAX_BULK_PAYLOAD_BYTES
    ) {
      throw new RecordEngineError(
        'INVALID_INPUT',
        'Bulk payload exceeds the maximum size',
      );
    }
  } catch (error) {
    if (error instanceof RecordEngineError) {
      throw error;
    }
    throw new RecordEngineError(
      'INVALID_INPUT',
      'Bulk payload must be valid JSON',
    );
  }
}

function assertBulkItems(
  items: readonly {
    recordId: string;
    expectedVersion: number;
    input?: unknown;
  }[],
  allowInput: boolean,
): void {
  assertBulkSize(items);
  const ids = new Set<string>();
  for (const item of items) {
    if (
      item === null ||
      typeof item !== 'object' ||
      Array.isArray(item) ||
      typeof item.recordId !== 'string' ||
      !UUID_PATTERN.test(item.recordId) ||
      Object.getPrototypeOf(item) !== Object.prototype ||
      Object.keys(item).some(
        (key) =>
          !(
            key === 'recordId' ||
            key === 'expectedVersion' ||
            (allowInput && key === 'input')
          ),
      )
    ) {
      throw new RecordEngineError('INVALID_INPUT', 'Bulk record id is invalid');
    }
    if (ids.has(item.recordId)) {
      throw new RecordEngineError(
        'INVALID_INPUT',
        'Bulk operations cannot contain duplicate record ids',
      );
    }
    ids.add(item.recordId);
    expectedVersion(item.expectedVersion);
  }
}

async function authorizeReadableRelations(
  snapshot: MetadataSchemaSnapshot,
  object: MetadataSchemaSnapshot['objects'][number],
  constraints: RecordAuthorizationConstraints,
  authorization: RecordAuthorizationContext,
  selection?: NormalizedRelationSelection,
): Promise<Map<string, RecordAuthorizationConstraints>> {
  const result = new Map<string, RecordAuthorizationConstraints>();
  if (selection instanceof Map) {
    for (const name of selection.keys()) {
      const relation = object.relations.find(
        (candidate) =>
          (candidate.sourceObjectId === object.id &&
            candidate.sourceName === name) ||
          (candidate.targetObjectId === object.id &&
            candidate.targetName === name),
      );
      if (
        !relation ||
        constraints.relationIds === undefined ||
        !constraints.relationIds.includes(relation.id)
      ) {
        throw new RecordEngineError(
          'FORBIDDEN',
          'The authorization decision does not permit one or more relation reads',
        );
      }
    }
  }
  if (selection === true && constraints.relationIds === undefined) {
    return result;
  }
  for (const relation of object.relations) {
    const relationNames = [
      ...(relation.sourceObjectId === object.id ? [relation.sourceName] : []),
      ...(relation.targetObjectId === object.id ? [relation.targetName] : []),
    ];
    const selectedNames = relationNames.filter(
      (name) =>
        selection === undefined || selection === true || selection.has(name),
    );
    if (selectedNames.length === 0) {
      continue;
    }
    if (
      constraints.relationIds === undefined ||
      !constraints.relationIds.includes(relation.id)
    ) {
      if (selection instanceof Map) {
        throw new RecordEngineError(
          'FORBIDDEN',
          'The authorization decision does not permit one or more relation reads',
        );
      }
      continue;
    }
    if (
      relation.sourceObjectId !== object.id &&
      relation.targetObjectId !== object.id
    ) {
      continue;
    }
    const relatedObjectId =
      relation.sourceObjectId === object.id
        ? relation.targetObjectId
        : relation.sourceObjectId;
    const relatedObject = snapshot.objects.find(
      (candidate) => candidate.id === relatedObjectId,
    );
    if (!relatedObject) {
      throw new RecordEngineError(
        'INVALID_METADATA',
        'Relation endpoint object is missing',
      );
    }
    const relatedDecisionConstraints =
      await authorization.authorizeRelatedObject(relatedObjectId, 'read');
    result.set(
      relation.id,
      normalizeAuthorizationConstraints(
        relatedObject as MetadataSchemaSnapshot['objects'][number],
        relatedDecisionConstraints,
      ),
    );
  }
  return result;
}

function normalizeRelationSelection(
  input: boolean | RecordRelationSelection | undefined,
): NormalizedRelationSelection | undefined {
  if (input === undefined || input === false) {
    return undefined;
  }
  if (input === true) {
    return true;
  }
  let nodes = 0;
  const visit = (
    selection: unknown,
    depth: number,
  ): Map<string, NormalizedRelationSelection> => {
    if (
      selection === null ||
      typeof selection !== 'object' ||
      Array.isArray(selection) ||
      (Object.getPrototypeOf(selection) !== Object.prototype &&
        Object.getPrototypeOf(selection) !== null) ||
      depth > MAX_RELATION_SELECTION_DEPTH
    ) {
      throw new RecordEngineError(
        'INVALID_INPUT',
        'Relation selection is invalid or exceeds its maximum depth',
      );
    }
    const result = new Map<string, NormalizedRelationSelection>();
    for (const [name, nested] of Object.entries(selection)) {
      if (++nodes > MAX_RELATION_SELECTION_NODES) {
        throw new RecordEngineError(
          'INVALID_INPUT',
          'Relation selection contains too many paths',
        );
      }
      if (nested === true) {
        result.set(name, true);
        continue;
      }
      result.set(name, visit(nested, depth + 1));
    }
    return result;
  };
  return visit(input, 0);
}

async function authorizeRelationTargets(
  snapshot: MetadataSchemaSnapshot,
  operations: readonly import('../domain/record.types').RecordRelationOperation[],
  authorization: RecordAuthorizationContext,
): Promise<Map<string, RecordAuthorizationConstraints>> {
  const result = new Map<string, RecordAuthorizationConstraints>();
  for (const operation of operations) {
    const relatedObjectId =
      operation.endpoint === 'source'
        ? operation.relation.targetObjectId
        : operation.relation.sourceObjectId;
    if (result.has(relatedObjectId)) {
      continue;
    }
    const relatedObject = snapshot.objects.find(
      (candidate) => candidate.id === relatedObjectId,
    );
    if (!relatedObject) {
      throw new RecordEngineError(
        'INVALID_METADATA',
        'Relation endpoint object is missing',
      );
    }
    const relatedDecisionConstraints =
      await authorization.authorizeRelatedObject(relatedObjectId, 'read');
    result.set(
      relatedObjectId,
      normalizeAuthorizationConstraints(
        relatedObject,
        relatedDecisionConstraints,
      ),
    );
  }
  return result;
}

async function authorizeDeleteRelatedRecords(
  snapshot: MetadataSchemaSnapshot,
  object: MetadataSchemaSnapshot['objects'][number],
  constraints: RecordAuthorizationConstraints,
  authorization: RecordAuthorizationContext,
): Promise<Map<string, RecordAuthorizationConstraints>> {
  const result = new Map<string, RecordAuthorizationConstraints>();
  if (constraints.relationIds === undefined) {
    return result;
  }
  for (const relation of object.relations) {
    if (!constraints.relationIds.includes(relation.id)) {
      continue;
    }
    const relatedObjectId =
      relation.sourceObjectId === object.id
        ? relation.targetObjectId
        : relation.sourceObjectId;
    const relatedObject = snapshot.objects.find(
      (candidate) => candidate.id === relatedObjectId,
    );
    if (!relatedObject) {
      throw new RecordEngineError(
        'INVALID_METADATA',
        'Relation endpoint object is missing',
      );
    }
    try {
      const relatedDecisionConstraints =
        await authorization.authorizeRelatedObject(relatedObjectId, 'read');
      result.set(
        relation.id,
        normalizeAuthorizationConstraints(
          relatedObject,
          relatedDecisionConstraints,
        ),
      );
    } catch (error) {
      if (!(error instanceof RecordEngineError) || error.code !== 'FORBIDDEN') {
        throw error;
      }
      // The repository denies deletion if this relation actually has links.
    }
  }
  return result;
}
