import { z } from 'zod';
import { Buffer } from 'node:buffer';

export const MAX_METADATA_FIELDS_PER_OBJECT = 100;
export const MAX_METADATA_RELATIONS_PER_OBJECT = 100;
export const MAX_ENUM_VALUES = 100;
export const MAX_ENUM_VALUE_LENGTH = 255;
export const MAX_JSON_DEFAULT_BYTES = 16_384;
export const MAX_JSON_DEFAULT_DEPTH = 20;
export const MAX_JSON_DEFAULT_NODES = 10_000;

export const MetadataOriginSchema = z.enum(['system', 'custom']);
export type MetadataOrigin = z.infer<typeof MetadataOriginSchema>;

export const FieldDataTypeSchema = z.enum([
  'TEXT',
  'NUMBER',
  'BOOLEAN',
  'DATE',
  'DATETIME',
  'UUID',
  'JSON',
  'ENUM',
]);
export type FieldDataType = z.infer<typeof FieldDataTypeSchema>;

export const RelationCardinalitySchema = z.enum([
  'ONE_TO_ONE',
  'ONE_TO_MANY',
  'MANY_TO_ONE',
  'MANY_TO_MANY',
]);
export type RelationCardinality = z.infer<typeof RelationCardinalitySchema>;

export const RelationDeleteBehaviorSchema = z.enum([
  'RESTRICT',
  'CASCADE',
  'SET_NULL',
]);
export type RelationDeleteBehavior = z.infer<
  typeof RelationDeleteBehaviorSchema
>;

export const TechnicalNameSchema = z
  .string()
  .regex(/^[a-z][a-z0-9_]{0,62}$/, 'Use lowercase snake_case technical names')
  .refine(
    (name) =>
      !['id', 'workspace_id', 'created_at', 'updated_at'].includes(name),
    'Name is reserved by the platform',
  );

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

function isBoundedJsonValue(value: unknown): value is JsonValue {
  const pending: Array<{ value: unknown; depth: number }> = [
    { value, depth: 0 },
  ];
  let visitedNodes = 0;
  let rawStringBytes = 0;

  while (pending.length > 0) {
    const current = pending.pop();

    if (!current) {
      return false;
    }

    visitedNodes += 1;

    if (
      visitedNodes > MAX_JSON_DEFAULT_NODES ||
      current.depth > MAX_JSON_DEFAULT_DEPTH
    ) {
      return false;
    }

    if (current.value === null || typeof current.value === 'boolean') {
      continue;
    }

    if (typeof current.value === 'string') {
      rawStringBytes += Buffer.byteLength(current.value, 'utf8');

      if (rawStringBytes > MAX_JSON_DEFAULT_BYTES) {
        return false;
      }

      continue;
    }

    if (typeof current.value === 'number') {
      if (!Number.isFinite(current.value)) {
        return false;
      }

      continue;
    }

    if (typeof current.value !== 'object') {
      return false;
    }

    if (Array.isArray(current.value)) {
      if (visitedNodes + current.value.length > MAX_JSON_DEFAULT_NODES) {
        return false;
      }

      for (const child of current.value) {
        pending.push({ value: child, depth: current.depth + 1 });
      }

      continue;
    }

    const prototype = Object.getPrototypeOf(current.value);

    if (prototype !== Object.prototype && prototype !== null) {
      return false;
    }

    const entries = Object.entries(current.value);

    if (visitedNodes + entries.length > MAX_JSON_DEFAULT_NODES) {
      return false;
    }

    for (const [key, child] of entries) {
      rawStringBytes += Buffer.byteLength(key, 'utf8');

      if (rawStringBytes > MAX_JSON_DEFAULT_BYTES) {
        return false;
      }

      pending.push({ value: child, depth: current.depth + 1 });
    }
  }

  try {
    const serialized = JSON.stringify(value);

    return (
      serialized !== undefined &&
      Buffer.byteLength(serialized, 'utf8') <= MAX_JSON_DEFAULT_BYTES
    );
  } catch {
    return false;
  }
}

export const JsonValueSchema = z.custom<JsonValue>(isBoundedJsonValue, {
  message: `JSON defaults must be valid JSON with at most ${MAX_JSON_DEFAULT_DEPTH} levels and ${MAX_JSON_DEFAULT_BYTES} bytes`,
});

export const FieldConstraintsSchema = z
  .object({
    required: z.boolean().default(false),
    unique: z.boolean().default(false),
    defaultValue: JsonValueSchema.optional(),
    minLength: z.number().int().min(0).optional(),
    maxLength: z.number().int().min(0).optional(),
    minimum: z.number().finite().optional(),
    maximum: z.number().finite().optional(),
    allowedValues: z
      .array(z.string().max(MAX_ENUM_VALUE_LENGTH))
      .min(1)
      .max(MAX_ENUM_VALUES)
      .optional(),
  })
  .strict()
  .superRefine((constraints, context) => {
    if (
      constraints.minLength !== undefined &&
      constraints.maxLength !== undefined &&
      constraints.minLength > constraints.maxLength
    ) {
      context.addIssue({
        code: 'custom',
        path: ['maxLength'],
        message: 'maxLength must be greater than or equal to minLength',
      });
    }

    if (
      constraints.minimum !== undefined &&
      constraints.maximum !== undefined &&
      constraints.minimum > constraints.maximum
    ) {
      context.addIssue({
        code: 'custom',
        path: ['maximum'],
        message: 'maximum must be greater than or equal to minimum',
      });
    }

    if (
      constraints.allowedValues !== undefined &&
      new Set(constraints.allowedValues).size !==
        constraints.allowedValues.length
    ) {
      context.addIssue({
        code: 'custom',
        path: ['allowedValues'],
        message: 'allowedValues must not contain duplicates',
      });
    }
  });
export type FieldConstraints = z.infer<typeof FieldConstraintsSchema>;

const descriptionSchema = z
  .string()
  .max(10_000)
  .trim()
  .max(2_000)
  .nullable()
  .optional();
const labelSchema = z.string().max(1_000).trim().min(1).max(120);

export const CreateFieldInputSchema = z
  .object({
    name: TechnicalNameSchema,
    label: labelSchema,
    dataType: FieldDataTypeSchema,
    description: descriptionSchema,
    constraints: FieldConstraintsSchema.default({
      required: false,
      unique: false,
    }),
  })
  .strict();
export type CreateFieldInput = z.infer<typeof CreateFieldInputSchema>;

export const CreateObjectInputSchema = z
  .object({
    name: TechnicalNameSchema,
    label: labelSchema,
    description: descriptionSchema,
    fields: z
      .array(CreateFieldInputSchema)
      .max(MAX_METADATA_FIELDS_PER_OBJECT)
      .default([]),
  })
  .strict()
  .superRefine((input, context) => {
    const names = input.fields.map((field) => field.name);

    if (new Set(names).size !== names.length) {
      context.addIssue({
        code: 'custom',
        path: ['fields'],
        message: 'Field names must be unique within the object',
      });
    }
  });
export type CreateObjectInput = z.infer<typeof CreateObjectInputSchema>;

export const UpdateObjectInputSchema = z
  .object({
    name: TechnicalNameSchema.optional(),
    label: labelSchema.optional(),
    description: descriptionSchema,
  })
  .strict()
  .refine(
    (input) => Object.values(input).some((value) => value !== undefined),
    {
      message: 'At least one property must be provided',
    },
  );
export type UpdateObjectInput = z.infer<typeof UpdateObjectInputSchema>;

export const UpdateFieldInputSchema = z
  .object({
    name: TechnicalNameSchema.optional(),
    label: labelSchema.optional(),
    description: descriptionSchema,
    constraints: FieldConstraintsSchema.optional(),
  })
  .strict()
  .refine(
    (input) => Object.values(input).some((value) => value !== undefined),
    {
      message: 'At least one property must be provided',
    },
  );
export type UpdateFieldInput = z.infer<typeof UpdateFieldInputSchema>;

export const CreateRelationInputSchema = z
  .object({
    targetObjectId: z.string().uuid(),
    sourceName: TechnicalNameSchema,
    targetName: TechnicalNameSchema,
    cardinality: RelationCardinalitySchema,
    required: z.boolean().default(false),
    onDelete: RelationDeleteBehaviorSchema.default('RESTRICT'),
  })
  .strict()
  .superRefine((input, context) => {
    if (input.required && input.onDelete === 'SET_NULL') {
      context.addIssue({
        code: 'custom',
        path: ['onDelete'],
        message: 'A required relation cannot use SET_NULL',
      });
    }
  });
export type CreateRelationInput = z.infer<typeof CreateRelationInputSchema>;

export const UpdateRelationInputSchema = z
  .object({
    sourceName: TechnicalNameSchema.optional(),
    targetName: TechnicalNameSchema.optional(),
    cardinality: RelationCardinalitySchema.optional(),
    required: z.boolean().optional(),
    onDelete: RelationDeleteBehaviorSchema.optional(),
  })
  .strict()
  .refine(
    (input) => Object.values(input).some((value) => value !== undefined),
    {
      message: 'At least one property must be provided',
    },
  );
export type UpdateRelationInput = z.infer<typeof UpdateRelationInputSchema>;

export type MetadataScope = {
  workspaceId: string;
};

export type MetadataObjectDefinition = {
  id: string;
  workspaceId: string;
  universalId: string | null;
  name: string;
  label: string;
  description: string | null;
  origin: MetadataOrigin;
  version: number;
  createdAt: Date;
  updatedAt: Date;
};

export type MetadataFieldDefinition = {
  id: string;
  workspaceId: string;
  objectId: string;
  universalId: string | null;
  name: string;
  label: string;
  dataType: FieldDataType;
  description: string | null;
  constraints: FieldConstraints;
  origin: MetadataOrigin;
  version: number;
  createdAt: Date;
  updatedAt: Date;
};

export type MetadataRelationDefinition = {
  id: string;
  workspaceId: string;
  sourceObjectId: string;
  targetObjectId: string;
  universalId: string | null;
  sourceName: string;
  targetName: string;
  cardinality: RelationCardinality;
  required: boolean;
  onDelete: RelationDeleteBehavior;
  origin: MetadataOrigin;
  version: number;
  createdAt: Date;
  updatedAt: Date;
};

export type MetadataObjectWithChildren = MetadataObjectDefinition & {
  fields: MetadataFieldDefinition[];
  relations: MetadataRelationDefinition[];
};

export type MetadataSchemaSnapshot = {
  workspaceId: string;
  rootObjectId: string;
  objects: MetadataObjectWithChildren[];
  objectVersionById: Record<string, number>;
};

export type MetadataObjectPage = {
  items: MetadataObjectWithChildren[];
  nextCursor: string | null;
};
