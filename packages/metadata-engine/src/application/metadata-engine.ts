import { z } from 'zod';

import { MetadataEngineError } from '../domain/metadata-engine.error';
import {
  CreateFieldInput,
  CreateFieldInputSchema,
  CreateObjectInputSchema,
  CreateRelationInputSchema,
  FieldConstraints,
  FieldConstraintsSchema,
  FieldDataType,
  JsonValue,
  MetadataFieldDefinition,
  MetadataObjectDefinition,
  MetadataObjectPage,
  MetadataObjectWithChildren,
  MetadataRelationDefinition,
  MetadataSchemaSnapshot,
  MetadataScope,
  TechnicalNameSchema,
  UpdateFieldInputSchema,
  UpdateObjectInputSchema,
  UpdateRelationInputSchema,
} from '../domain/metadata.types';
import { MetadataRepository, MetadataTransaction } from './metadata.repository';
import {
  MetadataAuthorizationAction,
  MetadataAuthorizationPort,
  MetadataAuthorizationRequest,
} from './metadata-authorization';

const ScopeSchema = z.object({ workspaceId: z.string().uuid() }).strict();
const IdSchema = z.string().uuid();
const ExpectedVersionSchema = z.number().int().min(1);
const UniversalIdSchema = z
  .string()
  .min(2)
  .max(200)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9:._-]*$/);
const PageOptionsSchema = z
  .object({
    limit: z.number().int().min(1).max(100).default(50),
    after: IdSchema.optional(),
  })
  .strict();

const RESERVED_FIELD_NAMES = new Set([
  'id',
  'workspace_id',
  'created_at',
  'updated_at',
]);

function parseOrThrow<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);

  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => {
        const path = issue.path.join('.');

        return path.length === 0 ? issue.message : `${path}: ${issue.message}`;
      })
      .join('; ');

    throw new MetadataEngineError('INVALID_INPUT', details);
  }

  return parsed.data;
}

function validateFieldDefinition(
  dataType: FieldDataType,
  constraints: FieldConstraints,
  name: string,
): void {
  if (RESERVED_FIELD_NAMES.has(name)) {
    throw new MetadataEngineError(
      'INVALID_INPUT',
      `Field name "${name}" is reserved by the platform`,
    );
  }

  const usesTextConstraints =
    constraints.minLength !== undefined || constraints.maxLength !== undefined;
  const usesNumberConstraints =
    constraints.minimum !== undefined || constraints.maximum !== undefined;
  const usesEnumConstraints = constraints.allowedValues !== undefined;

  if (usesTextConstraints && dataType !== 'TEXT') {
    throw new MetadataEngineError(
      'INVALID_INPUT',
      'minLength and maxLength are only valid for TEXT fields',
    );
  }

  if (usesNumberConstraints && dataType !== 'NUMBER') {
    throw new MetadataEngineError(
      'INVALID_INPUT',
      'minimum and maximum are only valid for NUMBER fields',
    );
  }

  if (dataType === 'ENUM' && !usesEnumConstraints) {
    throw new MetadataEngineError(
      'INVALID_INPUT',
      'ENUM fields require allowedValues',
    );
  }

  if (dataType !== 'ENUM' && usesEnumConstraints) {
    throw new MetadataEngineError(
      'INVALID_INPUT',
      'allowedValues are only valid for ENUM fields',
    );
  }

  if (constraints.defaultValue !== undefined) {
    validateFieldValue(dataType, constraints.defaultValue, constraints);

    if (constraints.defaultValue === null && constraints.required) {
      throw new MetadataEngineError(
        'INVALID_INPUT',
        'A required field cannot have a null defaultValue',
      );
    }

    if (
      dataType === 'TEXT' &&
      typeof constraints.defaultValue === 'string' &&
      ((constraints.minLength !== undefined &&
        constraints.defaultValue.length < constraints.minLength) ||
        (constraints.maxLength !== undefined &&
          constraints.defaultValue.length > constraints.maxLength))
    ) {
      throw new MetadataEngineError(
        'INVALID_INPUT',
        'defaultValue does not satisfy the TEXT length constraints',
      );
    }

    if (
      dataType === 'NUMBER' &&
      typeof constraints.defaultValue === 'number' &&
      ((constraints.minimum !== undefined &&
        constraints.defaultValue < constraints.minimum) ||
        (constraints.maximum !== undefined &&
          constraints.defaultValue > constraints.maximum))
    ) {
      throw new MetadataEngineError(
        'INVALID_INPUT',
        'defaultValue does not satisfy the NUMBER constraints',
      );
    }
  }
}

function validateFieldValue(
  dataType: FieldDataType,
  value: JsonValue,
  constraints: FieldConstraints,
): void {
  const valid =
    value === null ||
    (dataType === 'TEXT' && typeof value === 'string') ||
    (dataType === 'NUMBER' && typeof value === 'number') ||
    (dataType === 'BOOLEAN' && typeof value === 'boolean') ||
    (dataType === 'DATE' && isValidDate(value)) ||
    (dataType === 'DATETIME' && isValidDateTime(value)) ||
    (dataType === 'UUID' && isValidUuid(value)) ||
    (dataType === 'JSON' && true) ||
    (dataType === 'ENUM' &&
      typeof value === 'string' &&
      constraints.allowedValues?.includes(value) === true);

  if (!valid) {
    throw new MetadataEngineError(
      'INVALID_INPUT',
      `defaultValue is incompatible with dataType ${dataType}`,
    );
  }
}

function isValidDate(value: JsonValue): boolean {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }

  const date = new Date(`${value}T00:00:00.000Z`);

  return (
    !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value
  );
}

function isValidDateTime(value: JsonValue): boolean {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(
      value,
    ) ||
    !isValidDate(value.slice(0, 10))
  ) {
    return false;
  }

  const hours = Number(value.slice(11, 13));
  const minutes = Number(value.slice(14, 16));
  const seconds = Number(value.slice(17, 19));

  return (
    hours <= 23 &&
    minutes <= 59 &&
    seconds <= 59 &&
    !Number.isNaN(Date.parse(value))
  );
}

function isValidUuid(value: JsonValue): boolean {
  return typeof value === 'string' && IdSchema.safeParse(value).success;
}

function validateFieldInput(input: CreateFieldInput): void {
  const name = parseOrThrow(TechnicalNameSchema, input.name);

  validateFieldDefinition(input.dataType, input.constraints, name);
}

function assertSystemMetadataIsProtected(
  origin: 'system' | 'custom',
  label: string,
): void {
  if (origin === 'system') {
    throw new MetadataEngineError(
      'SYSTEM_METADATA_PROTECTED',
      `System ${label} cannot be changed through the user metadata API`,
    );
  }
}

function assertExpectedVersion(actual: number, expected: number): void {
  if (actual !== expected) {
    throw new MetadataEngineError(
      'STALE_VERSION',
      `Metadata version ${expected} is stale; current version is ${actual}`,
    );
  }
}

function createSystemFieldUniversalId(
  objectUniversalId: string,
  fieldName: string,
): string {
  return parseOrThrow(
    UniversalIdSchema,
    `${objectUniversalId}:field:${fieldName}`,
  );
}

export class MetadataEngine {
  constructor(
    private readonly repository: MetadataRepository,
    private readonly authorization: MetadataAuthorizationPort,
  ) {}

  private authorize<T>(
    principal: unknown,
    scope: MetadataScope,
    action: MetadataAuthorizationAction,
    resource: MetadataAuthorizationRequest['resource'],
    operation: (transaction: MetadataTransaction) => Promise<T>,
    additional: MetadataAuthorizationRequest[] = [],
  ): Promise<T> {
    return this.authorization.execute(
      [{ principal, scope, action, resource }, ...additional],
      operation,
    );
  }

  async createObject(
    scope: MetadataScope,
    input: unknown,
    principal?: unknown,
  ): Promise<MetadataObjectWithChildren> {
    const metadataScope = parseOrThrow(ScopeSchema, scope);
    const parsed = parseOrThrow(CreateObjectInputSchema, input);

    parsed.fields.forEach(validateFieldInput);

    return await this.authorize(
      principal,
      metadataScope,
      'metadata.object.create',
      { type: 'metadata-object' },
      (transaction) =>
        this.repository.createObject(
          metadataScope,
          {
            ...parsed,
            description: parsed.description ?? null,
            fields: parsed.fields.map((field) => ({
              ...field,
              description: field.description ?? null,
              origin: 'custom',
              universalId: null,
            })),
            origin: 'custom',
            universalId: null,
          },
          transaction,
        ),
      parsed.fields.length > 0
        ? [
            {
              principal,
              scope: metadataScope,
              action: 'metadata.field.create',
              resource: { type: 'metadata-field' },
            },
          ]
        : [],
    );
  }

  async registerSystemObject(
    scope: MetadataScope,
    universalId: string,
    input: unknown,
    principal?: unknown,
  ): Promise<MetadataObjectWithChildren> {
    const metadataScope = parseOrThrow(ScopeSchema, scope);
    const stableId = parseOrThrow(UniversalIdSchema, universalId);
    const parsed = parseOrThrow(CreateObjectInputSchema, input);

    parsed.fields.forEach(validateFieldInput);

    return await this.authorize(
      principal,
      metadataScope,
      'metadata.system.register',
      { type: 'metadata-object' },
      (transaction) =>
        this.repository.createObject(
          metadataScope,
          {
            ...parsed,
            description: parsed.description ?? null,
            fields: parsed.fields.map((field) => ({
              ...field,
              description: field.description ?? null,
              origin: 'system',
              universalId: createSystemFieldUniversalId(stableId, field.name),
            })),
            origin: 'system',
            universalId: stableId,
          },
          transaction,
        ),
    );
  }

  async getObject(
    scope: MetadataScope,
    objectId: string,
    principal?: unknown,
  ): Promise<MetadataObjectWithChildren> {
    const metadataScope = parseOrThrow(ScopeSchema, scope);
    const parsedObjectId = parseOrThrow(IdSchema, objectId);
    return await this.authorize(
      principal,
      metadataScope,
      'metadata.object.read',
      { type: 'metadata-object', id: parsedObjectId },
      async (transaction) => {
        const result = await this.repository.getObject(
          metadataScope,
          parsedObjectId,
          transaction,
        );
        if (!result) {
          throw new MetadataEngineError(
            'NOT_FOUND',
            'Object metadata was not found',
          );
        }
        return result;
      },
      [
        {
          principal,
          scope: metadataScope,
          action: 'metadata.field.list',
          resource: { type: 'metadata-field', id: parsedObjectId },
        },
        {
          principal,
          scope: metadataScope,
          action: 'metadata.relation.list',
          resource: { type: 'metadata-relation', id: parsedObjectId },
        },
      ],
    );
  }

  async getSchemaSnapshot(
    scope: MetadataScope,
    objectId: string,
    transaction: MetadataTransaction,
  ): Promise<MetadataSchemaSnapshot> {
    const snapshot = await this.repository.getSchemaSnapshot(
      parseOrThrow(ScopeSchema, scope),
      parseOrThrow(IdSchema, objectId),
      transaction,
    );

    if (!snapshot) {
      throw new MetadataEngineError(
        'NOT_FOUND',
        'Object metadata was not found',
      );
    }

    return snapshot;
  }

  async listObjects(
    scope: MetadataScope,
    options: unknown = {},
    principal?: unknown,
  ): Promise<MetadataObjectPage> {
    const metadataScope = parseOrThrow(ScopeSchema, scope);
    const page = parseOrThrow(PageOptionsSchema, options);
    return await this.authorize(
      principal,
      metadataScope,
      'metadata.object.list',
      { type: 'metadata-object' },
      (transaction) =>
        this.repository.listObjects(metadataScope, page, transaction),
      [
        {
          principal,
          scope: metadataScope,
          action: 'metadata.field.list',
          resource: { type: 'metadata-field' },
        },
        {
          principal,
          scope: metadataScope,
          action: 'metadata.relation.list',
          resource: { type: 'metadata-relation' },
        },
      ],
    );
  }

  async updateObject(
    scope: MetadataScope,
    objectId: string,
    expectedVersion: number,
    input: unknown,
    principal?: unknown,
  ): Promise<MetadataObjectDefinition> {
    const parsedScope = parseOrThrow(ScopeSchema, scope);
    const parsedObjectId = parseOrThrow(IdSchema, objectId);
    const version = parseOrThrow(ExpectedVersionSchema, expectedVersion);
    const patch = parseOrThrow(UpdateObjectInputSchema, input);
    return await this.authorize(
      principal,
      parsedScope,
      'metadata.object.update',
      { type: 'metadata-object', id: parsedObjectId },
      async (transaction) => {
        const object = await this.repository.getObject(
          parsedScope,
          parsedObjectId,
          transaction,
        );
        if (!object) {
          throw new MetadataEngineError(
            'NOT_FOUND',
            'Object metadata was not found',
          );
        }
        assertSystemMetadataIsProtected(object.origin, 'object metadata');
        return await this.repository.updateObject(
          parsedScope,
          parsedObjectId,
          version,
          patch,
          transaction,
        );
      },
    );
  }

  async deleteObject(
    scope: MetadataScope,
    objectId: string,
    expectedVersion: number,
    principal?: unknown,
  ): Promise<void> {
    const parsedScope = parseOrThrow(ScopeSchema, scope);
    const parsedObjectId = parseOrThrow(IdSchema, objectId);
    const version = parseOrThrow(ExpectedVersionSchema, expectedVersion);
    await this.authorize(
      principal,
      parsedScope,
      'metadata.object.delete',
      { type: 'metadata-object', id: parsedObjectId },
      async (transaction) => {
        const object = await this.repository.getObject(
          parsedScope,
          parsedObjectId,
          transaction,
        );
        if (!object) {
          throw new MetadataEngineError(
            'NOT_FOUND',
            'Object metadata was not found',
          );
        }
        assertSystemMetadataIsProtected(object.origin, 'object metadata');
        await this.repository.deleteObject(
          parsedScope,
          parsedObjectId,
          version,
          transaction,
        );
      },
    );
  }

  async createField(
    scope: MetadataScope,
    objectId: string,
    input: unknown,
    principal?: unknown,
  ): Promise<MetadataFieldDefinition> {
    const parsed = parseOrThrow(CreateFieldInputSchema, input);
    const parsedScope = parseOrThrow(ScopeSchema, scope);
    const parsedObjectId = parseOrThrow(IdSchema, objectId);

    validateFieldInput(parsed);

    return await this.authorize(
      principal,
      parsedScope,
      'metadata.field.create',
      { type: 'metadata-field', id: parsedObjectId },
      (transaction) =>
        this.repository.createField(
          parsedScope,
          parsedObjectId,
          {
            ...parsed,
            description: parsed.description ?? null,
            origin: 'custom',
            universalId: null,
          },
          transaction,
        ),
    );
  }

  async registerSystemField(
    scope: MetadataScope,
    objectId: string,
    universalId: string,
    input: unknown,
    principal?: unknown,
  ): Promise<MetadataFieldDefinition> {
    const parsed = parseOrThrow(CreateFieldInputSchema, input);
    const parsedScope = parseOrThrow(ScopeSchema, scope);
    const parsedObjectId = parseOrThrow(IdSchema, objectId);
    const stableId = parseOrThrow(UniversalIdSchema, universalId);
    validateFieldInput(parsed);
    return await this.authorize(
      principal,
      parsedScope,
      'metadata.system.register',
      { type: 'metadata-field', id: parsedObjectId },
      async (transaction) => {
        const object = await this.repository.getObject(
          parsedScope,
          parsedObjectId,
          transaction,
        );
        if (!object) {
          throw new MetadataEngineError(
            'NOT_FOUND',
            'Object metadata was not found',
          );
        }
        if (object.origin !== 'system') {
          throw new MetadataEngineError(
            'INVALID_INPUT',
            'System fields must belong to a system object',
          );
        }
        return await this.repository.createField(
          parsedScope,
          parsedObjectId,
          {
            ...parsed,
            description: parsed.description ?? null,
            origin: 'system',
            universalId: stableId,
          },
          transaction,
        );
      },
    );
  }

  async getField(
    scope: MetadataScope,
    objectId: string,
    fieldId: string,
    principal?: unknown,
  ): Promise<MetadataFieldDefinition> {
    const parsedScope = parseOrThrow(ScopeSchema, scope);
    const parsedObjectId = parseOrThrow(IdSchema, objectId);
    const parsedFieldId = parseOrThrow(IdSchema, fieldId);
    return await this.authorize(
      principal,
      parsedScope,
      'metadata.field.read',
      { type: 'metadata-field', id: parsedFieldId },
      async (transaction) => {
        const result = await this.repository.getField(
          parsedScope,
          parsedObjectId,
          parsedFieldId,
          transaction,
        );
        if (!result) {
          throw new MetadataEngineError(
            'NOT_FOUND',
            'Field metadata was not found',
          );
        }
        return result;
      },
    );
  }

  async listFields(
    scope: MetadataScope,
    objectId: string,
    principal?: unknown,
  ): Promise<MetadataFieldDefinition[]> {
    const parsedScope = parseOrThrow(ScopeSchema, scope);
    const parsedObjectId = parseOrThrow(IdSchema, objectId);
    return await this.authorize(
      principal,
      parsedScope,
      'metadata.field.list',
      { type: 'metadata-field', id: parsedObjectId },
      (transaction) =>
        this.repository.listFields(parsedScope, parsedObjectId, transaction),
    );
  }

  async updateField(
    scope: MetadataScope,
    objectId: string,
    fieldId: string,
    expectedVersion: number,
    input: unknown,
    principal?: unknown,
  ): Promise<MetadataFieldDefinition> {
    const parsedScope = parseOrThrow(ScopeSchema, scope);
    const parsedObjectId = parseOrThrow(IdSchema, objectId);
    const parsedFieldId = parseOrThrow(IdSchema, fieldId);
    const version = parseOrThrow(ExpectedVersionSchema, expectedVersion);
    const patch = parseOrThrow(UpdateFieldInputSchema, input);
    return await this.authorize(
      principal,
      parsedScope,
      'metadata.field.update',
      { type: 'metadata-field', id: parsedFieldId },
      async (transaction) => {
        const field = await this.repository.getField(
          parsedScope,
          parsedObjectId,
          parsedFieldId,
          transaction,
        );
        if (!field) {
          throw new MetadataEngineError(
            'NOT_FOUND',
            'Field metadata was not found',
          );
        }
        assertSystemMetadataIsProtected(field.origin, 'field metadata');
        assertExpectedVersion(field.version, version);
        const constraints = patch.constraints ?? field.constraints;
        validateFieldDefinition(
          field.dataType,
          constraints,
          patch.name ?? field.name,
        );
        parseOrThrow(FieldConstraintsSchema, constraints);
        const normalizedPatch =
          patch.constraints === undefined ? patch : { ...patch, constraints };
        return await this.repository.updateField(
          parsedScope,
          parsedObjectId,
          parsedFieldId,
          version,
          normalizedPatch,
          transaction,
        );
      },
    );
  }

  async deleteField(
    scope: MetadataScope,
    objectId: string,
    fieldId: string,
    expectedVersion: number,
    principal?: unknown,
  ): Promise<void> {
    const parsedScope = parseOrThrow(ScopeSchema, scope);
    const parsedObjectId = parseOrThrow(IdSchema, objectId);
    const parsedFieldId = parseOrThrow(IdSchema, fieldId);
    const version = parseOrThrow(ExpectedVersionSchema, expectedVersion);
    await this.authorize(
      principal,
      parsedScope,
      'metadata.field.delete',
      { type: 'metadata-field', id: parsedFieldId },
      async (transaction) => {
        const field = await this.repository.getField(
          parsedScope,
          parsedObjectId,
          parsedFieldId,
          transaction,
        );
        if (!field) {
          throw new MetadataEngineError(
            'NOT_FOUND',
            'Field metadata was not found',
          );
        }
        assertSystemMetadataIsProtected(field.origin, 'field metadata');
        await this.repository.deleteField(
          parsedScope,
          parsedObjectId,
          parsedFieldId,
          version,
          transaction,
        );
      },
    );
  }

  async createRelation(
    scope: MetadataScope,
    sourceObjectId: string,
    input: unknown,
    principal?: unknown,
  ): Promise<MetadataRelationDefinition> {
    const parsed = parseOrThrow(CreateRelationInputSchema, input);

    const parsedScope = parseOrThrow(ScopeSchema, scope);
    const parsedSourceId = parseOrThrow(IdSchema, sourceObjectId);
    return await this.authorize(
      principal,
      parsedScope,
      'metadata.relation.create',
      { type: 'metadata-relation', id: parsedSourceId },
      (transaction) =>
        this.repository.createRelation(
          parsedScope,
          parsedSourceId,
          {
            ...parsed,
            origin: 'custom',
            universalId: null,
          },
          transaction,
        ),
      [
        {
          principal,
          scope: parsedScope,
          action: 'metadata.relation.create',
          resource: { type: 'metadata-relation', id: parsed.targetObjectId },
        },
      ],
    );
  }

  async registerSystemRelation(
    scope: MetadataScope,
    sourceObjectId: string,
    universalId: string,
    input: unknown,
    principal?: unknown,
  ): Promise<MetadataRelationDefinition> {
    const stableId = parseOrThrow(UniversalIdSchema, universalId);
    const parsed = parseOrThrow(CreateRelationInputSchema, input);
    const parsedScope = parseOrThrow(ScopeSchema, scope);
    const parsedSourceId = parseOrThrow(IdSchema, sourceObjectId);
    return await this.authorize(
      principal,
      parsedScope,
      'metadata.system.register',
      { type: 'metadata-relation', id: parsedSourceId },
      async (transaction) => {
        const source = await this.repository.getObject(
          parsedScope,
          parsedSourceId,
          transaction,
        );
        const target = await this.repository.getObject(
          parsedScope,
          parsed.targetObjectId,
          transaction,
        );
        if (!source || !target) {
          throw new MetadataEngineError(
            'NOT_FOUND',
            'Object metadata was not found',
          );
        }
        if (source.origin !== 'system' || target.origin !== 'system') {
          throw new MetadataEngineError(
            'INVALID_INPUT',
            'System relations must connect system objects',
          );
        }
        return await this.repository.createRelation(
          parsedScope,
          parsedSourceId,
          {
            ...parsed,
            origin: 'system',
            universalId: stableId,
          },
          transaction,
        );
      },
      [
        {
          principal,
          scope: parsedScope,
          action: 'metadata.system.register',
          resource: { type: 'metadata-relation', id: parsed.targetObjectId },
        },
      ],
    );
  }

  async listRelations(
    scope: MetadataScope,
    objectId: string,
    principal?: unknown,
  ): Promise<MetadataRelationDefinition[]> {
    const parsedScope = parseOrThrow(ScopeSchema, scope);
    const parsedObjectId = parseOrThrow(IdSchema, objectId);
    return await this.authorize(
      principal,
      parsedScope,
      'metadata.relation.list',
      { type: 'metadata-relation', id: parsedObjectId },
      (transaction) =>
        this.repository.listRelations(parsedScope, parsedObjectId, transaction),
    );
  }

  async updateRelation(
    scope: MetadataScope,
    sourceObjectId: string,
    relationId: string,
    expectedVersion: number,
    input: unknown,
    principal?: unknown,
  ): Promise<MetadataRelationDefinition> {
    const parsedScope = parseOrThrow(ScopeSchema, scope);
    const parsedSourceId = parseOrThrow(IdSchema, sourceObjectId);
    const parsedRelationId = parseOrThrow(IdSchema, relationId);
    const version = parseOrThrow(ExpectedVersionSchema, expectedVersion);
    const patch = parseOrThrow(UpdateRelationInputSchema, input);
    return await this.authorize(
      principal,
      parsedScope,
      'metadata.relation.update',
      { type: 'metadata-relation', id: parsedRelationId },
      async (transaction) => {
        const relation = await this.repository.getRelation(
          parsedScope,
          parsedSourceId,
          parsedRelationId,
          transaction,
        );
        if (!relation) {
          throw new MetadataEngineError(
            'NOT_FOUND',
            'Relation metadata was not found',
          );
        }
        assertSystemMetadataIsProtected(relation.origin, 'relation metadata');
        assertExpectedVersion(relation.version, version);
        const resultingRequired = patch.required ?? relation.required;
        const resultingOnDelete = patch.onDelete ?? relation.onDelete;
        if (resultingRequired && resultingOnDelete === 'SET_NULL') {
          throw new MetadataEngineError(
            'INVALID_INPUT',
            'A required relation cannot use SET_NULL',
          );
        }
        return await this.repository.updateRelation(
          parsedScope,
          parsedSourceId,
          parsedRelationId,
          version,
          patch,
          transaction,
        );
      },
    );
  }

  async deleteRelation(
    scope: MetadataScope,
    sourceObjectId: string,
    relationId: string,
    expectedVersion: number,
    principal?: unknown,
  ): Promise<void> {
    const parsedScope = parseOrThrow(ScopeSchema, scope);
    const parsedSourceId = parseOrThrow(IdSchema, sourceObjectId);
    const parsedRelationId = parseOrThrow(IdSchema, relationId);
    const version = parseOrThrow(ExpectedVersionSchema, expectedVersion);
    await this.authorize(
      principal,
      parsedScope,
      'metadata.relation.delete',
      { type: 'metadata-relation', id: parsedRelationId },
      async (transaction) => {
        const relation = await this.repository.getRelation(
          parsedScope,
          parsedSourceId,
          parsedRelationId,
          transaction,
        );
        if (!relation) {
          throw new MetadataEngineError(
            'NOT_FOUND',
            'Relation metadata was not found',
          );
        }
        assertSystemMetadataIsProtected(relation.origin, 'relation metadata');
        await this.repository.deleteRelation(
          parsedScope,
          parsedSourceId,
          parsedRelationId,
          version,
          transaction,
        );
      },
    );
  }
}
