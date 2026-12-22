import { z } from 'zod';

import { type AuthorizationPrincipal } from './authorization-principal';

export type ActorType = 'HUMAN' | 'SERVICE' | 'AGENT' | 'SYSTEM';

export type Subject = {
  type: ActorType;
  id: string;
};

export type AuthorizationScope =
  | { kind: 'PLATFORM' }
  | { kind: 'ORGANIZATION'; organizationId: string }
  | {
      kind: 'WORKSPACE';
      organizationId?: string;
      workspaceId: string;
    };

export type Resource = {
  type: string;
  id?: string;
  scope: AuthorizationScope;
};

export type AuthorizationValue =
  | string
  | number
  | boolean
  | null
  | readonly AuthorizationValue[]
  | { readonly [key: string]: AuthorizationValue };

export type ConditionExpression =
  | {
      op: 'eq' | 'neq' | 'in' | 'notIn' | 'gt' | 'gte' | 'lt' | 'lte';
      path: readonly string[];
      value: AuthorizationValue | readonly AuthorizationValue[];
    }
  | { op: 'exists'; path: readonly string[]; value: boolean }
  | { op: 'and' | 'or'; terms: readonly ConditionExpression[] }
  | { op: 'not'; term: ConditionExpression };

export type PermissionEffect = 'ALLOW' | 'DENY';

export type PermissionGrant = {
  id: string;
  action: string;
  resourceType: string;
  /** Exact resource binding. Omitted only for actions on a resource collection. */
  resourceId?: string;
  effect: PermissionEffect;
  condition?: ConditionExpression;
  constraints?: readonly AuthorizationConstraint[];
};

export type Role = {
  id: string;
  scope: AuthorizationScope;
  name: string;
  status: 'ACTIVE' | 'DISABLED';
  version: number;
  permissions: readonly PermissionGrant[];
};

export type RoleAssignment = {
  id: string;
  subject: Subject;
  roleId: string;
  scope: AuthorizationScope;
  status: 'ACTIVE' | 'REVOKED' | 'SUSPENDED';
  validFrom: Date | null;
  validUntil: Date | null;
  version: number;
};

export type PolicyRule = {
  id: string;
  action: string;
  resourceType: string;
  /** Exact resource binding. Omitted only for actions on a resource collection. */
  resourceId?: string;
  effect: PermissionEffect;
  condition?: ConditionExpression;
  relationshipType?: RelationshipType;
  constraints?: readonly AuthorizationConstraint[];
};

export type Policy = {
  id: string;
  scope: AuthorizationScope;
  status: 'DRAFT' | 'ACTIVE' | 'DISABLED';
  revision: number;
  validFrom: Date | null;
  validUntil: Date | null;
  rules: readonly PolicyRule[];
};

export type RelationshipType =
  | 'MEMBER_OF'
  | 'OWNS'
  | 'SHARED_WITH'
  | 'DELEGATED_TO';

export type AuthorizationRelationship = {
  id: string;
  type: RelationshipType;
  subject: Subject;
  resource: Pick<Resource, 'type' | 'id' | 'scope'>;
  status: 'ACTIVE' | 'REVOKED';
  validFrom: Date | null;
  validUntil: Date | null;
  version: number;
};

export type AuthorizationRequest = {
  principal: AuthorizationPrincipal;
  actor: Subject;
  subject: Subject;
  action: string;
  resource: Resource;
  scope: AuthorizationScope;
  now: Date;
};

export type AuthorizationAttributeMap = Readonly<
  Record<string, AuthorizationValue>
>;

export type AuthorizationAttributeSource<TProvenance extends string> = {
  provenance: TProvenance;
  values: AuthorizationAttributeMap;
};

export type AuthorizationAttributeSnapshot = {
  principal: AuthorizationAttributeSource<'AUTHENTICATED_PRINCIPAL'>;
  subject: AuthorizationAttributeSource<'SERVER_DERIVED_SUBJECT'>;
  resource: AuthorizationAttributeSource<'VALIDATED_REQUEST_RESOURCE'>;
  execution: AuthorizationAttributeSource<'SERVER_DERIVED_EXECUTION_CONTEXT'>;
};

export type AuthorizationConstraint =
  | { kind: 'RECORD_FILTER'; expression: ConditionExpression }
  | { kind: 'FIELD_READ_ALLOWLIST'; fieldIds: readonly string[] }
  | { kind: 'FIELD_WRITE_ALLOWLIST'; fieldIds: readonly string[] }
  | { kind: 'FIELD_FILTER_ALLOWLIST'; fieldIds: readonly string[] }
  | { kind: 'FIELD_SORT_ALLOWLIST'; fieldIds: readonly string[] }
  | { kind: 'RELATION_ALLOWLIST'; relationIds: readonly string[] }
  | { kind: 'FIELD_AGGREGATE_ALLOWLIST'; fieldIds: readonly string[] }
  | { kind: 'FIELD_GROUP_ALLOWLIST'; fieldIds: readonly string[] };

export type AuthorizationObligation =
  | { kind: 'AUDIT'; reason: string }
  | { kind: 'REQUIRE_MFA' }
  | { kind: 'LIMIT_RESULTS'; maximum: number };

export type AuthorizationDecisionEffect =
  | 'PERMIT'
  | 'DENY'
  | 'NOT_APPLICABLE'
  | 'INDETERMINATE';

export type AuthorizationDecision = {
  effect: AuthorizationDecisionEffect;
  reasonCodes: readonly AuthorizationReasonCode[];
  policyRevision: number;
  constraints: readonly AuthorizationConstraint[];
  obligations: readonly AuthorizationObligation[];
  validUntil: Date | null;
};

export type AuthorizationReasonCode =
  | 'PERMISSION_GRANTED'
  | 'EXPLICIT_DENY'
  | 'NO_APPLICABLE_GRANT'
  | 'INVALID_REQUEST'
  | 'INVALID_PRINCIPAL'
  | 'INVALID_SCOPE'
  | 'MANDATORY_CONSTRAINT_FAILED'
  | 'EVALUATION_FAILED';

const uuid = z.string().uuid();
const identifier = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z][A-Za-z0-9_.:-]*$/);
const subjectSchema = z
  .object({
    type: z.enum(['HUMAN', 'SERVICE', 'AGENT', 'SYSTEM']),
    id: uuid,
  })
  .strict();

export const authorizationScopeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('PLATFORM') }).strict(),
  z.object({ kind: z.literal('ORGANIZATION'), organizationId: uuid }).strict(),
  z
    .object({
      kind: z.literal('WORKSPACE'),
      organizationId: uuid.optional(),
      workspaceId: uuid,
    })
    .strict(),
]);

const authorizationValueSchema: z.ZodType<AuthorizationValue> = z.lazy(() =>
  z.union([
    z.string().max(4096),
    z.number().finite(),
    z.boolean(),
    z.null(),
    z.array(authorizationValueSchema).max(64),
    z.record(z.string().max(128), authorizationValueSchema),
  ]),
);

export const conditionExpressionSchema: z.ZodType<ConditionExpression> = z.lazy(
  () =>
    z.discriminatedUnion('op', [
      z.object({
        op: z.enum(['eq', 'neq', 'in', 'notIn', 'gt', 'gte', 'lt', 'lte']),
        path: z.array(z.string().min(1).max(128)).min(1).max(8),
        value: z.union([
          authorizationValueSchema,
          z.array(authorizationValueSchema).min(1).max(64),
        ]),
      }),
      z.object({
        op: z.literal('exists'),
        path: z.array(z.string().min(1).max(128)).min(1).max(8),
        value: z.boolean(),
      }),
      z.object({
        op: z.enum(['and', 'or']),
        terms: z.array(conditionExpressionSchema).min(1).max(16),
      }),
      z.object({ op: z.literal('not'), term: conditionExpressionSchema }),
    ]),
);

const authorizationConstraintSchema: z.ZodType<AuthorizationConstraint> =
  z.discriminatedUnion('kind', [
    z
      .object({
        kind: z.literal('RECORD_FILTER'),
        expression: conditionExpressionSchema,
      })
      .strict(),
    z
      .object({
        kind: z.literal('FIELD_READ_ALLOWLIST'),
        fieldIds: z.array(uuid).max(512),
      })
      .strict(),
    z
      .object({
        kind: z.literal('FIELD_WRITE_ALLOWLIST'),
        fieldIds: z.array(uuid).max(512),
      })
      .strict(),
    z
      .object({
        kind: z.literal('FIELD_FILTER_ALLOWLIST'),
        fieldIds: z.array(uuid).max(512),
      })
      .strict(),
    z
      .object({
        kind: z.literal('FIELD_SORT_ALLOWLIST'),
        fieldIds: z.array(uuid).max(512),
      })
      .strict(),
    z
      .object({
        kind: z.literal('RELATION_ALLOWLIST'),
        relationIds: z.array(uuid).max(512),
      })
      .strict(),
    z
      .object({
        kind: z.literal('FIELD_AGGREGATE_ALLOWLIST'),
        fieldIds: z.array(uuid).max(512),
      })
      .strict(),
    z
      .object({
        kind: z.literal('FIELD_GROUP_ALLOWLIST'),
        fieldIds: z.array(uuid).max(512),
      })
      .strict(),
  ]);

export const authorizationRequestSchema = z
  .object({
    principal: z.unknown(),
    actor: z
      .object({
        type: z.enum(['HUMAN', 'SERVICE', 'AGENT', 'SYSTEM']),
        id: uuid,
      })
      .strict(),
    subject: z
      .object({
        type: z.enum(['HUMAN', 'SERVICE', 'AGENT', 'SYSTEM']),
        id: uuid,
      })
      .strict(),
    action: identifier,
    resource: z
      .object({
        type: identifier,
        id: uuid.optional(),
        scope: authorizationScopeSchema,
      })
      .strict(),
    scope: authorizationScopeSchema,
    now: z.date(),
  })
  .strict();

const authorizationAttributeMapSchema = z.record(
  z.string().min(1).max(128),
  authorizationValueSchema,
);

const authorizationAttributeSourceSchema = <TProvenance extends string>(
  provenance: TProvenance,
) =>
  z
    .object({
      provenance: z.literal(provenance),
      values: authorizationAttributeMapSchema,
    })
    .strict();

export const authorizationAttributeSnapshotSchema = z
  .object({
    principal: authorizationAttributeSourceSchema('AUTHENTICATED_PRINCIPAL'),
    subject: authorizationAttributeSourceSchema('SERVER_DERIVED_SUBJECT'),
    resource: authorizationAttributeSourceSchema('VALIDATED_REQUEST_RESOURCE'),
    execution: authorizationAttributeSourceSchema(
      'SERVER_DERIVED_EXECUTION_CONTEXT',
    ),
  })
  .strict();

export const permissionGrantSchema = z
  .object({
    id: uuid,
    action: identifier,
    resourceType: identifier,
    resourceId: uuid.optional(),
    effect: z.enum(['ALLOW', 'DENY']),
    condition: conditionExpressionSchema.optional(),
    constraints: z.array(authorizationConstraintSchema).max(32).optional(),
  })
  .strict();

export const roleSchema = z
  .object({
    id: uuid,
    scope: authorizationScopeSchema,
    name: z.string().min(1).max(120),
    status: z.enum(['ACTIVE', 'DISABLED']),
    version: z.number().int().positive(),
    permissions: z.array(permissionGrantSchema).max(256),
  })
  .strict();

export const roleAssignmentSchema = z
  .object({
    id: uuid,
    subject: subjectSchema,
    roleId: uuid,
    scope: authorizationScopeSchema,
    status: z.enum(['ACTIVE', 'REVOKED', 'SUSPENDED']),
    validFrom: z.date().nullable(),
    validUntil: z.date().nullable(),
    version: z.number().int().positive(),
  })
  .strict();

export const authorizationRelationshipSchema = z
  .object({
    id: uuid,
    type: z.enum(['MEMBER_OF', 'OWNS', 'SHARED_WITH', 'DELEGATED_TO']),
    subject: subjectSchema,
    resource: z
      .object({ type: identifier, id: uuid, scope: authorizationScopeSchema })
      .strict(),
    status: z.enum(['ACTIVE', 'REVOKED']),
    validFrom: z.date().nullable(),
    validUntil: z.date().nullable(),
    version: z.number().int().positive(),
  })
  .strict();

export const policySchema = z
  .object({
    id: uuid,
    scope: authorizationScopeSchema,
    status: z.enum(['DRAFT', 'ACTIVE', 'DISABLED']),
    revision: z.number().int().positive(),
    validFrom: z.date().nullable(),
    validUntil: z.date().nullable(),
    rules: z
      .array(
        z
          .object({
            id: uuid,
            action: identifier,
            resourceType: identifier,
            resourceId: uuid.optional(),
            effect: z.enum(['ALLOW', 'DENY']),
            condition: conditionExpressionSchema.optional(),
            relationshipType: z
              .enum(['MEMBER_OF', 'OWNS', 'SHARED_WITH', 'DELEGATED_TO'])
              .optional(),
            constraints: z
              .array(authorizationConstraintSchema)
              .max(32)
              .optional(),
          })
          .strict(),
      )
      .min(1)
      .max(256),
  })
  .strict();

export function scopeKey(scope: AuthorizationScope): string {
  switch (scope.kind) {
    case 'PLATFORM':
      return 'PLATFORM';
    case 'ORGANIZATION':
      return `ORGANIZATION:${scope.organizationId}`;
    case 'WORKSPACE':
      return `WORKSPACE:${scope.organizationId ?? ''}:${scope.workspaceId}`;
  }
}

export function scopesEqual(
  left: AuthorizationScope,
  right: AuthorizationScope,
): boolean {
  if (left.kind === 'WORKSPACE' && right.kind === 'WORKSPACE') {
    return (
      left.workspaceId === right.workspaceId &&
      (!left.organizationId ||
        !right.organizationId ||
        left.organizationId === right.organizationId)
    );
  }
  return scopeKey(left) === scopeKey(right);
}

export function isValidAction(value: string): boolean {
  return (
    identifier.safeParse(value).success &&
    value !== '*' &&
    !value.includes('.*')
  );
}
