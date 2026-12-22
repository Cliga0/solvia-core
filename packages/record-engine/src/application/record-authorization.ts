import { MetadataObjectWithChildren } from '@solvia/metadata-engine';

import { RecordEngineError } from '../domain/record-engine.error';
import {
  RecordAuthorizationConstraints,
  RecordAuthorizationPredicate,
  RecordAuthorizationValue,
} from '../domain/record.types';

const MAX_PREDICATE_NODES = 64;
const MAX_PREDICATE_DEPTH = 8;
const MAX_LIST_VALUES = 64;

export function normalizeAuthorizationConstraints(
  object: MetadataObjectWithChildren,
  raw: RecordAuthorizationConstraints,
): RecordAuthorizationConstraints {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw forbiddenConstraints();
  }
  if (
    !hasOnlyKeys(raw, [
      'recordFilter',
      'readableFieldIds',
      'writableFieldIds',
      'filterableFieldIds',
      'sortableFieldIds',
      'relationIds',
      'aggregatableFieldIds',
      'groupableFieldIds',
    ])
  ) {
    throw forbiddenConstraints();
  }

  const normalized: RecordAuthorizationConstraints = {};
  if (raw.recordFilter !== undefined) {
    normalized.recordFilter = normalizePredicate(object, raw.recordFilter);
  }
  if (raw.readableFieldIds !== undefined) {
    normalized.readableFieldIds = normalizeIds(
      raw.readableFieldIds,
      new Set(
        object.fields
          .filter((field) => field.origin === 'custom')
          .map((field) => field.id),
      ),
    );
  }
  if (raw.writableFieldIds !== undefined) {
    normalized.writableFieldIds = normalizeIds(
      raw.writableFieldIds,
      new Set(
        object.fields
          .filter((field) => field.origin === 'custom')
          .map((field) => field.id),
      ),
    );
  }
  if (raw.filterableFieldIds !== undefined) {
    normalized.filterableFieldIds = normalizeIds(
      raw.filterableFieldIds,
      new Set(
        object.fields
          .filter(
            (field) => field.origin === 'custom' && field.dataType !== 'JSON',
          )
          .map((field) => field.id),
      ),
    );
  }
  if (raw.sortableFieldIds !== undefined) {
    normalized.sortableFieldIds = normalizeIds(
      raw.sortableFieldIds,
      new Set(
        object.fields
          .filter(
            (field) => field.origin === 'custom' && field.dataType !== 'JSON',
          )
          .map((field) => field.id),
      ),
    );
  }
  if (raw.relationIds !== undefined) {
    normalized.relationIds = normalizeIds(
      raw.relationIds,
      new Set(object.relations.map((relation) => relation.id)),
    );
  }
  if (raw.aggregatableFieldIds !== undefined) {
    normalized.aggregatableFieldIds = normalizeIds(
      raw.aggregatableFieldIds,
      new Set(
        object.fields
          .filter((field) => field.origin === 'custom')
          .map((field) => field.id),
      ),
    );
  }
  if (raw.groupableFieldIds !== undefined) {
    normalized.groupableFieldIds = normalizeIds(
      raw.groupableFieldIds,
      new Set(
        object.fields
          .filter(
            (field) => field.origin === 'custom' && field.dataType !== 'JSON',
          )
          .map((field) => field.id),
      ),
    );
  }
  return normalized;
}

export function assertWritableFields(
  constraints: RecordAuthorizationConstraints,
  fieldIds: readonly string[],
): void {
  if (
    constraints.writableFieldIds !== undefined &&
    fieldIds.some((fieldId) => !constraints.writableFieldIds!.includes(fieldId))
  ) {
    throw new RecordEngineError(
      'FORBIDDEN',
      'The authorization decision does not permit one or more field changes',
    );
  }
}

export function assertWritableInput(
  object: MetadataObjectWithChildren,
  input: unknown,
  constraints: RecordAuthorizationConstraints,
  mode: 'create' | 'update',
): void {
  if (!isPlainRecordValue(input)) {
    return;
  }

  if (isPlainRecordValue(input.data)) {
    const names = Object.keys(input.data);
    if (constraints.writableFieldIds !== undefined) {
      const allowed = new Set(constraints.writableFieldIds);
      for (const name of names) {
        const field = object.fields.find(
          (candidate) => candidate.name === name,
        );
        if (!field || field.origin !== 'custom' || !allowed.has(field.id)) {
          throw new RecordEngineError(
            'FORBIDDEN',
            'The authorization decision does not permit one or more field changes',
          );
        }
      }
    }
    const fieldIds = names.flatMap((name) => {
      const field = object.fields.find((candidate) => candidate.name === name);
      return field?.origin === 'custom' ? [field.id] : [];
    });
    assertWritableFields(constraints, fieldIds);
  }

  const dataNames = isPlainRecordValue(input.data)
    ? new Set(Object.keys(input.data))
    : new Set<string>();
  if (
    mode === 'create' &&
    constraints.writableFieldIds !== undefined &&
    object.fields.some(
      (field) =>
        field.origin === 'custom' &&
        field.constraints.required &&
        field.constraints.defaultValue === undefined &&
        !dataNames.has(field.name) &&
        !constraints.writableFieldIds!.includes(field.id),
    )
  ) {
    throw new RecordEngineError(
      'FORBIDDEN',
      'The authorization decision cannot satisfy the required field constraints',
    );
  }

  const relationNames = isPlainRecordValue(input.relations)
    ? Object.keys(input.relations)
    : [];
  if (isPlainRecordValue(input.relations)) {
    const relationByName = new Map<
      string,
      MetadataObjectWithChildren['relations'][number]
    >();
    for (const relation of object.relations) {
      if (relation.sourceObjectId === object.id) {
        relationByName.set(relation.sourceName, relation);
      }
      if (relation.targetObjectId === object.id) {
        relationByName.set(relation.targetName, relation);
      }
    }
    if (relationNames.length > 0 && constraints.relationIds === undefined) {
      throw new RecordEngineError(
        'FORBIDDEN',
        'The authorization decision does not permit relation changes',
      );
    }
    for (const name of relationNames) {
      const relation = relationByName.get(name);
      if (
        !relation ||
        (constraints.relationIds !== undefined &&
          !constraints.relationIds.includes(relation.id))
      ) {
        throw new RecordEngineError(
          'FORBIDDEN',
          'The authorization decision does not permit one or more relation changes',
        );
      }
    }
  }
  if (
    mode === 'create' &&
    object.relations.some(
      (relation) =>
        relation.sourceObjectId === object.id &&
        relation.required &&
        !relationNames.includes(relation.sourceName) &&
        (constraints.relationIds === undefined ||
          !constraints.relationIds.includes(relation.id)),
    )
  ) {
    throw new RecordEngineError(
      'FORBIDDEN',
      'The authorization decision cannot satisfy the required relation constraints',
    );
  }
}

export function assertWritableRelations(
  constraints: RecordAuthorizationConstraints,
  relationIds: readonly string[],
): void {
  if (
    relationIds.length > 0 &&
    (constraints.relationIds === undefined ||
      relationIds.some(
        (relationId) => !constraints.relationIds!.includes(relationId),
      ))
  ) {
    throw new RecordEngineError(
      'FORBIDDEN',
      'The authorization decision does not permit one or more relation changes',
    );
  }
}

export function isReadableField(
  constraints: RecordAuthorizationConstraints,
  fieldId: string,
): boolean {
  return (
    constraints.readableFieldIds === undefined ||
    constraints.readableFieldIds.includes(fieldId)
  );
}

export function assertReadableQueryField(
  constraints: RecordAuthorizationConstraints,
  fieldId: string,
): void {
  if (!isReadableField(constraints, fieldId)) {
    throw new RecordEngineError(
      'FORBIDDEN',
      'A query cannot use a field excluded by the authorization decision',
    );
  }
}

function normalizePredicate(
  object: MetadataObjectWithChildren,
  expression: RecordAuthorizationPredicate,
): RecordAuthorizationPredicate {
  let nodesVisited = 0;
  const visit = (
    current: RecordAuthorizationPredicate,
    depth: number,
  ): RecordAuthorizationPredicate => {
    if (
      current === null ||
      typeof current !== 'object' ||
      ++nodesVisited > MAX_PREDICATE_NODES ||
      depth > MAX_PREDICATE_DEPTH
    ) {
      throw forbiddenConstraints();
    }
    if ('terms' in current) {
      if (
        (current.op !== 'and' && current.op !== 'or') ||
        !hasOnlyKeys(current, ['op', 'terms']) ||
        !Array.isArray(current.terms) ||
        current.terms.length === 0 ||
        current.terms.length > 16
      ) {
        throw forbiddenConstraints();
      }
      return {
        op: current.op,
        terms: current.terms.map((term) => visit(term, depth + 1)),
      };
    }
    if ('term' in current) {
      if (current.op !== 'not' || !hasOnlyKeys(current, ['op', 'term'])) {
        throw forbiddenConstraints();
      }
      return { op: 'not', term: visit(current.term, depth + 1) };
    }
    if (
      current.op !== 'exists' &&
      current.op !== 'eq' &&
      current.op !== 'neq' &&
      current.op !== 'in' &&
      current.op !== 'notIn' &&
      current.op !== 'gt' &&
      current.op !== 'gte' &&
      current.op !== 'lt' &&
      current.op !== 'lte'
    ) {
      throw forbiddenConstraints();
    }
    if (!hasOnlyKeys(current, ['op', 'path', 'value'])) {
      throw forbiddenConstraints();
    }
    if (!Array.isArray(current.path) || current.path.length !== 2) {
      throw forbiddenConstraints();
    }
    const [root, reference] = current.path;
    if (root !== 'record' || typeof reference !== 'string') {
      throw forbiddenConstraints();
    }
    const field = object.fields.find(
      (candidate) =>
        candidate.origin === 'custom' &&
        (candidate.id === reference || candidate.name === reference),
    );
    if (!field) {
      throw forbiddenConstraints();
    }
    if (current.op === 'exists') {
      if (typeof current.value !== 'boolean') {
        throw forbiddenConstraints();
      }
      return { op: 'exists', path: ['record', field.id], value: current.value };
    }
    if (
      !isCompatiblePredicateValue(field.dataType, current.op, current.value)
    ) {
      throw forbiddenConstraints();
    }
    return {
      op: current.op,
      path: ['record', field.id],
      value: current.value,
    };
  };
  return visit(expression, 0);
}

function isCompatiblePredicateValue(
  dataType: string,
  operation: Exclude<
    RecordAuthorizationPredicate['op'],
    'and' | 'or' | 'not' | 'exists'
  >,
  value: RecordAuthorizationValue | readonly RecordAuthorizationValue[],
): boolean {
  if (operation === 'in' || operation === 'notIn') {
    return (
      Array.isArray(value) &&
      value.length > 0 &&
      value.length <= MAX_LIST_VALUES &&
      value.every((item) => isCompatibleScalar(dataType, operation, item))
    );
  }
  if (Array.isArray(value) || (value !== null && typeof value === 'object')) {
    return (
      dataType === 'JSON' &&
      (operation === 'eq' || operation === 'neq') &&
      isBoundedAuthorizationValue(value)
    );
  }
  if (
    (operation === 'gt' ||
      operation === 'gte' ||
      operation === 'lt' ||
      operation === 'lte') &&
    (value === null || typeof value === 'boolean')
  ) {
    return false;
  }
  return isCompatibleScalar(dataType, operation, value);
}

function isCompatibleScalar(
  dataType: string,
  operation: string,
  value: RecordAuthorizationValue,
): boolean {
  if (value === null) {
    return (
      operation === 'eq' ||
      operation === 'neq' ||
      operation === 'in' ||
      operation === 'notIn'
    );
  }
  switch (dataType) {
    case 'TEXT':
    case 'ENUM':
      return typeof value === 'string' && value.length <= 4096;
    case 'NUMBER':
      return typeof value === 'number' && Number.isFinite(value);
    case 'BOOLEAN':
      return (
        typeof value === 'boolean' &&
        (operation === 'eq' ||
          operation === 'neq' ||
          operation === 'in' ||
          operation === 'notIn')
      );
    case 'DATE':
      return isValidCalendarDate(value);
    case 'DATETIME':
      return isValidDateTime(value);
    case 'JSON':
      return (
        (operation === 'eq' ||
          operation === 'neq' ||
          operation === 'in' ||
          operation === 'notIn') &&
        isBoundedAuthorizationValue(value)
      );
    case 'UUID':
      return (
        typeof value === 'string' &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
          value,
        ) &&
        (operation === 'eq' ||
          operation === 'neq' ||
          operation === 'in' ||
          operation === 'notIn')
      );
    default:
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
    value.length > 128 ||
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

function isBoundedAuthorizationValue(
  value: unknown,
): value is RecordAuthorizationValue {
  try {
    if (JSON.stringify(value).length > 65_536) {
      return false;
    }
    const pending: Array<{ value: unknown; depth: number }> = [
      { value, depth: 0 },
    ];
    let nodes = 0;
    while (pending.length > 0) {
      const next = pending.pop();
      if (!next || ++nodes > 10_000 || next.depth > 20) {
        return false;
      }
      const current = next.value;
      if (
        current === null ||
        typeof current === 'string' ||
        typeof current === 'boolean'
      ) {
        if (typeof current === 'string' && current.length > 4096) {
          return false;
        }
        continue;
      }
      if (typeof current === 'number') {
        if (!Number.isFinite(current)) {
          return false;
        }
        continue;
      }
      if (Array.isArray(current)) {
        for (const item of current) {
          pending.push({ value: item, depth: next.depth + 1 });
        }
        continue;
      }
      if (typeof current !== 'object') {
        return false;
      }
      const prototype = Object.getPrototypeOf(current);
      if (prototype !== Object.prototype && prototype !== null) {
        return false;
      }
      for (const [key, item] of Object.entries(current)) {
        if (key.length > 128) {
          return false;
        }
        pending.push({ value: item, depth: next.depth + 1 });
      }
    }
    return true;
  } catch {
    return false;
  }
}

function normalizeIds(
  raw: readonly string[],
  known: ReadonlySet<string>,
): string[] {
  if (
    !Array.isArray(raw) ||
    raw.length > 512 ||
    raw.some((id) => typeof id !== 'string' || !known.has(id))
  ) {
    throw forbiddenConstraints();
  }
  return [...new Set(raw)];
}

function hasOnlyKeys(value: object, allowed: readonly string[]): boolean {
  const allowedKeys = new Set(allowed);
  return Object.keys(value).every((key) => allowedKeys.has(key));
}

function isPlainRecordValue(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function forbiddenConstraints(): RecordEngineError {
  return new RecordEngineError(
    'FORBIDDEN',
    'The authorization decision contains unsupported data constraints',
  );
}
