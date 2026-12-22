import {
  FieldDataType,
  MetadataFieldDefinition,
  MetadataObjectWithChildren,
  MetadataRelationDefinition,
  MetadataSchemaSnapshot,
} from '@solvia/metadata-engine';
import { Buffer } from 'node:buffer';

import { RecordEngineError } from '../domain/record-engine.error';
import {
  RecordExecutionContext,
  RecordAggregatePlan,
  RecordAggregateRequest,
  RecordFieldFilter,
  RecordFieldFilterOperator,
  RecordQueryPlan,
  RecordRelationOperation,
} from '../domain/record.types';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_RECORD_BYTES = 256 * 1024;
const MAX_JSON_BYTES = 64 * 1024;
const MAX_FILTERS = 32;
const MAX_IN_VALUES = 100;
const MAX_PAGE_SIZE = 100;
const MAX_AGGREGATE_OPERATIONS = 8;
const MAX_GROUP_FIELDS = 4;

export type ValidatedWrite = {
  dataByFieldId: Record<string, unknown>;
  relationOperations: RecordRelationOperation[];
};

export type RecordFieldUsage =
  | 'projection'
  | 'filter'
  | 'sort'
  | 'aggregate'
  | 'group';

export function assertTrustedContext(context: RecordExecutionContext): void {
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
        context.actorId.includes('\0')))
  ) {
    throw new RecordEngineError(
      'FORBIDDEN',
      'A matching trusted workspace principal is required',
    );
  }
}

export function getRootObject(
  snapshot: MetadataSchemaSnapshot,
): MetadataObjectWithChildren {
  if (
    snapshot === null ||
    typeof snapshot !== 'object' ||
    typeof snapshot.workspaceId !== 'string' ||
    !UUID_PATTERN.test(snapshot.workspaceId) ||
    typeof snapshot.rootObjectId !== 'string' ||
    !UUID_PATTERN.test(snapshot.rootObjectId) ||
    !Array.isArray(snapshot.objects) ||
    !isPlainRecord(snapshot.objectVersionById)
  ) {
    throw new RecordEngineError(
      'INVALID_METADATA',
      'Metadata snapshot is malformed',
    );
  }

  const objectIds = new Set<string>();
  if (
    snapshot.objects.some((object) => {
      if (
        object === null ||
        typeof object !== 'object' ||
        typeof object.id !== 'string' ||
        !UUID_PATTERN.test(object.id) ||
        objectIds.has(object.id) ||
        object.workspaceId !== snapshot.workspaceId ||
        !Number.isInteger(object.version) ||
        object.version < 1 ||
        snapshot.objectVersionById[object.id] !== object.version ||
        !Array.isArray(object.fields) ||
        !Array.isArray(object.relations)
      ) {
        return true;
      }
      objectIds.add(object.id);
      return object.fields.some(
        (field) =>
          field === null ||
          typeof field !== 'object' ||
          typeof field.id !== 'string' ||
          !UUID_PATTERN.test(field.id) ||
          field.workspaceId !== snapshot.workspaceId ||
          field.objectId !== object.id,
      );
    }) ||
    Object.keys(snapshot.objectVersionById).length !== snapshot.objects.length
  ) {
    throw new RecordEngineError(
      'INVALID_METADATA',
      'Metadata snapshot is incomplete or crosses workspace boundaries',
    );
  }

  const root = snapshot.objects.find(
    (object) => object.id === snapshot.rootObjectId,
  );

  if (!root) {
    throw new RecordEngineError(
      'INVALID_METADATA',
      'Metadata snapshot is incomplete or inconsistent',
    );
  }

  for (const object of snapshot.objects) {
    for (const relation of object.relations) {
      if (
        relation === null ||
        typeof relation !== 'object' ||
        typeof relation.id !== 'string' ||
        !UUID_PATTERN.test(relation.id) ||
        relation.workspaceId !== snapshot.workspaceId ||
        (object.id === snapshot.rootObjectId &&
          (!objectIds.has(relation.sourceObjectId) ||
            !objectIds.has(relation.targetObjectId))) ||
        !Number.isInteger(relation.version) ||
        relation.version < 1
      ) {
        throw new RecordEngineError(
          'INVALID_METADATA',
          'Metadata snapshot contains an invalid relation definition',
        );
      }
    }
  }

  const names = new Set(root.fields.map((field) => field.name));

  for (const relation of root.relations) {
    const relationNames = [
      ...(relation.sourceObjectId === root.id ? [relation.sourceName] : []),
      ...(relation.targetObjectId === root.id ? [relation.targetName] : []),
    ];
    for (const relationName of relationNames) {
      if (names.has(relationName)) {
        throw new RecordEngineError(
          'INVALID_METADATA',
          `Relation name ${relationName} conflicts with a field or relation name`,
        );
      }

      names.add(relationName);
    }
  }

  return root;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }

  const prototype = Object.getPrototypeOf(value);

  return prototype === Object.prototype || prototype === null;
}

function boundedJson(value: unknown): boolean {
  const pending: Array<{ value: unknown; depth: number }> = [
    { value, depth: 0 },
  ];
  let nodes = 0;

  while (pending.length > 0) {
    const current = pending.pop();

    if (!current || ++nodes > 10_000 || current.depth > 20) {
      return false;
    }

    if (
      current.value === null ||
      typeof current.value === 'string' ||
      typeof current.value === 'boolean'
    ) {
      continue;
    }

    if (typeof current.value === 'number') {
      if (!Number.isFinite(current.value)) {
        return false;
      }
      continue;
    }

    if (Array.isArray(current.value)) {
      for (const child of current.value) {
        pending.push({ value: child, depth: current.depth + 1 });
      }
      continue;
    }

    if (!isPlainRecord(current.value)) {
      return false;
    }

    for (const [key, child] of Object.entries(current.value)) {
      if (key.length > 1_000) {
        return false;
      }
      pending.push({ value: child, depth: current.depth + 1 });
    }
  }

  try {
    const serialized = JSON.stringify(value);

    return (
      serialized !== undefined &&
      Buffer.byteLength(serialized, 'utf8') <= MAX_JSON_BYTES
    );
  } catch {
    return false;
  }
}

export function validateFieldValue(
  field: MetadataFieldDefinition,
  value: unknown,
): unknown {
  if (value === null) {
    if (field.constraints.required) {
      throw new RecordEngineError(
        'INVALID_INPUT',
        `Field ${field.name} is required and cannot be null`,
      );
    }

    return null;
  }

  const type = field.dataType as FieldDataType;

  switch (type) {
    case 'TEXT':
      if (typeof value !== 'string') {
        break;
      }
      if (
        field.constraints.minLength !== undefined &&
        Array.from(value).length < field.constraints.minLength
      ) {
        throw new RecordEngineError(
          'INVALID_INPUT',
          `Field ${field.name} is too short`,
        );
      }
      if (
        field.constraints.maxLength !== undefined &&
        Array.from(value).length > field.constraints.maxLength
      ) {
        throw new RecordEngineError(
          'INVALID_INPUT',
          `Field ${field.name} is too long`,
        );
      }
      return value;
    case 'NUMBER':
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        break;
      }
      if (
        field.constraints.minimum !== undefined &&
        value < field.constraints.minimum
      ) {
        throw new RecordEngineError(
          'INVALID_INPUT',
          `Field ${field.name} is below its minimum`,
        );
      }
      if (
        field.constraints.maximum !== undefined &&
        value > field.constraints.maximum
      ) {
        throw new RecordEngineError(
          'INVALID_INPUT',
          `Field ${field.name} is above its maximum`,
        );
      }
      return value;
    case 'BOOLEAN':
      if (typeof value === 'boolean') {
        return value;
      }
      break;
    case 'DATE':
      if (
        typeof value === 'string' &&
        /^\d{4}-\d{2}-\d{2}$/.test(value) &&
        !Number.isNaN(Date.parse(`${value}T00:00:00.000Z`)) &&
        new Date(`${value}T00:00:00.000Z`).toISOString().slice(0, 10) === value
      ) {
        return value;
      }
      break;
    case 'DATETIME':
      if (isValidDateTime(value)) {
        return new Date(value).toISOString();
      }
      break;
    case 'UUID':
      if (typeof value === 'string' && UUID_PATTERN.test(value)) {
        return value;
      }
      break;
    case 'JSON':
      if (boundedJson(value)) {
        return value;
      }
      break;
    case 'ENUM':
      if (
        typeof value === 'string' &&
        field.constraints.allowedValues?.includes(value)
      ) {
        return value;
      }
      break;
    default:
      break;
  }

  throw new RecordEngineError(
    'INVALID_INPUT',
    `Value is incompatible with field ${field.name} (${field.dataType})`,
  );
}

function isValidDateTime(value: unknown): value is string {
  if (typeof value !== 'string') {
    return false;
  }

  const match =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|[+-](\d{2}):(\d{2}))$/.exec(
      value,
    );
  if (!match) {
    return false;
  }

  const [
    ,
    year,
    month,
    day,
    hour,
    minute,
    second,
    zone,
    offsetHour,
    offsetMinute,
  ] = match;
  const date = `${year}-${month}-${day}`;
  const calendarDate = new Date(`${date}T00:00:00.000Z`);
  if (
    Number.isNaN(calendarDate.getTime()) ||
    calendarDate.toISOString().slice(0, 10) !== date ||
    Number(hour) > 23 ||
    Number(minute) > 59 ||
    Number(second) > 59 ||
    (zone !== 'Z' && (Number(offsetHour) > 23 || Number(offsetMinute) > 59))
  ) {
    return false;
  }

  return !Number.isNaN(Date.parse(value));
}

export function validateWrite(
  snapshot: MetadataSchemaSnapshot,
  object: MetadataObjectWithChildren,
  input: unknown,
  mode: 'create' | 'update',
): ValidatedWrite {
  if (!isPlainRecord(input) || !isPlainRecord(input.data)) {
    throw new RecordEngineError(
      'INVALID_INPUT',
      'Record data must be a plain object',
    );
  }
  if (Object.keys(input).some((key) => key !== 'data' && key !== 'relations')) {
    throw new RecordEngineError(
      'INVALID_INPUT',
      'Record input contains unsupported properties',
    );
  }

  let payload: string;
  try {
    const serialized = JSON.stringify(input);
    if (serialized === undefined) {
      throw new Error('payload');
    }
    payload = serialized;
  } catch {
    throw new RecordEngineError(
      'INVALID_INPUT',
      'Record payload must be valid JSON',
    );
  }
  if (Buffer.byteLength(payload, 'utf8') > MAX_RECORD_BYTES) {
    throw new RecordEngineError(
      'INVALID_INPUT',
      'Record payload exceeds the maximum size',
    );
  }

  const fieldsByName = new Map(
    object.fields.map((field) => [field.name, field]),
  );
  const dataByFieldId: Record<string, unknown> = {};

  for (const [name, value] of Object.entries(input.data)) {
    const field = fieldsByName.get(name);

    if (!field) {
      throw new RecordEngineError('INVALID_INPUT', `Unknown field ${name}`);
    }
    if (field.origin === 'system') {
      throw new RecordEngineError(
        'INVALID_INPUT',
        `System field ${name} is read-only`,
      );
    }
    if (value === undefined) {
      continue;
    }
    dataByFieldId[field.id] = validateFieldValue(field, value);
  }

  if (mode === 'create') {
    for (const field of object.fields) {
      if (field.origin === 'system' || field.id in dataByFieldId) {
        continue;
      }
      if (field.constraints.defaultValue !== undefined) {
        dataByFieldId[field.id] = validateFieldValue(
          field,
          field.constraints.defaultValue,
        );
      } else if (field.constraints.required) {
        throw new RecordEngineError(
          'INVALID_INPUT',
          `Required field ${field.name} is missing`,
        );
      }
    }
  }

  const relationOperations = validateRelations(
    snapshot,
    object,
    input.relations,
    mode,
  );

  if (
    mode === 'update' &&
    Object.keys(dataByFieldId).length === 0 &&
    relationOperations.length === 0
  ) {
    throw new RecordEngineError(
      'INVALID_INPUT',
      'An update must change at least one field or relation',
    );
  }

  return { dataByFieldId, relationOperations };
}

function sourceMaximum(relation: MetadataRelationDefinition): number | null {
  return relation.cardinality === 'ONE_TO_ONE' ||
    relation.cardinality === 'MANY_TO_ONE'
    ? 1
    : null;
}

function targetMaximum(relation: MetadataRelationDefinition): number | null {
  return relation.cardinality === 'ONE_TO_ONE' ||
    relation.cardinality === 'ONE_TO_MANY'
    ? 1
    : null;
}

function validateRelations(
  snapshot: MetadataSchemaSnapshot,
  object: MetadataObjectWithChildren,
  rawRelations: unknown,
  mode: 'create' | 'update',
): RecordRelationOperation[] {
  if (rawRelations === undefined) {
    if (
      mode === 'create' &&
      object.relations.some(
        (relation) =>
          relation.sourceObjectId === object.id && relation.required,
      )
    ) {
      throw new RecordEngineError(
        'INVALID_RELATION',
        'A required source relation must be provided when creating the record',
      );
    }

    return [];
  }

  if (!isPlainRecord(rawRelations)) {
    throw new RecordEngineError('INVALID_INPUT', 'relations must be an object');
  }

  const allowed = new Map<
    string,
    { relation: MetadataRelationDefinition; endpoint: 'source' | 'target' }
  >();

  for (const relation of object.relations) {
    if (relation.sourceObjectId === object.id) {
      allowed.set(relation.sourceName, { relation, endpoint: 'source' });
    }
    if (relation.targetObjectId === object.id) {
      allowed.set(relation.targetName, { relation, endpoint: 'target' });
    }
  }

  const operations: RecordRelationOperation[] = [];

  for (const [name, rawValue] of Object.entries(rawRelations)) {
    const entry = allowed.get(name);
    if (!entry) {
      throw new RecordEngineError(
        'INVALID_RELATION',
        `Unknown relation ${name}`,
      );
    }

    const ids =
      rawValue === null
        ? []
        : typeof rawValue === 'string'
          ? [rawValue]
          : Array.isArray(rawValue) &&
              rawValue.every((value) => typeof value === 'string')
            ? (rawValue as string[])
            : null;

    if (!ids || ids.some((id) => !UUID_PATTERN.test(id))) {
      throw new RecordEngineError(
        'INVALID_RELATION',
        `Relation ${name} must contain UUID record identifiers`,
      );
    }
    if (new Set(ids).size !== ids.length) {
      throw new RecordEngineError(
        'INVALID_RELATION',
        `Relation ${name} contains duplicate identifiers`,
      );
    }
    if (ids.length > 100) {
      throw new RecordEngineError(
        'INVALID_RELATION',
        `Relation ${name} exceeds the maximum link count per operation`,
      );
    }

    const relation = entry.relation;
    const maximum =
      entry.endpoint === 'source'
        ? sourceMaximum(relation)
        : targetMaximum(relation);
    if (maximum === 1 && ids.length > 1) {
      throw new RecordEngineError(
        'INVALID_RELATION',
        `Relation ${name} permits at most one linked record`,
      );
    }
    if (
      mode === 'create' &&
      entry.endpoint === 'source' &&
      relation.required &&
      ids.length === 0
    ) {
      throw new RecordEngineError(
        'INVALID_RELATION',
        `Relation ${name} requires a linked record`,
      );
    }
    if (
      mode === 'update' &&
      entry.endpoint === 'source' &&
      relation.required &&
      ids.length === 0
    ) {
      throw new RecordEngineError(
        'INVALID_RELATION',
        `Required relation ${name} cannot be cleared`,
      );
    }

    const targetObjectId =
      entry.endpoint === 'source'
        ? relation.targetObjectId
        : relation.sourceObjectId;
    if (
      !snapshot.objects.some((candidate) => candidate.id === targetObjectId)
    ) {
      throw new RecordEngineError(
        'INVALID_METADATA',
        `Target metadata for relation ${name} is missing`,
      );
    }

    operations.push({
      relation,
      endpoint: entry.endpoint,
      relatedRecordIds: ids,
    });
  }

  if (mode === 'create') {
    for (const relation of object.relations) {
      if (
        relation.sourceObjectId === object.id &&
        relation.required &&
        !Object.prototype.hasOwnProperty.call(rawRelations, relation.sourceName)
      ) {
        throw new RecordEngineError(
          'INVALID_RELATION',
          `Required relation ${relation.sourceName} is missing`,
        );
      }
    }
  }

  return operations;
}

function supportedOperators(
  field: MetadataFieldDefinition,
): Set<RecordFieldFilterOperator> {
  const base = new Set<RecordFieldFilterOperator>([
    'eq',
    'neq',
    'in',
    'isNull',
  ]);
  if (field.dataType === 'TEXT') {
    base.add('contains');
  }
  if (
    field.dataType === 'NUMBER' ||
    field.dataType === 'DATE' ||
    field.dataType === 'DATETIME'
  ) {
    base.add('gt');
    base.add('gte');
    base.add('lt');
    base.add('lte');
  }
  return base;
}

export function buildQueryPlan(
  object: MetadataObjectWithChildren,
  query: Record<string, unknown>,
  authorizeFieldUse?: (
    field: MetadataFieldDefinition | undefined,
    requestedName: string,
    usage: RecordFieldUsage,
  ) => void,
): RecordQueryPlan {
  if (!isPlainRecord(query)) {
    throw new RecordEngineError('INVALID_INPUT', 'query must be an object');
  }
  if (
    Object.keys(query).some(
      (key) =>
        key !== 'limit' &&
        key !== 'after' &&
        key !== 'filter' &&
        key !== 'sort' &&
        key !== 'fields',
    )
  ) {
    throw new RecordEngineError(
      'INVALID_INPUT',
      'query contains unsupported properties',
    );
  }
  const limit = query.limit === undefined ? 50 : Number(query.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_SIZE) {
    throw new RecordEngineError(
      'INVALID_INPUT',
      `limit must be between 1 and ${MAX_PAGE_SIZE}`,
    );
  }
  if (
    query.after !== undefined &&
    (typeof query.after !== 'string' || query.after.length > 4096)
  ) {
    throw new RecordEngineError('INVALID_INPUT', 'after cursor is invalid');
  }

  const fieldByName = new Map(
    object.fields.map((field) => [field.name, field]),
  );
  const filters: RecordFieldFilter[] = [];
  if (query.filter !== undefined) {
    if (!isPlainRecord(query.filter)) {
      throw new RecordEngineError('INVALID_INPUT', 'filter must be an object');
    }
    for (const [name, expression] of Object.entries(query.filter)) {
      if (filters.length >= MAX_FILTERS) {
        throw new RecordEngineError(
          'INVALID_INPUT',
          'Too many filter conditions',
        );
      }
      const field = fieldByName.get(name);
      authorizeFieldUse?.(field, name, 'filter');
      if (!field || field.origin !== 'custom') {
        throw new RecordEngineError(
          'INVALID_INPUT',
          `Unknown or non-filterable field ${name}`,
        );
      }
      if (field.dataType === 'JSON') {
        throw new RecordEngineError(
          'INVALID_INPUT',
          `Filtering JSON field ${name} is not supported`,
        );
      }

      const expressions = isPlainRecord(expression)
        ? Object.entries(expression)
        : [['eq', expression] as [string, unknown]];
      if (
        expressions.length === 0 ||
        filters.length + expressions.length > MAX_FILTERS
      ) {
        throw new RecordEngineError(
          'INVALID_INPUT',
          'Invalid filter expression',
        );
      }
      const operatorsSeen = new Set<string>();
      for (const [rawOperator, rawValue] of expressions) {
        if (
          ![
            'eq',
            'neq',
            'gt',
            'gte',
            'lt',
            'lte',
            'contains',
            'in',
            'isNull',
          ].includes(rawOperator)
        ) {
          throw new RecordEngineError(
            'INVALID_INPUT',
            `Unsupported filter operator ${rawOperator}`,
          );
        }
        const operator = rawOperator as RecordFieldFilterOperator;
        if (
          !supportedOperators(field).has(operator) ||
          operatorsSeen.has(operator)
        ) {
          throw new RecordEngineError(
            'INVALID_INPUT',
            `Operator ${operator} is not valid for ${name}`,
          );
        }
        operatorsSeen.add(operator);
        let value = rawValue;
        if (operator === 'isNull') {
          if (typeof value !== 'boolean') {
            throw new RecordEngineError(
              'INVALID_INPUT',
              'isNull expects a boolean',
            );
          }
        } else if (operator === 'in') {
          if (
            !Array.isArray(value) ||
            value.length === 0 ||
            value.length > MAX_IN_VALUES
          ) {
            throw new RecordEngineError(
              'INVALID_INPUT',
              `in expects 1 to ${MAX_IN_VALUES} values`,
            );
          }
          value = value.map((item) => validateFieldValue(field, item));
        } else if (operator === 'contains') {
          if (typeof value !== 'string' || value.length > 1_000) {
            throw new RecordEngineError(
              'INVALID_INPUT',
              'contains expects bounded text',
            );
          }
        } else {
          value = validateFieldValue(field, value);
        }
        filters.push({ field, operator, value });
      }
    }
  }

  let sort: RecordQueryPlan['sort'];
  if (query.sort !== undefined) {
    if (!isPlainRecord(query.sort) || typeof query.sort.field !== 'string') {
      throw new RecordEngineError('INVALID_INPUT', 'sort must name a field');
    }
    const field = fieldByName.get(query.sort.field);
    authorizeFieldUse?.(field, query.sort.field, 'sort');
    if (!field || field.origin !== 'custom' || field.dataType === 'JSON') {
      throw new RecordEngineError('INVALID_INPUT', 'sort field is unsupported');
    }
    const direction =
      query.sort.direction === undefined ? 'ASC' : query.sort.direction;
    if (direction !== 'ASC' && direction !== 'DESC') {
      throw new RecordEngineError(
        'INVALID_INPUT',
        'sort direction must be ASC or DESC',
      );
    }
    sort = { field, direction };
  }

  const fields =
    query.fields === undefined
      ? object.fields.filter((field) => field.origin !== 'system')
      : (() => {
          if (
            !Array.isArray(query.fields) ||
            query.fields.length > 100 ||
            !query.fields.every((item) => typeof item === 'string')
          ) {
            throw new RecordEngineError(
              'INVALID_INPUT',
              'fields must be a bounded array of field names',
            );
          }
          return query.fields.map((name) => {
            const field = fieldByName.get(name as string);
            authorizeFieldUse?.(field, name as string, 'projection');
            if (!field || field.origin !== 'custom') {
              throw new RecordEngineError(
                'INVALID_INPUT',
                `Unknown or non-readable field ${String(name)}`,
              );
            }
            return field;
          });
        })();

  return {
    limit,
    after: query.after as string | undefined,
    filters,
    sort,
    fields,
  };
}

export function buildAggregatePlan(
  object: MetadataObjectWithChildren,
  request: RecordAggregateRequest,
  authorizeReadField?: (
    field: MetadataFieldDefinition | undefined,
    name: string,
    usage: RecordFieldUsage,
  ) => void,
): RecordAggregatePlan {
  if (!isPlainRecord(request)) {
    throw new RecordEngineError('INVALID_INPUT', 'aggregate must be an object');
  }
  if (
    Object.keys(request).some(
      (key) => !['operations', 'groupBy', 'filter'].includes(key),
    )
  ) {
    throw new RecordEngineError(
      'INVALID_INPUT',
      'aggregate contains unsupported properties',
    );
  }
  if (
    !Array.isArray(request.operations) ||
    request.operations.length < 1 ||
    request.operations.length > MAX_AGGREGATE_OPERATIONS
  ) {
    throw new RecordEngineError(
      'INVALID_INPUT',
      `aggregate operations must contain between 1 and ${MAX_AGGREGATE_OPERATIONS} entries`,
    );
  }

  const fieldByName = new Map(
    object.fields
      .filter((field) => field.origin === 'custom')
      .map((field) => [field.name, field]),
  );
  const aliases = new Set<string>();
  const operations = request.operations.map((raw, index) => {
    if (
      !isPlainRecord(raw) ||
      Object.keys(raw).some(
        (key) => !['operation', 'field', 'as'].includes(key),
      )
    ) {
      throw new RecordEngineError(
        'INVALID_INPUT',
        `aggregate operation ${index} is invalid`,
      );
    }
    const operation = raw.operation;
    if (!['COUNT', 'SUM', 'AVG', 'MIN', 'MAX'].includes(String(operation))) {
      throw new RecordEngineError(
        'INVALID_INPUT',
        `aggregate operation ${index} is unsupported`,
      );
    }
    if (
      raw.as !== undefined &&
      (typeof raw.as !== 'string' ||
        !/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(raw.as))
    ) {
      throw new RecordEngineError(
        'INVALID_INPUT',
        `aggregate alias ${index} is invalid`,
      );
    }
    const fieldName = raw.field;
    let field: MetadataFieldDefinition | undefined;
    if (operation === 'COUNT') {
      if (fieldName !== undefined) {
        throw new RecordEngineError(
          'INVALID_INPUT',
          'COUNT counts authorized records and does not accept a field',
        );
      }
    } else {
      if (typeof fieldName !== 'string') {
        throw new RecordEngineError(
          'INVALID_INPUT',
          `${String(operation)} requires a field`,
        );
      }
      field = fieldByName.get(fieldName);
      authorizeReadField?.(field, fieldName, 'aggregate');
      if (!field) {
        throw new RecordEngineError(
          'INVALID_INPUT',
          'Aggregate field is invalid',
        );
      }
      if (
        (operation === 'SUM' || operation === 'AVG') &&
        field.dataType !== 'NUMBER'
      ) {
        throw new RecordEngineError(
          'INVALID_INPUT',
          `${String(operation)} requires a numeric field`,
        );
      }
      if (
        (operation === 'MIN' || operation === 'MAX') &&
        !['NUMBER', 'DATE', 'DATETIME'].includes(field.dataType)
      ) {
        throw new RecordEngineError(
          'INVALID_INPUT',
          `${String(operation)} requires a numeric or temporal field`,
        );
      }
    }
    const alias = typeof raw.as === 'string' ? raw.as : `value${index + 1}`;
    if (/^g[0-3]$/.test(alias) || aliases.has(alias)) {
      throw new RecordEngineError(
        'INVALID_INPUT',
        'Aggregate aliases must be unique',
      );
    }
    aliases.add(alias);
    return {
      operation:
        operation as RecordAggregatePlan['operations'][number]['operation'],
      ...(field ? { field } : {}),
      alias,
    };
  });

  if (
    request.groupBy !== undefined &&
    (!Array.isArray(request.groupBy) ||
      request.groupBy.length < 1 ||
      request.groupBy.length > MAX_GROUP_FIELDS ||
      request.groupBy.some((name) => typeof name !== 'string') ||
      new Set(request.groupBy).size !== request.groupBy.length)
  ) {
    throw new RecordEngineError(
      'INVALID_INPUT',
      `groupBy must contain 1 to ${MAX_GROUP_FIELDS} unique field names`,
    );
  }
  const groupBy = (request.groupBy ?? []).map((name) => {
    const field = fieldByName.get(name);
    authorizeReadField?.(field, name, 'group');
    if (!field || field.dataType === 'JSON') {
      throw new RecordEngineError('INVALID_INPUT', 'Group field is invalid');
    }
    return field;
  });
  const filterPlan = buildQueryPlan(
    object,
    request.filter === undefined ? {} : { filter: request.filter },
    authorizeReadField,
  );
  return { operations, groupBy, filters: filterPlan.filters };
}

export function expectedVersion(value: unknown): number {
  if (!Number.isInteger(value) || (value as number) < 1) {
    throw new RecordEngineError(
      'INVALID_INPUT',
      'expectedVersion must be a positive integer',
    );
  }
  return value as number;
}
