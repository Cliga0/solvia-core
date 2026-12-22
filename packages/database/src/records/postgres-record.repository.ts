import {
  MetadataFieldDefinition,
  MetadataObjectWithChildren,
  MetadataRelationDefinition,
  MetadataSchemaSnapshot,
} from '@solvia/metadata-engine';
import {
  RecordDeleteMode,
  RecordAggregatePlan,
  RecordAggregateResult,
  RecordAuthorizationConstraints,
  RecordAuthorizationPredicate,
  RecordAuthorizationValue,
  RecordEngineError,
  RecordExecutionContext,
  RecordPage,
  RecordQueryPlan,
  RecordRelationOperation,
  RecordRepository,
  RecordSnapshot,
  RecordTransaction,
} from '@solvia/record-engine';
import { randomUUID } from 'node:crypto';
import { EntityManager, QueryFailedError } from 'typeorm';

import {
  fieldColumnName,
  objectRecordTableName,
  PostgresRecordSchemaManager,
  quoteIdentifier,
} from './postgres-record-schema-manager';
import { getPostgresRecordManager } from './postgres-record-transaction';

const RECORD_SCHEMA = 'solvia_records';
const MAX_RELATION_RESULTS = 100;
const MAX_AGGREGATE_GROUPS = 200;
// Suppresses small result sets for both grouped and ungrouped aggregates. This
// reduces direct disclosure but does not prevent differencing attacks across
// repeated queries; callers still need an operation-specific access grant.
const MIN_AGGREGATE_GROUP_SIZE = 5;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type DbRecord = {
  id: string;
  workspace_id: string;
  version: number;
  created_at: Date | string;
  updated_at: Date | string;
  deleted_at: Date | string | null;
  [key: string]: unknown;
};

type LockKey = { objectId: string; tableName: string; recordId: string };

function mutationRows<T>(result: unknown): T[] {
  if (
    Array.isArray(result) &&
    result.length === 2 &&
    Array.isArray(result[0]) &&
    typeof result[1] === 'number'
  ) {
    return result[0] as T[];
  }
  return Array.isArray(result) ? (result as T[]) : [];
}

function qualified(name: string): string {
  return `${quoteIdentifier(RECORD_SCHEMA)}.${quoteIdentifier(name)}`;
}

export function compileRecordPredicate(
  predicate: RecordAuthorizationPredicate,
  object: MetadataObjectWithChildren,
  parameters: unknown[],
): string {
  const bind = (
    value: RecordAuthorizationValue,
    field: MetadataFieldDefinition,
  ): string => {
    parameters.push(
      field.dataType === 'JSON' && value !== null
        ? JSON.stringify(value)
        : value,
    );
    const parameter = `$${parameters.length}`;
    return field.dataType === 'JSON' && value !== null
      ? `${parameter}::jsonb`
      : parameter;
  };
  const visit = (current: RecordAuthorizationPredicate): string => {
    if ('terms' in current) {
      const joiner = current.op === 'and' ? ' AND ' : ' OR ';
      return `(${current.terms.map(visit).join(joiner)})`;
    }
    if ('term' in current) {
      return `(NOT ${visit(current.term)})`;
    }
    const fieldId = current.path[1];
    const field = object.fields.find(
      (candidate) => candidate.id === fieldId && candidate.origin === 'custom',
    );
    if (!field) {
      throw new RecordEngineError(
        'FORBIDDEN',
        'The authorization filter references an unsupported field',
      );
    }
    const column = quoteIdentifier(fieldColumnName(field.id));
    if (current.op === 'exists') {
      return `${column} IS ${current.value ? 'NOT ' : ''}NULL`;
    }
    if (current.op === 'in' || current.op === 'notIn') {
      if (!Array.isArray(current.value) || current.value.length === 0) {
        throw new RecordEngineError(
          'FORBIDDEN',
          'The authorization filter contains an invalid value list',
        );
      }
      const comparison =
        current.op === 'in' ? 'IS NOT DISTINCT FROM' : 'IS DISTINCT FROM';
      const joiner = current.op === 'in' ? ' OR ' : ' AND ';
      return `(${current.value
        .map((value) => `${column} ${comparison} ${bind(value, field)}`)
        .join(joiner)})`;
    }
    const value = current.value;
    if (value === null && (current.op === 'eq' || current.op === 'neq')) {
      return `${column} IS ${current.op === 'neq' ? 'NOT ' : ''}NULL`;
    }
    const operators: Record<
      'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte',
      string
    > = {
      eq: '=',
      neq: '<>',
      gt: '>',
      gte: '>=',
      lt: '<',
      lte: '<=',
    };
    if (current.op === 'eq' || current.op === 'neq') {
      return `${column} ${current.op === 'eq' ? 'IS NOT DISTINCT FROM' : 'IS DISTINCT FROM'} ${bind(value as RecordAuthorizationValue, field)}`;
    }
    return `${column} ${operators[current.op]} ${bind(value as RecordAuthorizationValue, field)}`;
  };
  return visit(predicate);
}

function assertRepositoryWorkspace(
  context: RecordExecutionContext,
  snapshot: MetadataSchemaSnapshot,
): void {
  if (
    context === null ||
    typeof context !== 'object' ||
    typeof context.workspaceId !== 'string' ||
    !UUID_PATTERN.test(context.workspaceId) ||
    context.principal === null ||
    typeof context.principal !== 'object' ||
    (context.actorId !== undefined &&
      context.actorId !== null &&
      (typeof context.actorId !== 'string' ||
        context.actorId.length === 0 ||
        context.actorId.length > 200 ||
        context.actorId.includes('\0'))) ||
    snapshot === null ||
    typeof snapshot !== 'object' ||
    snapshot.workspaceId !== context.workspaceId
  ) {
    throw new RecordEngineError(
      'FORBIDDEN',
      'A matching trusted workspace and metadata snapshot are required',
    );
  }
  if (
    !Array.isArray(snapshot.objects) ||
    typeof snapshot.rootObjectId !== 'string' ||
    !UUID_PATTERN.test(snapshot.rootObjectId) ||
    !snapshot.objects.some(
      (object) =>
        object.id === snapshot.rootObjectId &&
        object.workspaceId === context.workspaceId,
    ) ||
    snapshot.objects.some(
      (object) => object.workspaceId !== context.workspaceId,
    )
  ) {
    throw new RecordEngineError(
      'INVALID_METADATA',
      'The metadata snapshot is inconsistent with the trusted workspace',
    );
  }
}

function asDate(value: Date | string | null): Date | null {
  if (value === null) {
    return null;
  }
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new RecordEngineError(
      'PERSISTENCE_ERROR',
      'PostgreSQL returned an invalid timestamp',
    );
  }
  return date;
}

function normalizeAggregateValue(
  operation: RecordAggregatePlan['operations'][number]['operation'],
  value: unknown,
): number | string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (operation === 'COUNT') {
    return String(value);
  }
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      throw new RecordEngineError(
        'PERSISTENCE_ERROR',
        'PostgreSQL returned an invalid aggregate value',
      );
    }
    return value.toISOString();
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string') {
    return value;
  }
  throw new RecordEngineError(
    'PERSISTENCE_ERROR',
    'PostgreSQL returned an invalid aggregate value',
  );
}

function asCalendarDate(value: unknown): string {
  let dateValue = value;
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    const pad = (part: number) => String(part).padStart(2, '0');
    dateValue = `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
  }
  if (!isValidCalendarDate(dateValue)) {
    throw new RecordEngineError(
      'PERSISTENCE_ERROR',
      'PostgreSQL returned an invalid date value',
    );
  }
  return dateValue;
}

function dataProjection(
  row: DbRecord,
  fields: MetadataFieldDefinition[],
): Record<string, unknown> {
  const data: Record<string, unknown> = {};
  for (const field of fields) {
    if (field.origin !== 'custom') {
      throw new RecordEngineError(
        'INVALID_INPUT',
        `System field ${field.name} is not selectable`,
      );
    }
    let value = Object.prototype.hasOwnProperty.call(row, field.id)
      ? row[field.id]
      : row[fieldColumnName(field.id)];
    if (field.dataType === 'NUMBER' && value !== null && value !== undefined) {
      value = Number(value);
      if (!Number.isFinite(value)) {
        throw new RecordEngineError(
          'PERSISTENCE_ERROR',
          `Stored number for ${field.name} is invalid`,
        );
      }
    } else if (
      field.dataType === 'DATE' &&
      value !== null &&
      value !== undefined
    ) {
      value = asCalendarDate(value);
    } else if (
      field.dataType === 'DATETIME' &&
      value !== null &&
      value !== undefined
    ) {
      value = asDate(value as Date | string)?.toISOString();
    }
    data[field.name] = value;
  }
  return data;
}

function snapshotFromRow(
  row: DbRecord,
  object: MetadataObjectWithChildren,
  fields: MetadataFieldDefinition[],
): RecordSnapshot {
  const createdAt = asDate(row.created_at);
  const updatedAt = asDate(row.updated_at);
  if (!createdAt || !updatedAt) {
    throw new RecordEngineError(
      'PERSISTENCE_ERROR',
      'Record timestamps are missing',
    );
  }
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    objectId: object.id,
    version: Number(row.version),
    createdAt,
    updatedAt,
    deletedAt: asDate(row.deleted_at),
    data: dataProjection(row, fields),
  };
}

function encodeCursor(
  value: unknown,
  id: string,
  fieldId: string,
  direction: string,
): string {
  return Buffer.from(
    JSON.stringify({ v: 1, value, id, fieldId, direction }),
    'utf8',
  ).toString('base64url');
}

function decodeCursor(
  cursor: string,
  fieldId: string,
  direction: string,
  field?: MetadataFieldDefinition,
): { value: unknown; id: string } {
  try {
    const decoded: unknown = JSON.parse(
      Buffer.from(cursor, 'base64url').toString('utf8'),
    );
    if (!decoded || typeof decoded !== 'object') {
      throw new Error('cursor');
    }
    const value = decoded as Record<string, unknown>;
    if (
      value.v !== 1 ||
      value.fieldId !== fieldId ||
      value.direction !== direction ||
      typeof value.id !== 'string' ||
      !UUID_PATTERN.test(value.id) ||
      !(
        value.value === null ||
        ['string', 'number', 'boolean'].includes(typeof value.value)
      )
    ) {
      throw new Error('cursor');
    }
    if (field && !isValidCursorValue(field, value.value)) {
      throw new Error('cursor value');
    }
    return { value: value.value, id: value.id };
  } catch {
    throw new RecordEngineError(
      'INVALID_INPUT',
      'Pagination cursor is invalid for this query',
    );
  }
}

function isValidCursorValue(
  field: MetadataFieldDefinition,
  value: unknown,
): boolean {
  if (value === null) {
    return true;
  }
  switch (field.dataType) {
    case 'TEXT':
    case 'ENUM':
      return typeof value === 'string';
    case 'NUMBER':
      return typeof value === 'number' && Number.isFinite(value);
    case 'BOOLEAN':
      return typeof value === 'boolean';
    case 'DATE':
      return isValidCalendarDate(value);
    case 'DATETIME':
      return isValidDateTime(value);
    case 'UUID':
      return typeof value === 'string' && UUID_PATTERN.test(value);
    case 'JSON':
      return false;
  }
}

function isValidCalendarDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return (
    !Number.isNaN(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value
  );
}

function isValidDateTime(value: unknown): value is string {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(
      value,
    )
  ) {
    return false;
  }
  const calendarDate = value.slice(0, 10);
  const parsedDate = new Date(`${calendarDate}T00:00:00.000Z`);
  const timeMatch = /^\d{4}-\d{2}-\d{2}T(\d{2}):(\d{2}):(\d{2})/.exec(value);
  const offsetMatch = /[+-](\d{2}):(\d{2})$/.exec(value);
  return (
    !Number.isNaN(parsedDate.getTime()) &&
    parsedDate.toISOString().slice(0, 10) === calendarDate &&
    timeMatch !== null &&
    Number(timeMatch[1]) <= 23 &&
    Number(timeMatch[2]) <= 59 &&
    Number(timeMatch[3]) <= 59 &&
    (offsetMatch === null ||
      (Number(offsetMatch[1]) <= 23 && Number(offsetMatch[2]) <= 59)) &&
    !Number.isNaN(Date.parse(value))
  );
}

export class PostgresRecordRepository implements RecordRepository {
  private readonly schemaManager: PostgresRecordSchemaManager;

  constructor() {
    this.schemaManager = new PostgresRecordSchemaManager();
  }

  async assertSnapshotCurrent(
    transaction: RecordTransaction,
    snapshot: MetadataSchemaSnapshot,
  ): Promise<void> {
    const manager = getPostgresRecordManager(transaction);
    const ids = Object.keys(snapshot.objectVersionById).sort();
    for (const id of ids) {
      const rows = (await manager.query(
        'SELECT "version" FROM "solvia_metadata"."metadata_object" WHERE "workspace_id" = $1 AND "id" = $2 FOR SHARE',
        [snapshot.workspaceId, id],
      )) as Array<{ version: number }>;
      if (
        !rows[0] ||
        Number(rows[0].version) !== snapshot.objectVersionById[id]
      ) {
        throw new RecordEngineError(
          'SCHEMA_CHANGED',
          'Metadata changed before the record operation could commit',
        );
      }
    }
  }

  async create(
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
  ): Promise<RecordSnapshot> {
    assertRepositoryWorkspace(context, snapshot);
    return await this.withPersistenceErrors(async () => {
      const manager = getPostgresRecordManager(transaction);
      const object = this.root(snapshot);
      const recordId = randomUUID();
      await this.ensureObjectTables(manager, context.workspaceId, snapshot, [
        object.id,
        ...relationOperations.map((operation) =>
          operation.endpoint === 'source'
            ? operation.relation.targetObjectId
            : operation.relation.sourceObjectId,
        ),
      ]);
      const tableName = await this.schemaManager.ensureObjectTable(
        manager,
        context.workspaceId,
        object,
      );
      const relationTables = await this.ensureOperationRelations(
        manager,
        context.workspaceId,
        snapshot,
        relationOperations,
      );
      await this.assertRelatedRecordsAccessible(
        manager,
        context.workspaceId,
        snapshot,
        relationOperations,
        relatedRecordConstraintsByObjectId,
      );
      const lockKeys = this.relatedLockKeys(
        snapshot,
        relationOperations,
        relationTables,
        recordId,
        false,
      );
      await this.lockRecords(manager, context.workspaceId, lockKeys);
      // The first check protects against obvious invalid references. Recheck
      // after the target row locks so a concurrent update cannot make a target
      // fail its authorization predicate while this transaction waits.
      await this.assertRelatedRecordsAccessible(
        manager,
        context.workspaceId,
        snapshot,
        relationOperations,
        relatedRecordConstraintsByObjectId,
      );
      const writtenFields = object.fields.filter(
        (field) =>
          field.origin === 'custom' &&
          Object.prototype.hasOwnProperty.call(dataByFieldId, field.id),
      );
      const columns = [
        '"id"',
        '"workspace_id"',
        '"version"',
        ...writtenFields.map((field) =>
          quoteIdentifier(fieldColumnName(field.id)),
        ),
      ];
      const parameters: unknown[] = [
        recordId,
        context.workspaceId,
        1,
        ...writtenFields.map((field) => dataByFieldId[field.id]),
      ];
      const values = parameters.map((_, index) => `$${index + 1}`).join(', ');
      const rows = (await manager.query(
        `INSERT INTO ${qualified(tableName)} (${columns.join(', ')}) VALUES (${values}) RETURNING *`,
        parameters,
      )) as DbRecord[];
      const row = rows[0];
      if (!row) {
        throw new RecordEngineError(
          'PERSISTENCE_ERROR',
          'Record insert returned no row',
        );
      }
      if (constraints.recordFilter) {
        const parameters: unknown[] = [context.workspaceId, recordId];
        const predicate = compileRecordPredicate(
          constraints.recordFilter,
          object,
          parameters,
        );
        const visible = (await manager.query(
          `SELECT 1 FROM ${qualified(tableName)} WHERE "workspace_id" = $1 AND "id" = $2 AND "deleted_at" IS NULL AND ${predicate}`,
          parameters,
        )) as unknown[];
        if (visible.length === 0) {
          throw new RecordEngineError(
            'FORBIDDEN',
            'The created record does not satisfy its authorization constraint',
          );
        }
      }
      const changedPeers = await this.applyRelationOperations(
        manager,
        context.workspaceId,
        snapshot,
        recordId,
        relationOperations,
        relationTables,
        'create',
      );
      await this.incrementPeerVersions(
        manager,
        context.workspaceId,
        changedPeers,
        object.id,
        recordId,
      );
      return snapshotFromRow(
        row,
        object,
        object.fields.filter(
          (field) =>
            field.origin === 'custom' &&
            (constraints.readableFieldIds === undefined ||
              constraints.readableFieldIds.includes(field.id)),
        ),
      );
    });
  }

  async get(
    transaction: RecordTransaction,
    context: RecordExecutionContext,
    snapshot: MetadataSchemaSnapshot,
    recordId: string,
    fieldNames: string[],
    includeRelations: boolean,
    constraints: RecordAuthorizationConstraints,
    relatedRecordConstraintsByRelationId: ReadonlyMap<
      string,
      RecordAuthorizationConstraints
    >,
  ): Promise<RecordSnapshot | null> {
    assertRepositoryWorkspace(context, snapshot);
    return await this.withPersistenceErrors(async () => {
      const manager = getPostgresRecordManager(transaction);
      const object = this.root(snapshot);
      const fields = this.selectFields(object, fieldNames);
      const relatedObjectIds = new Set<string>();
      if (includeRelations) {
        for (const relation of object.relations) {
          if (!relatedRecordConstraintsByRelationId.has(relation.id)) {
            continue;
          }
          relatedObjectIds.add(
            relation.sourceObjectId === object.id
              ? relation.targetObjectId
              : relation.sourceObjectId,
          );
        }
        await this.ensureObjectTables(manager, context.workspaceId, snapshot, [
          object.id,
          ...relatedObjectIds,
        ]);
      }
      const tableName = await this.schemaManager.ensureObjectTable(
        manager,
        context.workspaceId,
        object,
      );
      const row = await this.selectRecord(
        manager,
        tableName,
        context.workspaceId,
        recordId,
        fields,
        object,
        false,
        constraints.recordFilter,
      );
      if (!row) {
        return null;
      }
      const result = snapshotFromRow(row, object, fields);
      if (includeRelations) {
        result.relations = await this.loadRelations(
          manager,
          context.workspaceId,
          snapshot,
          result,
          relatedRecordConstraintsByRelationId,
        );
      }
      return result;
    });
  }

  async find(
    transaction: RecordTransaction,
    context: RecordExecutionContext,
    snapshot: MetadataSchemaSnapshot,
    plan: RecordQueryPlan,
    constraints: RecordAuthorizationConstraints,
  ): Promise<RecordPage> {
    assertRepositoryWorkspace(context, snapshot);
    return await this.withPersistenceErrors(async () => {
      const manager = getPostgresRecordManager(transaction);
      const object = this.root(snapshot);
      const fields = this.selectFields(
        object,
        plan.fields.map((field) => field.name),
      );
      const tableName = await this.schemaManager.ensureObjectTable(
        manager,
        context.workspaceId,
        object,
      );
      const sortField = plan.sort?.field;
      const sortColumn = sortField
        ? quoteIdentifier(fieldColumnName(sortField.id))
        : '"id"';
      const direction = plan.sort?.direction ?? 'ASC';
      const cursorFieldId = sortField?.id ?? 'id';
      const selectedFields = [
        ...new Map(
          [...fields, ...(sortField ? [sortField] : [])].map((field) => [
            field.id,
            field,
          ]),
        ).values(),
      ];
      const selectedColumns = selectedFields.map(
        (field) =>
          `${quoteIdentifier(fieldColumnName(field.id))} AS ${quoteIdentifier(field.id)}`,
      );
      const selectColumns = [
        '"id"',
        '"workspace_id"',
        '"version"',
        '"created_at"',
        '"updated_at"',
        '"deleted_at"',
        ...selectedColumns,
      ];
      const parameters: unknown[] = [context.workspaceId];
      const where = ['"workspace_id" = $1', '"deleted_at" IS NULL'];
      const bind = (value: unknown) => {
        parameters.push(value);
        return `$${parameters.length}`;
      };

      for (const filter of plan.filters) {
        const column = quoteIdentifier(fieldColumnName(filter.field.id));
        if (filter.operator === 'isNull') {
          where.push(`${column} IS ${filter.value ? '' : 'NOT '}NULL`);
        } else if (
          (filter.operator === 'eq' || filter.operator === 'neq') &&
          filter.value === null
        ) {
          where.push(
            `${column} IS ${filter.operator === 'neq' ? 'NOT ' : ''}NULL`,
          );
        } else if (filter.operator === 'in') {
          const values = filter.value as unknown[];
          const nonNull = values.filter((value) => value !== null);
          const hasNull = nonNull.length !== values.length;
          const conditions: string[] = [];
          if (nonNull.length > 0) {
            conditions.push(`${column} IN (${nonNull.map(bind).join(', ')})`);
          }
          if (hasNull) {
            conditions.push(`${column} IS NULL`);
          }
          where.push(`(${conditions.join(' OR ')})`);
        } else if (filter.operator === 'contains') {
          where.push(`POSITION(${bind(filter.value)} IN ${column}) > 0`);
        } else {
          const operators: Record<string, string> = {
            eq: '=',
            neq: '<>',
            gt: '>',
            gte: '>=',
            lt: '<',
            lte: '<=',
          };
          where.push(
            `${column} ${operators[filter.operator]} ${bind(filter.value)}`,
          );
        }
      }

      if (constraints.recordFilter) {
        where.push(
          compileRecordPredicate(constraints.recordFilter, object, parameters),
        );
      }

      if (plan.after) {
        const cursor = decodeCursor(
          plan.after,
          cursorFieldId,
          direction,
          sortField,
        );
        if (!sortField) {
          where.push(`"id" > ${bind(cursor.id)}`);
        } else if (cursor.value === null) {
          where.push(`(${sortColumn} IS NULL AND "id" > ${bind(cursor.id)})`);
        } else {
          const valueParameter = bind(cursor.value);
          const idParameter = bind(cursor.id);
          const comparison = direction === 'ASC' ? '>' : '<';
          where.push(
            `(${sortColumn} ${comparison} ${valueParameter} OR (${sortColumn} = ${valueParameter} AND "id" > ${idParameter}) OR ${sortColumn} IS NULL)`,
          );
        }
      }

      const limitParameter = bind(plan.limit + 1);
      const order = sortField
        ? `${sortColumn} ${direction} NULLS LAST, "id" ASC`
        : '"id" ASC';
      const rows = (await manager.query(
        `SELECT ${selectColumns.join(', ')} FROM ${qualified(tableName)} WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ${limitParameter}`,
        parameters,
      )) as DbRecord[];
      const hasMore = rows.length > plan.limit;
      const pageRows = rows.slice(0, plan.limit);
      const items = pageRows.map((row) => snapshotFromRow(row, object, fields));
      const last = pageRows.at(-1);
      const nextCursor =
        hasMore && last
          ? encodeCursor(
              sortField
                ? sortField.dataType === 'DATE'
                  ? asCalendarDate(last[sortField.id])
                  : last[sortField.id]
                : last.id,
              last.id,
              cursorFieldId,
              direction,
            )
          : null;
      return { items, nextCursor };
    });
  }

  async aggregate(
    transaction: RecordTransaction,
    context: RecordExecutionContext,
    snapshot: MetadataSchemaSnapshot,
    plan: RecordAggregatePlan,
    constraints: RecordAuthorizationConstraints,
  ): Promise<RecordAggregateResult> {
    assertRepositoryWorkspace(context, snapshot);
    return await this.withPersistenceErrors(async () => {
      const manager = getPostgresRecordManager(transaction);
      const object = this.root(snapshot);
      const tableName = await this.schemaManager.ensureObjectTable(
        manager,
        context.workspaceId,
        object,
      );
      const parameters: unknown[] = [context.workspaceId];
      const where = ['"workspace_id" = $1', '"deleted_at" IS NULL'];
      const bind = (value: unknown) => {
        parameters.push(value);
        return `$${parameters.length}`;
      };

      for (const filter of plan.filters) {
        const column = quoteIdentifier(fieldColumnName(filter.field.id));
        if (filter.operator === 'isNull') {
          where.push(`${column} IS ${filter.value ? '' : 'NOT '}NULL`);
        } else if (
          (filter.operator === 'eq' || filter.operator === 'neq') &&
          filter.value === null
        ) {
          where.push(
            `${column} IS ${filter.operator === 'neq' ? 'NOT ' : ''}NULL`,
          );
        } else if (filter.operator === 'in') {
          const values = filter.value as unknown[];
          const nonNull = values.filter((value) => value !== null);
          const hasNull = nonNull.length !== values.length;
          const conditions: string[] = [];
          if (nonNull.length > 0) {
            conditions.push(`${column} IN (${nonNull.map(bind).join(', ')})`);
          }
          if (hasNull) {
            conditions.push(`${column} IS NULL`);
          }
          where.push(`(${conditions.join(' OR ')})`);
        } else if (filter.operator === 'contains') {
          where.push(`POSITION(${bind(filter.value)} IN ${column}) > 0`);
        } else {
          const operators: Record<string, string> = {
            eq: '=',
            neq: '<>',
            gt: '>',
            gte: '>=',
            lt: '<',
            lte: '<=',
          };
          where.push(
            `${column} ${operators[filter.operator]} ${bind(filter.value)}`,
          );
        }
      }
      if (constraints.recordFilter) {
        where.push(
          compileRecordPredicate(constraints.recordFilter, object, parameters),
        );
      }

      const groupColumns = plan.groupBy.map(
        (field, index) =>
          `${quoteIdentifier(fieldColumnName(field.id))} AS ${quoteIdentifier(`g${index}`)}`,
      );
      const aggregateColumns = plan.operations.map((entry) => {
        const column = entry.field
          ? quoteIdentifier(fieldColumnName(entry.field.id))
          : '*';
        const expression = `${entry.operation}(${column})`;
        return `${expression} AS ${quoteIdentifier(entry.alias)}`;
      });
      const groupBy = plan.groupBy.length
        ? ` GROUP BY ${plan.groupBy
            .map((field) => quoteIdentifier(fieldColumnName(field.id)))
            .join(', ')} HAVING COUNT(*) >= ${MIN_AGGREGATE_GROUP_SIZE}`
        : ` HAVING COUNT(*) >= ${MIN_AGGREGATE_GROUP_SIZE}`;
      const orderBy = plan.groupBy.length
        ? ` ORDER BY ${plan.groupBy
            .map((field) => quoteIdentifier(fieldColumnName(field.id)))
            .join(', ')}`
        : '';
      const limit = plan.groupBy.length
        ? ` LIMIT ${bind(MAX_AGGREGATE_GROUPS + 1)}`
        : '';
      const rows = (await manager.query(
        `SELECT ${[...groupColumns, ...aggregateColumns].join(', ')} FROM ${qualified(tableName)} WHERE ${where.join(' AND ')}${groupBy}${orderBy}${limit}`,
        parameters,
      )) as Array<Record<string, unknown>>;
      if (rows.length > MAX_AGGREGATE_GROUPS) {
        throw new RecordEngineError(
          'CONFLICT',
          'Aggregate result exceeds the bounded group limit',
        );
      }
      return {
        groups: rows.map((row) => ({
          key: Object.fromEntries(
            plan.groupBy.map((field, index) => [field.name, row[`g${index}`]]),
          ),
          values: Object.fromEntries(
            plan.operations.map((entry) => [
              entry.alias,
              normalizeAggregateValue(entry.operation, row[entry.alias]),
            ]),
          ),
        })),
      };
    });
  }

  async update(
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
  ): Promise<RecordSnapshot> {
    assertRepositoryWorkspace(context, snapshot);
    return await this.withPersistenceErrors(async () => {
      const manager = getPostgresRecordManager(transaction);
      const object = this.root(snapshot);
      await this.ensureObjectTables(manager, context.workspaceId, snapshot, [
        object.id,
        ...relationOperations.map((operation) =>
          operation.endpoint === 'source'
            ? operation.relation.targetObjectId
            : operation.relation.sourceObjectId,
        ),
      ]);
      const tableName = await this.schemaManager.ensureObjectTable(
        manager,
        context.workspaceId,
        object,
      );
      const visibleRoot = await this.selectRecord(
        manager,
        tableName,
        context.workspaceId,
        recordId,
        [],
        object,
        false,
        constraints.recordFilter,
      );
      if (!visibleRoot) {
        throw new RecordEngineError('NOT_FOUND', 'Record was not found');
      }
      const relationTables = await this.ensureOperationRelations(
        manager,
        context.workspaceId,
        snapshot,
        relationOperations,
      );
      await this.assertRelatedRecordsAccessible(
        manager,
        context.workspaceId,
        snapshot,
        relationOperations,
        relatedRecordConstraintsByObjectId,
      );
      const oldLinks = await this.readOperationLinks(
        manager,
        context.workspaceId,
        recordId,
        relationOperations,
        relationTables,
      );
      await this.assertRelatedRecordsAccessible(
        manager,
        context.workspaceId,
        snapshot,
        relationOperations,
        relatedRecordConstraintsByObjectId,
        new Map(oldLinks.map((link) => [link.relationId, link.ids])),
      );
      const lockKeys = this.relatedLockKeys(
        snapshot,
        relationOperations,
        relationTables,
        recordId,
        true,
        oldLinks,
      );
      await this.lockRecords(
        manager,
        context.workspaceId,
        lockKeys,
        new Set([`${object.id}:${recordId}`]),
      );
      const verifiedLinks = await this.readOperationLinks(
        manager,
        context.workspaceId,
        recordId,
        relationOperations,
        relationTables,
      );
      if (JSON.stringify(oldLinks) !== JSON.stringify(verifiedLinks)) {
        throw new RecordEngineError(
          'CONFLICT',
          'Relations changed concurrently; retry the update',
        );
      }

      // Validate both the requested replacement targets and the currently
      // linked targets while their rows remain locked. This closes the
      // authorization-check/relationship-write race for target predicates.
      await this.assertRelatedRecordsAccessible(
        manager,
        context.workspaceId,
        snapshot,
        relationOperations,
        relatedRecordConstraintsByObjectId,
      );
      await this.assertRelatedRecordsAccessible(
        manager,
        context.workspaceId,
        snapshot,
        relationOperations,
        relatedRecordConstraintsByObjectId,
        new Map(verifiedLinks.map((link) => [link.relationId, link.ids])),
      );

      const fields = object.fields.filter(
        (field) =>
          field.origin === 'custom' &&
          Object.prototype.hasOwnProperty.call(dataByFieldId, field.id),
      );
      const assignments = fields.map(
        (field, index) =>
          `${quoteIdentifier(fieldColumnName(field.id))} = $${index + 1}`,
      );
      const parameters: unknown[] = fields.map(
        (field) => dataByFieldId[field.id],
      );
      parameters.push(context.workspaceId, recordId, expectedVersion);
      const workspaceParameter = `$${parameters.length - 2}`;
      const idParameter = `$${parameters.length - 1}`;
      const versionParameter = `$${parameters.length}`;
      const authorizationPredicate = constraints.recordFilter
        ? ` AND ${compileRecordPredicate(constraints.recordFilter, object, parameters)}`
        : '';
      const assignmentsSql = assignments.length
        ? `${assignments.join(', ')}, `
        : '';
      const rows = mutationRows<DbRecord>(
        await manager.query(
          `UPDATE ${qualified(tableName)} SET ${assignmentsSql}"version" = "version" + 1, "updated_at" = now() WHERE "workspace_id" = ${workspaceParameter} AND "id" = ${idParameter} AND "version" = ${versionParameter} AND "deleted_at" IS NULL${authorizationPredicate} RETURNING *`,
          parameters,
        ),
      );
      if (!rows[0]) {
        await this.throwMissingOrVersionConflict(
          manager,
          tableName,
          context.workspaceId,
          recordId,
          expectedVersion,
          object,
          constraints.recordFilter,
        );
      }

      const changedPeers = await this.applyRelationOperations(
        manager,
        context.workspaceId,
        snapshot,
        recordId,
        relationOperations,
        relationTables,
        'update',
        oldLinks,
      );
      await this.incrementPeerVersions(
        manager,
        context.workspaceId,
        changedPeers,
        object.id,
        recordId,
      );
      return snapshotFromRow(
        rows[0],
        object,
        object.fields.filter(
          (field) =>
            field.origin === 'custom' &&
            (constraints.readableFieldIds === undefined ||
              constraints.readableFieldIds.includes(field.id)),
        ),
      );
    });
  }

  async delete(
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
  ): Promise<RecordSnapshot> {
    assertRepositoryWorkspace(context, snapshot);
    return await this.withPersistenceErrors(async () => {
      const manager = getPostgresRecordManager(transaction);
      const object = this.root(snapshot);
      await this.ensureObjectTables(
        manager,
        context.workspaceId,
        snapshot,
        snapshot.objects.map((candidate) => candidate.id),
      );
      const tableName = await this.schemaManager.ensureObjectTable(
        manager,
        context.workspaceId,
        object,
      );
      const visibleRoot = await this.selectRecord(
        manager,
        tableName,
        context.workspaceId,
        recordId,
        [],
        object,
        false,
        constraints.recordFilter,
      );
      if (!visibleRoot) {
        throw new RecordEngineError('NOT_FOUND', 'Record was not found');
      }
      const relations = object.relations;
      const relationTables = new Map<string, string>();
      for (const relation of [...relations].sort((left, right) =>
        left.id.localeCompare(right.id),
      )) {
        relationTables.set(
          relation.id,
          await this.schemaManager.ensureRelationTable(
            manager,
            context.workspaceId,
            relation,
            snapshot,
          ),
        );
      }
      const before = await this.readAllIncidentLinks(
        manager,
        context.workspaceId,
        object,
        recordId,
        relations,
        relationTables,
      );
      const lockKeys: LockKey[] = [
        { objectId: object.id, tableName, recordId },
      ];
      for (const item of before) {
        const otherObjectId =
          item.endpoint === 'source'
            ? item.relation.targetObjectId
            : item.relation.sourceObjectId;
        const otherTableName = objectRecordTableName(otherObjectId);
        for (const id of item.ids) {
          lockKeys.push({
            objectId: otherObjectId,
            tableName: otherTableName,
            recordId: id,
          });
        }
      }
      await this.lockRecords(
        manager,
        context.workspaceId,
        lockKeys,
        new Set([`${object.id}:${recordId}`]),
      );
      const currentRecord = await this.selectRecord(
        manager,
        tableName,
        context.workspaceId,
        recordId,
        [],
        object,
        true,
        constraints.recordFilter,
      );
      if (!currentRecord || currentRecord.deleted_at !== null) {
        throw new RecordEngineError('NOT_FOUND', 'Record was not found');
      }
      if (Number(currentRecord.version) !== expectedVersion) {
        throw new RecordEngineError(
          'VERSION_CONFLICT',
          'Record version is stale',
        );
      }
      if (
        before.some(
          (item) =>
            item.ids.length > 0 &&
            (constraints.relationIds === undefined ||
              !constraints.relationIds.includes(item.relation.id)),
        )
      ) {
        throw new RecordEngineError(
          'FORBIDDEN',
          'The authorization decision does not permit related record changes',
        );
      }
      const after = await this.readAllIncidentLinks(
        manager,
        context.workspaceId,
        object,
        recordId,
        relations,
        relationTables,
      );
      if (JSON.stringify(before) !== JSON.stringify(after)) {
        throw new RecordEngineError(
          'CONFLICT',
          'Relations changed concurrently; retry the deletion',
        );
      }

      await this.assertLinkedRecordsAccessible(
        manager,
        context.workspaceId,
        snapshot,
        after,
        relatedRecordConstraintsByRelationId,
      );

      const detachedPeers: Array<{ objectId: string; recordId: string }> = [];
      for (const item of before) {
        if (item.ids.length === 0) {
          continue;
        }
        if (item.relation.onDelete === 'RESTRICT') {
          throw new RecordEngineError(
            'RELATION_RESTRICTED',
            'Record is referenced by another record',
          );
        }
        if (item.relation.onDelete === 'CASCADE') {
          throw new RecordEngineError(
            'UNSUPPORTED_DELETE_POLICY',
            'CASCADE deletion is not enabled until its direction is explicitly defined',
          );
        }
        if (item.relation.onDelete === 'SET_NULL') {
          const column =
            item.endpoint === 'source'
              ? '"source_record_id"'
              : '"target_record_id"';
          await manager.query(
            `DELETE FROM ${qualified(relationTables.get(item.relation.id)!)} WHERE "workspace_id" = $1 AND ${column} = $2`,
            [context.workspaceId, recordId],
          );
          detachedPeers.push(
            ...item.ids.map((id) => ({
              objectId:
                item.endpoint === 'source'
                  ? item.relation.targetObjectId
                  : item.relation.sourceObjectId,
              recordId: id,
            })),
          );
        }
      }
      await this.incrementPeerVersions(
        manager,
        context.workspaceId,
        detachedPeers,
        object.id,
        recordId,
      );

      if (mode === 'soft') {
        const parameters: unknown[] = [
          context.workspaceId,
          recordId,
          expectedVersion,
        ];
        const authorizationPredicate = constraints.recordFilter
          ? ` AND ${compileRecordPredicate(constraints.recordFilter, object, parameters)}`
          : '';
        const rows = mutationRows<DbRecord>(
          await manager.query(
            `UPDATE ${qualified(tableName)} SET "deleted_at" = now(), "updated_at" = now(), "version" = "version" + 1 WHERE "workspace_id" = $1 AND "id" = $2 AND "version" = $3 AND "deleted_at" IS NULL${authorizationPredicate} RETURNING *`,
            parameters,
          ),
        );
        if (!rows[0]) {
          await this.throwMissingOrVersionConflict(
            manager,
            tableName,
            context.workspaceId,
            recordId,
            expectedVersion,
            object,
            constraints.recordFilter,
          );
        }
        return snapshotFromRow(
          rows[0],
          object,
          object.fields.filter((field) => field.origin === 'custom'),
        );
      }

      const existing = await this.selectRecord(
        manager,
        tableName,
        context.workspaceId,
        recordId,
        object.fields.filter((field) => field.origin === 'custom'),
        object,
        true,
        constraints.recordFilter,
      );
      if (!existing) {
        throw new RecordEngineError('NOT_FOUND', 'Record was not found');
      }
      if (Number(existing.version) !== expectedVersion) {
        throw new RecordEngineError(
          'VERSION_CONFLICT',
          'Record version is stale',
        );
      }
      const parameters: unknown[] = [
        context.workspaceId,
        recordId,
        expectedVersion,
      ];
      const authorizationPredicate = constraints.recordFilter
        ? ` AND ${compileRecordPredicate(constraints.recordFilter, object, parameters)}`
        : '';
      const deleted = mutationRows<DbRecord>(
        await manager.query(
          `DELETE FROM ${qualified(tableName)} WHERE "workspace_id" = $1 AND "id" = $2 AND "version" = $3${authorizationPredicate} RETURNING *`,
          parameters,
        ),
      );
      if (!deleted[0]) {
        await this.throwMissingOrVersionConflict(
          manager,
          tableName,
          context.workspaceId,
          recordId,
          expectedVersion,
          object,
          constraints.recordFilter,
        );
      }
      return snapshotFromRow(
        deleted[0],
        object,
        object.fields.filter((field) => field.origin === 'custom'),
      );
    });
  }

  private root(snapshot: MetadataSchemaSnapshot): MetadataObjectWithChildren {
    const object = snapshot.objects.find(
      (candidate) => candidate.id === snapshot.rootObjectId,
    );
    if (!object) {
      throw new RecordEngineError(
        'INVALID_METADATA',
        'Root object is missing from metadata snapshot',
      );
    }
    return object;
  }

  private selectFields(
    object: MetadataObjectWithChildren,
    names: string[],
  ): MetadataFieldDefinition[] {
    return names.map((name) => {
      const field = object.fields.find((candidate) => candidate.name === name);
      if (!field || field.origin !== 'custom') {
        throw new RecordEngineError(
          'INVALID_INPUT',
          `Unknown or non-readable field ${name}`,
        );
      }
      return field;
    });
  }

  private async selectRecord(
    manager: EntityManager,
    tableName: string,
    workspaceId: string,
    recordId: string,
    fields: MetadataFieldDefinition[],
    object: MetadataObjectWithChildren,
    includeDeleted = false,
    recordFilter?: RecordAuthorizationPredicate,
  ): Promise<DbRecord | null> {
    const columns = [
      '"id"',
      '"workspace_id"',
      '"version"',
      '"created_at"',
      '"updated_at"',
      '"deleted_at"',
      ...fields.map(
        (field) =>
          `${quoteIdentifier(fieldColumnName(field.id))} AS ${quoteIdentifier(field.id)}`,
      ),
    ];
    const deletedClause = includeDeleted ? '' : ' AND "deleted_at" IS NULL';
    const parameters: unknown[] = [workspaceId, recordId];
    const authorizationClause = recordFilter
      ? ` AND ${compileRecordPredicate(recordFilter, object, parameters)}`
      : '';
    const rows = (await manager.query(
      `SELECT ${columns.join(', ')} FROM ${qualified(tableName)} WHERE "workspace_id" = $1 AND "id" = $2${deletedClause}${authorizationClause}`,
      parameters,
    )) as DbRecord[];
    return rows[0] ?? null;
  }

  private async ensureOperationRelations(
    manager: EntityManager,
    workspaceId: string,
    snapshot: MetadataSchemaSnapshot,
    operations: RecordRelationOperation[],
  ): Promise<Map<string, string>> {
    const tables = new Map<string, string>();
    for (const operation of [...operations].sort((left, right) =>
      left.relation.id.localeCompare(right.relation.id),
    )) {
      tables.set(
        operation.relation.id,
        await this.schemaManager.ensureRelationTable(
          manager,
          workspaceId,
          operation.relation,
          snapshot,
        ),
      );
    }
    return tables;
  }

  private async assertRelatedRecordsAccessible(
    manager: EntityManager,
    workspaceId: string,
    snapshot: MetadataSchemaSnapshot,
    operations: readonly RecordRelationOperation[],
    constraintsByObjectId: ReadonlyMap<string, RecordAuthorizationConstraints>,
    recordIdsByRelationId?: ReadonlyMap<string, readonly string[]>,
  ): Promise<void> {
    for (const operation of operations) {
      const recordIds =
        recordIdsByRelationId?.get(operation.relation.id) ??
        operation.relatedRecordIds;
      if (recordIds.length === 0) {
        continue;
      }
      const relatedObjectId =
        operation.endpoint === 'source'
          ? operation.relation.targetObjectId
          : operation.relation.sourceObjectId;
      const relatedObject = snapshot.objects.find(
        (candidate) => candidate.id === relatedObjectId,
      );
      const constraints = constraintsByObjectId.get(relatedObjectId);
      if (!relatedObject || !constraints) {
        throw new RecordEngineError(
          'FORBIDDEN',
          'The related record operation is not authorized',
        );
      }
      const tableName = await this.schemaManager.ensureObjectTable(
        manager,
        workspaceId,
        relatedObject,
      );
      const parameters: unknown[] = [workspaceId, recordIds];
      const authorizationClause = constraints.recordFilter
        ? ` AND ${compileRecordPredicate(constraints.recordFilter, relatedObject, parameters)}`
        : '';
      const rows = (await manager.query(
        `SELECT "id" FROM ${qualified(tableName)} WHERE "workspace_id" = $1 AND "id" = ANY($2::uuid[]) AND "deleted_at" IS NULL${authorizationClause}`,
        parameters,
      )) as Array<{ id: string }>;
      const accessibleIds = new Set(rows.map((row) => row.id));
      if (
        accessibleIds.size !== recordIds.length ||
        recordIds.some((id) => !accessibleIds.has(id))
      ) {
        throw new RecordEngineError(
          'FORBIDDEN',
          'One or more related records are not accessible',
        );
      }
    }
  }

  private async assertLinkedRecordsAccessible(
    manager: EntityManager,
    workspaceId: string,
    snapshot: MetadataSchemaSnapshot,
    links: ReadonlyArray<{
      relation: MetadataRelationDefinition;
      endpoint: 'source' | 'target';
      ids: string[];
    }>,
    constraintsByRelationId: ReadonlyMap<
      string,
      RecordAuthorizationConstraints
    >,
  ): Promise<void> {
    for (const link of links) {
      if (link.ids.length === 0) {
        continue;
      }
      const relatedObjectId =
        link.endpoint === 'source'
          ? link.relation.targetObjectId
          : link.relation.sourceObjectId;
      const relatedObject = snapshot.objects.find(
        (candidate) => candidate.id === relatedObjectId,
      );
      const constraints = constraintsByRelationId.get(link.relation.id);
      if (!relatedObject || !constraints) {
        throw new RecordEngineError(
          'FORBIDDEN',
          'The related record operation is not authorized',
        );
      }
      const tableName = await this.schemaManager.ensureObjectTable(
        manager,
        workspaceId,
        relatedObject,
      );
      const parameters: unknown[] = [workspaceId, link.ids];
      const authorizationClause = constraints.recordFilter
        ? ` AND ${compileRecordPredicate(
            constraints.recordFilter,
            relatedObject,
            parameters,
          )}`
        : '';
      const rows = (await manager.query(
        `SELECT "id" FROM ${qualified(tableName)} WHERE "workspace_id" = $1 AND "id" = ANY($2::uuid[]) AND "deleted_at" IS NULL${authorizationClause}`,
        parameters,
      )) as Array<{ id: string }>;
      const accessibleIds = new Set(rows.map((row) => row.id));
      if (
        accessibleIds.size !== link.ids.length ||
        link.ids.some((id) => !accessibleIds.has(id))
      ) {
        throw new RecordEngineError(
          'FORBIDDEN',
          'One or more related records are not accessible',
        );
      }
    }
  }

  private async ensureObjectTables(
    manager: EntityManager,
    workspaceId: string,
    snapshot: MetadataSchemaSnapshot,
    objectIds: string[],
  ): Promise<void> {
    const ids = new Set(objectIds);
    const objects = snapshot.objects.filter((object) => ids.has(object.id));
    if (objects.length !== ids.size) {
      throw new RecordEngineError(
        'INVALID_METADATA',
        'An object required by the record operation is missing from the metadata snapshot',
      );
    }
    await this.schemaManager.ensureObjectTables(manager, workspaceId, objects);
  }

  private relatedLockKeys(
    snapshot: MetadataSchemaSnapshot,
    operations: RecordRelationOperation[],
    relationTables: Map<string, string>,
    recordId: string,
    includeRoot: boolean,
    oldLinks: Array<{ relationId: string; ids: string[] }> = [],
  ): LockKey[] {
    const object = this.root(snapshot);
    const keys: LockKey[] = [];
    if (includeRoot) {
      keys.push({
        objectId: object.id,
        tableName: objectRecordTableName(object.id),
        recordId,
      });
    }
    const oldByRelation = new Map(
      oldLinks.map((item) => [item.relationId, item.ids]),
    );
    for (const operation of operations) {
      const otherObjectId =
        operation.endpoint === 'source'
          ? operation.relation.targetObjectId
          : operation.relation.sourceObjectId;
      const tableName = objectRecordTableName(otherObjectId);
      const ids = [
        ...new Set([
          ...operation.relatedRecordIds,
          ...(oldByRelation.get(operation.relation.id) ?? []),
        ]),
      ];
      for (const id of ids) {
        keys.push({ objectId: otherObjectId, tableName, recordId: id });
      }
    }
    void relationTables;
    return keys;
  }

  private async lockRecords(
    manager: EntityManager,
    workspaceId: string,
    keys: LockKey[],
    allowDeletedKeys: Set<string> = new Set(),
  ): Promise<void> {
    const groups = new Map<string, { tableName: string; ids: string[] }>();
    for (const key of keys) {
      const current = groups.get(key.objectId) ?? {
        tableName: key.tableName,
        ids: [],
      };
      if (!current.ids.includes(key.recordId)) {
        current.ids.push(key.recordId);
      }
      groups.set(key.objectId, current);
    }
    for (const [objectId, group] of [...groups.entries()].sort(
      ([left], [right]) => left.localeCompare(right),
    )) {
      const ids = [...group.ids].sort();
      if (ids.length === 0) {
        continue;
      }
      const rows = (await manager.query(
        `SELECT "id", "deleted_at" FROM ${qualified(group.tableName)} WHERE "workspace_id" = $1 AND "id" = ANY($2::uuid[]) ORDER BY "id" FOR UPDATE`,
        [workspaceId, ids],
      )) as Array<{ id: string; deleted_at: Date | null }>;
      if (rows.length !== ids.length) {
        throw new RecordEngineError(
          'INVALID_RELATION',
          'One or more related records do not exist in this workspace',
        );
      }
      if (
        rows.some(
          (row) =>
            row.deleted_at !== null &&
            !allowDeletedKeys.has(`${objectId}:${row.id}`),
        )
      ) {
        throw new RecordEngineError(
          'INVALID_RELATION',
          'Deleted records cannot be linked',
        );
      }
    }
  }

  private async readOperationLinks(
    manager: EntityManager,
    workspaceId: string,
    recordId: string,
    operations: RecordRelationOperation[],
    relationTables: Map<string, string>,
  ): Promise<Array<{ relationId: string; ids: string[] }>> {
    const result = [];
    for (const operation of operations) {
      const endpointColumn =
        operation.endpoint === 'source'
          ? '"source_record_id"'
          : '"target_record_id"';
      const relatedColumn =
        operation.endpoint === 'source'
          ? '"target_record_id"'
          : '"source_record_id"';
      const rows = (await manager.query(
        `SELECT ${relatedColumn} AS "id" FROM ${qualified(relationTables.get(operation.relation.id)!)} WHERE "workspace_id" = $1 AND ${endpointColumn} = $2 ORDER BY ${relatedColumn}`,
        [workspaceId, recordId],
      )) as Array<{ id: string }>;
      result.push({
        relationId: operation.relation.id,
        ids: rows.map((row) => row.id),
      });
    }
    return result;
  }

  private async applyRelationOperations(
    manager: EntityManager,
    workspaceId: string,
    snapshot: MetadataSchemaSnapshot,
    recordId: string,
    operations: RecordRelationOperation[],
    relationTables: Map<string, string>,
    mode: 'create' | 'update',
    oldLinks: Array<{ relationId: string; ids: string[] }> = [],
  ): Promise<Array<{ objectId: string; recordId: string }>> {
    const changedPeers: Array<{ objectId: string; recordId: string }> = [];
    const oldByRelation = new Map(
      oldLinks.map((item) => [item.relationId, item.ids]),
    );
    for (const operation of operations) {
      const oldIds = oldByRelation.get(operation.relation.id) ?? [];
      const nextIds = [...operation.relatedRecordIds].sort();
      if (
        mode === 'update' &&
        JSON.stringify([...oldIds].sort()) === JSON.stringify(nextIds)
      ) {
        continue;
      }
      const relationTable = qualified(
        relationTables.get(operation.relation.id)!,
      );
      const endpointColumn =
        operation.endpoint === 'source'
          ? '"source_record_id"'
          : '"target_record_id"';
      const otherObjectId =
        operation.endpoint === 'source'
          ? operation.relation.targetObjectId
          : operation.relation.sourceObjectId;
      if (mode === 'update') {
        await manager.query(
          `DELETE FROM ${relationTable} WHERE "workspace_id" = $1 AND ${endpointColumn} = $2`,
          [workspaceId, recordId],
        );
      }
      for (const relatedId of nextIds) {
        const sourceId = operation.endpoint === 'source' ? recordId : relatedId;
        const targetId = operation.endpoint === 'source' ? relatedId : recordId;
        await manager.query(
          `INSERT INTO ${relationTable} ("workspace_id", "source_record_id", "target_record_id") VALUES ($1, $2, $3)`,
          [workspaceId, sourceId, targetId],
        );
        changedPeers.push({ objectId: otherObjectId, recordId: relatedId });
      }
      for (const relatedId of oldIds) {
        changedPeers.push({ objectId: otherObjectId, recordId: relatedId });
      }

      if (operation.relation.required && operation.endpoint === 'target') {
        const affectedSourceIds = [...new Set([...oldIds, ...nextIds])];
        for (const sourceId of affectedSourceIds) {
          const countRows = (await manager.query(
            `SELECT count(*)::int AS "count" FROM ${relationTable} WHERE "workspace_id" = $1 AND "source_record_id" = $2`,
            [workspaceId, sourceId],
          )) as Array<{ count: number }>;
          if (Number(countRows[0]?.count ?? 0) === 0) {
            throw new RecordEngineError(
              'INVALID_RELATION',
              'A required source relation cannot be detached',
            );
          }
        }
      }
    }
    void snapshot;
    return changedPeers;
  }

  private async readAllIncidentLinks(
    manager: EntityManager,
    workspaceId: string,
    object: MetadataObjectWithChildren,
    recordId: string,
    relations: MetadataRelationDefinition[],
    relationTables: Map<string, string>,
  ): Promise<
    Array<{
      relation: MetadataRelationDefinition;
      endpoint: 'source' | 'target';
      ids: string[];
    }>
  > {
    const result = [];
    for (const relation of relations) {
      const endpoints: Array<'source' | 'target'> = [];
      if (relation.sourceObjectId === object.id) {
        endpoints.push('source');
      }
      if (relation.targetObjectId === object.id) {
        endpoints.push('target');
      }
      for (const endpoint of endpoints) {
        const endpointColumn =
          endpoint === 'source' ? '"source_record_id"' : '"target_record_id"';
        const relatedColumn =
          endpoint === 'source' ? '"target_record_id"' : '"source_record_id"';
        const rows = (await manager.query(
          `SELECT ${relatedColumn} AS "id" FROM ${qualified(relationTables.get(relation.id)!)} WHERE "workspace_id" = $1 AND ${endpointColumn} = $2 ORDER BY ${relatedColumn}`,
          [workspaceId, recordId],
        )) as Array<{ id: string }>;
        result.push({ relation, endpoint, ids: rows.map((row) => row.id) });
      }
    }
    return result;
  }

  private async loadRelations(
    manager: EntityManager,
    workspaceId: string,
    snapshot: MetadataSchemaSnapshot,
    record: RecordSnapshot,
    relatedConstraintsByRelationId: ReadonlyMap<
      string,
      RecordAuthorizationConstraints
    >,
  ): Promise<Record<string, RecordSnapshot[]>> {
    const object = this.root(snapshot);
    const result: Record<string, RecordSnapshot[]> = {};
    for (const relation of [...object.relations].sort((left, right) =>
      left.id.localeCompare(right.id),
    )) {
      const relatedConstraints = relatedConstraintsByRelationId.get(
        relation.id,
      );
      if (!relatedConstraints) {
        continue;
      }
      const endpoints: Array<'source' | 'target'> = [];
      if (relation.sourceObjectId === object.id) {
        endpoints.push('source');
      }
      if (relation.targetObjectId === object.id) {
        endpoints.push('target');
      }
      const relationTableName = await this.schemaManager.ensureRelationTable(
        manager,
        workspaceId,
        relation,
        snapshot,
      );
      for (const endpoint of endpoints) {
        const relatedObjectId =
          endpoint === 'source'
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
        const relatedTable = await this.schemaManager.ensureObjectTable(
          manager,
          workspaceId,
          relatedObject,
        );
        const endpointColumn =
          endpoint === 'source' ? '"source_record_id"' : '"target_record_id"';
        const relatedColumn =
          endpoint === 'source' ? '"target_record_id"' : '"source_record_id"';
        const relatedFields = relatedObject.fields.filter(
          (field) =>
            field.origin === 'custom' &&
            (relatedConstraints.readableFieldIds === undefined ||
              relatedConstraints.readableFieldIds.includes(field.id)),
        );
        const columns = [
          'related."id" AS "id"',
          'related."workspace_id" AS "workspace_id"',
          'related."version" AS "version"',
          'related."created_at" AS "created_at"',
          'related."updated_at" AS "updated_at"',
          'related."deleted_at" AS "deleted_at"',
          ...relatedFields.map(
            (field) =>
              `related.${quoteIdentifier(fieldColumnName(field.id))} AS ${quoteIdentifier(field.id)}`,
          ),
        ];
        const parameters: unknown[] = [workspaceId, record.id];
        const authorizationClause = relatedConstraints.recordFilter
          ? ` AND ${compileRecordPredicate(
              relatedConstraints.recordFilter,
              relatedObject,
              parameters,
            )}`
          : '';
        const rows = (await manager.query(
          `SELECT ${columns.join(', ')} FROM ${qualified(relationTableName)} AS relation_link INNER JOIN ${qualified(relatedTable)} AS related ON related."workspace_id" = relation_link."workspace_id" AND related."id" = relation_link.${relatedColumn} WHERE relation_link."workspace_id" = $1 AND relation_link.${endpointColumn} = $2 AND related."deleted_at" IS NULL${authorizationClause} ORDER BY related."id" LIMIT ${MAX_RELATION_RESULTS + 1}`,
          parameters,
        )) as DbRecord[];
        if (rows.length > MAX_RELATION_RESULTS) {
          throw new RecordEngineError(
            'CONFLICT',
            'Authorized relation exceeds the inline read limit',
          );
        }
        result[
          endpoint === 'source' ? relation.sourceName : relation.targetName
        ] = rows.map((row) =>
          snapshotFromRow(row, relatedObject, relatedFields),
        );
      }
    }
    return result;
  }

  private async incrementPeerVersions(
    manager: EntityManager,
    workspaceId: string,
    peers: Array<{ objectId: string; recordId: string }>,
    rootObjectId: string,
    rootRecordId: string,
  ): Promise<void> {
    const unique = new Map<string, { objectId: string; recordId: string }>();
    for (const peer of peers) {
      if (peer.objectId === rootObjectId && peer.recordId === rootRecordId) {
        continue;
      }
      unique.set(`${peer.objectId}:${peer.recordId}`, peer);
    }
    for (const peer of [...unique.values()].sort((left, right) =>
      `${left.objectId}:${left.recordId}`.localeCompare(
        `${right.objectId}:${right.recordId}`,
      ),
    )) {
      const tableName = qualified(objectRecordTableName(peer.objectId));
      const rows = mutationRows<{ id: string }>(
        await manager.query(
          `UPDATE ${tableName} SET "version" = "version" + 1, "updated_at" = now() WHERE "workspace_id" = $1 AND "id" = $2 AND "deleted_at" IS NULL RETURNING "id"`,
          [workspaceId, peer.recordId],
        ),
      );
      if (rows.length === 0) {
        throw new RecordEngineError(
          'INVALID_RELATION',
          'A related record became unavailable',
        );
      }
    }
  }

  private async throwMissingOrVersionConflict(
    manager: EntityManager,
    tableName: string,
    workspaceId: string,
    recordId: string,
    expectedVersion: number,
    object: MetadataObjectWithChildren,
    recordFilter?: RecordAuthorizationPredicate,
  ): Promise<never> {
    const parameters: unknown[] = [workspaceId, recordId];
    const authorizationClause = recordFilter
      ? ` AND ${compileRecordPredicate(recordFilter, object, parameters)}`
      : '';
    const rows = (await manager.query(
      `SELECT "version", "deleted_at" FROM ${qualified(tableName)} WHERE "workspace_id" = $1 AND "id" = $2${authorizationClause}`,
      parameters,
    )) as Array<{ version: number; deleted_at: Date | null }>;
    if (!rows[0] || rows[0].deleted_at !== null) {
      throw new RecordEngineError('NOT_FOUND', 'Record was not found');
    }
    throw new RecordEngineError(
      'VERSION_CONFLICT',
      `Expected record version ${expectedVersion} is stale`,
    );
  }

  private async withPersistenceErrors<T>(
    operation: () => Promise<T>,
  ): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof RecordEngineError) {
        throw error;
      }
      const code =
        error instanceof QueryFailedError
          ? (error.driverError as { code?: string }).code
          : undefined;
      if (code === '23505') {
        throw new RecordEngineError(
          'UNIQUE_CONFLICT',
          'A unique field or relation constraint was violated',
          { cause: error },
        );
      }
      if (code === '23503') {
        throw new RecordEngineError(
          'INVALID_RELATION',
          'A referenced record does not exist in this workspace',
          { cause: error },
        );
      }
      if (
        code === '23514' ||
        code === '22P02' ||
        code === '22003' ||
        code === '22007'
      ) {
        throw new RecordEngineError(
          'INVALID_INPUT',
          'A record value violates its field constraints',
          { cause: error },
        );
      }
      if (code === '40001' || code === '40P01') {
        throw new RecordEngineError(
          'CONFLICT',
          'The operation conflicted with another transaction; retry it',
          { cause: error },
        );
      }
      throw error;
    }
  }
}
