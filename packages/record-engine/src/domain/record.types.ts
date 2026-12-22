import {
  FieldDataType,
  MetadataFieldDefinition,
  MetadataRelationDefinition,
  MetadataSchemaSnapshot,
} from '@solvia/metadata-engine';

export type RecordExecutionContext = {
  workspaceId: string;
  principal: unknown;
  actorId?: string | null;
};

export type RecordWriteInput = {
  data: Record<string, unknown>;
  relations?: Record<string, string | string[] | null>;
};

export type RecordBulkUpdateItem = {
  recordId: string;
  expectedVersion: number;
  input: unknown;
};

export type RecordBulkDeleteItem = {
  recordId: string;
  expectedVersion: number;
};

export type RecordBulkResult = {
  affected: number;
  records: readonly RecordView[];
};

export type RecordBulkDeleteResult = {
  affected: number;
  recordIds: readonly string[];
};

export type RecordRelationOperation = {
  relation: MetadataRelationDefinition;
  endpoint: 'source' | 'target';
  relatedRecordIds: string[];
};

export type RecordData = Record<string, unknown>;

export type RecordAuthorizationValue =
  | string
  | number
  | boolean
  | null
  | readonly RecordAuthorizationValue[]
  | { readonly [key: string]: RecordAuthorizationValue };

export type RecordAuthorizationPredicate =
  | {
      op: 'eq' | 'neq' | 'in' | 'notIn' | 'gt' | 'gte' | 'lt' | 'lte';
      path: readonly string[];
      value: RecordAuthorizationValue | readonly RecordAuthorizationValue[];
    }
  | { op: 'exists'; path: readonly string[]; value: boolean }
  | { op: 'and' | 'or'; terms: readonly RecordAuthorizationPredicate[] }
  | { op: 'not'; term: RecordAuthorizationPredicate };

/**
 * Data-independent restrictions returned by the authorization PEP. Undefined
 * allowlists mean that the decision imposed no restriction of that kind;
 * present empty allowlists grant access to nothing in that category.
 */
export type RecordAuthorizationConstraints = {
  recordFilter?: RecordAuthorizationPredicate;
  readableFieldIds?: readonly string[];
  writableFieldIds?: readonly string[];
  filterableFieldIds?: readonly string[];
  sortableFieldIds?: readonly string[];
  relationIds?: readonly string[];
  aggregatableFieldIds?: readonly string[];
  groupableFieldIds?: readonly string[];
};

export type RecordSystemField =
  | 'id'
  | 'objectId'
  | 'workspaceId'
  | 'version'
  | 'createdAt'
  | 'updatedAt'
  | 'deletedAt';

export type RecordSystemFieldClassification =
  | 'PUBLIC_SYSTEM'
  | 'INTERNAL_SYSTEM'
  | 'RESTRICTED_SYSTEM';

export type RecordSystemFieldPolicy = {
  classification: RecordSystemFieldClassification;
  readable: boolean;
  projectable: boolean;
  filterable: boolean;
  sortable: boolean;
  writable: false;
  internalUse: boolean;
};

/** Explicit system-field contract. Internal storage fields are never returned by RecordEngine. */
export const RECORD_SYSTEM_FIELD_POLICIES: Readonly<
  Record<RecordSystemField, RecordSystemFieldPolicy>
> = Object.freeze({
  id: Object.freeze({
    classification: 'PUBLIC_SYSTEM',
    readable: true,
    projectable: true,
    filterable: false,
    sortable: false,
    writable: false,
    internalUse: true,
  }),
  objectId: Object.freeze({
    classification: 'PUBLIC_SYSTEM',
    readable: true,
    projectable: true,
    filterable: false,
    sortable: false,
    writable: false,
    internalUse: true,
  }),
  version: Object.freeze({
    classification: 'PUBLIC_SYSTEM',
    readable: true,
    projectable: true,
    filterable: false,
    sortable: false,
    writable: false,
    internalUse: true,
  }),
  createdAt: Object.freeze({
    classification: 'PUBLIC_SYSTEM',
    readable: true,
    projectable: true,
    filterable: false,
    sortable: false,
    writable: false,
    internalUse: true,
  }),
  updatedAt: Object.freeze({
    classification: 'PUBLIC_SYSTEM',
    readable: true,
    projectable: true,
    filterable: false,
    sortable: false,
    writable: false,
    internalUse: true,
  }),
  workspaceId: Object.freeze({
    classification: 'RESTRICTED_SYSTEM',
    readable: false,
    projectable: false,
    filterable: false,
    sortable: false,
    writable: false,
    internalUse: true,
  }),
  deletedAt: Object.freeze({
    classification: 'INTERNAL_SYSTEM',
    readable: false,
    projectable: false,
    filterable: false,
    sortable: false,
    writable: false,
    internalUse: true,
  }),
});

export type RecordSnapshot = {
  id: string;
  workspaceId: string;
  objectId: string;
  version: number;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
  data: RecordData;
  relations?: Record<string, RecordSnapshot[]>;
};

/** Public result shape. Storage-only tenant and deletion fields are omitted. */
export type RecordView = {
  id: string;
  objectId: string;
  version: number;
  createdAt: Date;
  updatedAt: Date;
  data: RecordData;
  relations?: Record<string, RecordView[]>;
};

export type RecordFieldFilterOperator =
  | 'eq'
  | 'neq'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'contains'
  | 'in'
  | 'isNull';

export type RecordFieldFilter = {
  field: MetadataFieldDefinition;
  operator: RecordFieldFilterOperator;
  value: unknown;
};

export type RecordFindQuery = {
  limit?: number;
  after?: string;
  filter?: Record<string, unknown>;
  sort?: { field: string; direction?: 'ASC' | 'DESC' };
  fields?: string[];
};

export type RecordRelationSelection = {
  readonly [relationName: string]: true | RecordRelationSelection;
};

export type RecordQueryPlan = {
  limit: number;
  after?: string;
  filters: RecordFieldFilter[];
  sort?: { field: MetadataFieldDefinition; direction: 'ASC' | 'DESC' };
  fields: MetadataFieldDefinition[];
};

export type RecordPage = {
  items: RecordSnapshot[];
  nextCursor: string | null;
};

export type RecordViewPage = {
  items: RecordView[];
  nextCursor: string | null;
};

export type RecordAggregateOperation = 'COUNT' | 'SUM' | 'AVG' | 'MIN' | 'MAX';

export type RecordAggregateRequest = {
  operations: readonly {
    operation: RecordAggregateOperation;
    field?: string;
    as?: string;
  }[];
  groupBy?: readonly string[];
  filter?: Record<string, unknown>;
};

export type RecordAggregatePlan = {
  operations: readonly {
    operation: RecordAggregateOperation;
    field?: MetadataFieldDefinition;
    alias: string;
  }[];
  groupBy: readonly MetadataFieldDefinition[];
  filters: readonly RecordFieldFilter[];
};

export type RecordAggregateResult = {
  groups: readonly {
    key: Readonly<Record<string, unknown>>;
    values: Readonly<Record<string, number | string | null>>;
  }[];
};

export type RecordDeleteMode = 'soft' | 'hard';

export type RecordSchema = MetadataSchemaSnapshot;

export function metadataTypeName(type: FieldDataType): string {
  return type;
}
