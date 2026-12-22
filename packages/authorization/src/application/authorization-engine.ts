import { randomUUID } from 'node:crypto';

import { AuthorizationError } from '../domain/authorization.error';
import { evaluateCondition } from '../domain/condition-evaluator';
import {
  authorizationRequestSchema,
  authorizationRelationshipSchema,
  authorizationAttributeSnapshotSchema,
  conditionExpressionSchema,
  policySchema,
  roleAssignmentSchema,
  roleSchema,
  scopesEqual,
  type AuthorizationConstraint,
  type AuthorizationAttributeSnapshot,
  type AuthorizationDecision,
  type AuthorizationRelationship,
  type AuthorizationRequest,
  type AuthorizationScope,
  type AuthorizationValue,
  type PermissionGrant,
  type PolicyRule,
  type Role,
  type RoleAssignment,
} from '../domain/authorization.types';
import {
  isTrustedAuthorizationPrincipal,
  type AuthorizationPrincipal,
} from '../domain/authorization-principal';
import {
  type AuthorizationRepository,
  type AuthorizationAttributeProvider,
  type AuthorizationScopeAccess,
  type AuthorizationSnapshot,
  type AuthorizationTransaction,
  type AuthorizationTransactionManager,
  type AuthorizationVocabulary,
} from './authorization.ports';

export class AuthorizationEngine {
  constructor(
    private readonly repository: AuthorizationRepository,
    private readonly scopeAccess: AuthorizationScopeAccess,
    private readonly vocabulary: AuthorizationVocabulary,
    private readonly transactionManager: AuthorizationTransactionManager,
    private readonly attributeProvider: AuthorizationAttributeProvider,
  ) {}

  async authorize(
    request: AuthorizationRequest,
  ): Promise<AuthorizationDecision> {
    return await this.authorizeWithin(request);
  }

  async authorizeInTransaction(
    request: AuthorizationRequest,
    transaction: AuthorizationTransaction,
  ): Promise<AuthorizationDecision> {
    return await this.authorizeWithin(request, transaction);
  }

  async getScopeSnapshot(
    principal: AuthorizationPrincipal,
    scope: AuthorizationScope,
  ): Promise<AuthorizationSnapshot> {
    return await this.transactionManager.transaction(
      scope,
      async (transaction) => {
        await this.requireAdministrativePermission(
          principal,
          scope,
          'authorization.scope.read',
          undefined,
          transaction,
        );
        return await this.repository.loadSnapshot(
          scope,
          principal.subject,
          transaction,
        );
      },
    );
  }

  private async authorizeWithin(
    request: AuthorizationRequest,
    transaction?: AuthorizationTransaction,
  ): Promise<AuthorizationDecision> {
    if (!isTrustedAuthorizationPrincipal(request?.principal)) {
      return decision('DENY', 0, 'INVALID_PRINCIPAL');
    }

    if (
      request === null ||
      typeof request !== 'object' ||
      request.resource === null ||
      typeof request.resource !== 'object'
    ) {
      return decision('DENY', 0, 'INVALID_REQUEST');
    }

    const parsed = authorizationRequestSchema.safeParse(request);
    if (!parsed.success) {
      return decision('DENY', 0, 'INVALID_REQUEST');
    }

    if (
      !scopesEqual(request.scope, request.resource.scope) ||
      !scopesEqual(request.scope, request.principal.scope) ||
      request.actor.id !== request.principal.actor.id ||
      request.subject.id !== request.principal.subject.id ||
      request.actor.type !== request.principal.actor.type ||
      request.subject.type !== request.principal.subject.type
    ) {
      return decision('DENY', 0, 'INVALID_SCOPE');
    }

    if (!this.vocabulary.isRegistered(request.action, request.resource.type)) {
      return decision('NOT_APPLICABLE', 0, 'NO_APPLICABLE_GRANT');
    }

    try {
      if (
        !(await this.scopeAccess.canAccessScope(
          request.principal,
          request.scope,
          transaction,
        ))
      ) {
        return decision('DENY', 0, 'MANDATORY_CONSTRAINT_FAILED');
      }

      const snapshot = await this.repository.loadSnapshot(
        request.scope,
        request.subject,
        transaction,
      );
      const attributes = await this.attributeProvider.resolve(
        request,
        transaction,
      );
      const parsedAttributes =
        authorizationAttributeSnapshotSchema.safeParse(attributes);
      if (
        !parsedAttributes.success ||
        !isBoundedAuthorizationValue(parsedAttributes.data) ||
        !hasValidAttributeProvenance(request, parsedAttributes.data)
      ) {
        return decision(
          'INDETERMINATE',
          snapshot.revision,
          'EVALUATION_FAILED',
        );
      }

      return evaluateAuthorizationSnapshot(
        request,
        snapshot,
        parsedAttributes.data,
      );
    } catch {
      return decision('INDETERMINATE', 0, 'EVALUATION_FAILED');
    }
  }

  async createRole(
    principal: AuthorizationPrincipal,
    role: Omit<Role, 'version'>,
  ): Promise<Role> {
    validateRole(role);
    const created: Role = { ...role, version: 1 };
    return await this.transactionManager.transaction(
      role.scope,
      async (transaction) => {
        await this.requireAdministrativePermission(
          principal,
          role.scope,
          'authorization.role.create',
          role.id,
          transaction,
        );
        await this.requirePermissionSubset(
          principal,
          role.scope,
          role.permissions,
          transaction,
        );
        await this.repository.createRole(created, transaction);
        return created;
      },
    );
  }

  async updateRole(
    principal: AuthorizationPrincipal,
    role: Role,
    expectedVersion: number,
  ): Promise<Role> {
    validateRole(role);
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
      throw new AuthorizationError(
        'INVALID_POLICY',
        'Expected role version is invalid',
      );
    }
    const updated = { ...role, version: expectedVersion + 1 };
    return await this.transactionManager.transaction(
      role.scope,
      async (transaction) => {
        await this.requireAdministrativePermission(
          principal,
          role.scope,
          'authorization.role.update',
          role.id,
          transaction,
        );
        await this.requirePermissionSubset(
          principal,
          role.scope,
          role.permissions,
          transaction,
        );
        await this.repository.saveRole(updated, expectedVersion, transaction);
        return updated;
      },
    );
  }

  async assignRole(
    principal: AuthorizationPrincipal,
    assignment: Omit<RoleAssignment, 'version'>,
  ): Promise<RoleAssignment> {
    const created = {
      ...assignment,
      id: assignment.id || randomUUID(),
      version: 1,
    };
    validateAssignment(created);
    return await this.transactionManager.transaction(
      assignment.scope,
      async (transaction) => {
        await this.requireAdministrativePermission(
          principal,
          assignment.scope,
          'authorization.role.assign',
          assignment.roleId,
          transaction,
        );
        if (
          !(await this.scopeAccess.subjectCanAccessScope(
            assignment.subject,
            assignment.scope,
            transaction,
          ))
        ) {
          throw new AuthorizationError(
            'INVALID_SCOPE',
            'Assignment subject is not active in this scope',
          );
        }
        const role = await this.repository.findRole(
          assignment.roleId,
          assignment.scope,
          transaction,
        );
        if (!role || role.status !== 'ACTIVE') {
          throw new AuthorizationError(
            'INVALID_SCOPE',
            'Active role was not found in the requested scope',
          );
        }
        await this.requirePermissionSubset(
          principal,
          assignment.scope,
          role.permissions,
          transaction,
        );
        await this.repository.createRoleAssignment(created, transaction);
        return created;
      },
    );
  }

  async revokeAssignment(
    principal: AuthorizationPrincipal,
    assignmentId: string,
    scope: AuthorizationScope,
    expectedVersion: number,
  ): Promise<void> {
    await this.transactionManager.transaction(scope, async (transaction) => {
      await this.requireAdministrativePermission(
        principal,
        scope,
        'authorization.role.assign',
        assignmentId,
        transaction,
      );
      await this.repository.revokeRoleAssignment(
        assignmentId,
        scope,
        expectedVersion,
        transaction,
      );
    });
  }

  async createDraftPolicy(
    principal: AuthorizationPrincipal,
    policy: Omit<
      Parameters<AuthorizationRepository['createPolicy']>[0],
      'revision'
    >,
  ): Promise<void> {
    if (policy.status !== 'DRAFT') {
      throw new AuthorizationError(
        'INVALID_POLICY',
        'New policies must be drafts',
      );
    }
    validatePolicy(policy);
    await this.transactionManager.transaction(
      policy.scope,
      async (transaction) => {
        await this.requireAdministrativePermission(
          principal,
          policy.scope,
          'authorization.policy.create',
          policy.id,
          transaction,
        );
        await this.requirePermissionSubset(
          principal,
          policy.scope,
          policy.rules
            .filter((rule) => rule.effect === 'ALLOW')
            .map((rule) => ({
              id: rule.id,
              action: rule.action,
              resourceType: rule.resourceType,
              effect: rule.effect,
              ...(rule.condition ? { condition: rule.condition } : {}),
              ...(rule.constraints ? { constraints: rule.constraints } : {}),
            })),
          transaction,
        );
        await this.repository.createPolicy(
          { ...policy, revision: 1 },
          transaction,
        );
      },
    );
  }

  async activatePolicy(
    principal: AuthorizationPrincipal,
    policyId: string,
    scope: AuthorizationScope,
    expectedRevision: number,
  ): Promise<number> {
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) {
      throw new AuthorizationError(
        'INVALID_POLICY',
        'Expected policy revision is invalid',
      );
    }
    return await this.transactionManager.transaction(
      scope,
      async (transaction) => {
        await this.requireAdministrativePermission(
          principal,
          scope,
          'authorization.policy.activate',
          policyId,
          transaction,
        );
        return await this.repository.activatePolicy(
          policyId,
          scope,
          expectedRevision,
          transaction,
        );
      },
    );
  }

  async disablePolicy(
    principal: AuthorizationPrincipal,
    policyId: string,
    scope: AuthorizationScope,
    expectedRevision: number,
  ): Promise<number> {
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) {
      throw new AuthorizationError(
        'INVALID_POLICY',
        'Expected policy revision is invalid',
      );
    }
    return await this.transactionManager.transaction(
      scope,
      async (transaction) => {
        await this.requireAdministrativePermission(
          principal,
          scope,
          'authorization.policy.activate',
          policyId,
          transaction,
        );
        return await this.repository.disablePolicy(
          policyId,
          scope,
          expectedRevision,
          transaction,
        );
      },
    );
  }

  async revokeRelationship(
    principal: AuthorizationPrincipal,
    relationshipId: string,
    scope: AuthorizationScope,
    expectedVersion: number,
  ): Promise<void> {
    await this.transactionManager.transaction(scope, async (transaction) => {
      await this.requireAdministrativePermission(
        principal,
        scope,
        'authorization.relationship.manage',
        relationshipId,
        transaction,
      );
      await this.repository.revokeRelationship(
        relationshipId,
        scope,
        expectedVersion,
        transaction,
      );
    });
  }

  async createRelationship(
    principal: AuthorizationPrincipal,
    relationship: AuthorizationRelationship,
  ): Promise<void> {
    const parsed = authorizationRelationshipSchema.safeParse(relationship);
    if (
      !parsed.success ||
      relationship.subject.type !== 'HUMAN' ||
      relationship.status !== 'ACTIVE' ||
      (relationship.validFrom &&
        relationship.validUntil &&
        relationship.validUntil.getTime() <= relationship.validFrom.getTime())
    ) {
      throw new AuthorizationError(
        'INVALID_POLICY',
        'Relationship definition is invalid',
      );
    }
    const validRelationship = parsed.data;
    await this.transactionManager.transaction(
      validRelationship.resource.scope,
      async (transaction) => {
        await this.requireAdministrativePermission(
          principal,
          validRelationship.resource.scope,
          'authorization.relationship.manage',
          validRelationship.resource.id,
          transaction,
        );
        if (
          !(await this.scopeAccess.subjectCanAccessScope(
            validRelationship.subject,
            validRelationship.resource.scope,
            transaction,
          ))
        ) {
          throw new AuthorizationError(
            'INVALID_SCOPE',
            'Relationship subject is not active in this scope',
          );
        }
        await this.repository.createRelationship(
          validRelationship,
          transaction,
        );
      },
    );
  }

  private async requireAdministrativePermission(
    principal: AuthorizationPrincipal,
    scope: AuthorizationScope,
    action: string,
    resourceId: string | undefined,
    transaction: AuthorizationTransaction,
  ): Promise<void> {
    if (!isTrustedAuthorizationPrincipal(principal)) {
      throw new AuthorizationError(
        'UNTRUSTED_PRINCIPAL',
        'A trusted principal is required',
      );
    }
    const result = await this.authorizeWithin(
      {
        principal,
        actor: principal.actor,
        subject: principal.subject,
        action,
        resource: {
          type: 'authorization-resource',
          ...(resourceId ? { id: resourceId } : {}),
          scope,
        },
        scope,
        now: new Date(),
      },
      transaction,
    );
    if (result.effect !== 'PERMIT' || result.constraints.length > 0) {
      throw new AuthorizationError(
        'POLICY_CONFLICT',
        'Authorization administration is denied',
      );
    }
  }

  private async requirePermissionSubset(
    principal: AuthorizationPrincipal,
    scope: AuthorizationScope,
    candidatePermissions: readonly PermissionGrant[],
    transaction: AuthorizationTransaction,
  ): Promise<void> {
    if (!isTrustedAuthorizationPrincipal(principal)) {
      throw new AuthorizationError(
        'UNTRUSTED_PRINCIPAL',
        'A trusted principal is required',
      );
    }
    const snapshot = await this.repository.loadSnapshot(
      scope,
      principal.subject,
      transaction,
    );
    const rolesById = new Map(snapshot.roles.map((role) => [role.id, role]));
    const ownedPermissionKeys = new Set<string>();
    for (const assignment of snapshot.assignments) {
      if (
        assignment.status !== 'ACTIVE' ||
        assignment.subject.id !== principal.subject.id ||
        assignment.subject.type !== principal.subject.type ||
        !scopesEqual(assignment.scope, scope) ||
        !isWithinValidity(
          assignment.validFrom,
          assignment.validUntil,
          new Date(),
        )
      ) {
        continue;
      }
      const role = rolesById.get(assignment.roleId);
      if (
        !role ||
        role.status !== 'ACTIVE' ||
        !scopesEqual(role.scope, scope)
      ) {
        continue;
      }
      for (const permission of role.permissions) {
        ownedPermissionKeys.add(stablePermissionKey(permission));
      }
    }
    if (
      candidatePermissions.some(
        (permission) =>
          !ownedPermissionKeys.has(stablePermissionKey(permission)),
      )
    ) {
      throw new AuthorizationError(
        'POLICY_CONFLICT',
        'The actor cannot grant authority they do not hold',
      );
    }
  }
}

export function evaluateAuthorizationSnapshot(
  request: AuthorizationEvaluationRequest,
  snapshot: AuthorizationSnapshot,
  attributes: AuthorizationAttributeSnapshot,
): AuthorizationDecision {
  if (!Number.isSafeInteger(snapshot.revision) || snapshot.revision < 0) {
    return decision('INDETERMINATE', 0, 'EVALUATION_FAILED');
  }

  const rolesById = new Map(snapshot.roles.map((role) => [role.id, role]));
  const activeAssignments = snapshot.assignments.filter((assignment) =>
    isAssignmentActive(assignment, request),
  );
  const activePolicies = snapshot.policies.filter((policy) =>
    isPolicyActive(policy, request),
  );
  const grants: Array<PermissionGrant | PolicyRule> = [];

  for (const assignment of activeAssignments) {
    if (!scopesEqual(assignment.scope, request.scope)) {
      continue;
    }
    const role = rolesById.get(assignment.roleId);
    if (
      !role ||
      role.status !== 'ACTIVE' ||
      !scopesEqual(role.scope, request.scope)
    ) {
      continue;
    }
    grants.push(...role.permissions);
  }
  grants.push(...activePolicies.flatMap((policy) => policy.rules));

  let indeterminate = false;
  const applicable: Array<PermissionGrant | PolicyRule> = [];

  for (const grant of grants) {
    if (
      grant.action !== request.action ||
      grant.resourceType !== request.resource.type ||
      grant.resourceId !== request.resource.id
    ) {
      continue;
    }

    if ('relationshipType' in grant && grant.relationshipType) {
      const hasRelationship = snapshot.relationships.some(
        (relationship) =>
          relationship.type === grant.relationshipType &&
          relationship.status === 'ACTIVE' &&
          relationship.subject.type === request.subject.type &&
          relationship.subject.id === request.subject.id &&
          relationship.resource.type === request.resource.type &&
          relationship.resource.id === request.resource.id &&
          scopesEqual(relationship.resource.scope, request.scope) &&
          isWithinValidity(
            relationship.validFrom,
            relationship.validUntil,
            request.now,
          ),
      );
      if (!hasRelationship) {
        continue;
      }
    }

    if (grant.condition) {
      const condition = evaluateCondition(
        grant.condition,
        requestAttributes(attributes),
      );
      if (condition === 'INDETERMINATE') {
        indeterminate = true;
        continue;
      }
      if (condition === 'NO_MATCH') {
        continue;
      }
    }
    applicable.push(grant);
  }

  if (applicable.some((grant) => grant.effect === 'DENY')) {
    return decision('DENY', snapshot.revision, 'EXPLICIT_DENY');
  }
  if (indeterminate) {
    return decision('INDETERMINATE', snapshot.revision, 'EVALUATION_FAILED');
  }

  const allowed = applicable.filter((grant) => grant.effect === 'ALLOW');
  if (allowed.length === 0) {
    return decision('NOT_APPLICABLE', snapshot.revision, 'NO_APPLICABLE_GRANT');
  }

  return {
    effect: 'PERMIT',
    reasonCodes: ['PERMISSION_GRANTED'],
    policyRevision: snapshot.revision,
    constraints: combineConstraints(allowed),
    obligations: [],
    validUntil: null,
  };
}

function requestAttributes(
  attributes: AuthorizationAttributeSnapshot,
): Readonly<Record<string, AuthorizationValue>> {
  return {
    principal: attributes.principal.values,
    subject: attributes.subject.values,
    resource: attributes.resource.values,
    execution: attributes.execution.values,
  };
}

function hasValidAttributeProvenance(
  request: AuthorizationRequest,
  attributes: AuthorizationAttributeSnapshot,
): boolean {
  const principalValues = attributes.principal.values;
  const subjectValues = attributes.subject.values;
  const resourceValues = attributes.resource.values;
  const executionValues = attributes.execution.values;

  if (
    attributes.principal.provenance !== 'AUTHENTICATED_PRINCIPAL' ||
    principalValues.actorType !== request.principal.actor.type ||
    principalValues.accountId !== request.principal.actor.id ||
    principalValues.authenticationMethod !==
      request.principal.authenticationMethod ||
    principalValues.authenticatedAt !==
      request.principal.authenticatedAt.toISOString() ||
    principalValues.sessionVersion !== request.principal.sessionVersion ||
    (request.principal.scope.kind === 'WORKSPACE' &&
      principalValues.workspaceId !== request.principal.scope.workspaceId)
  ) {
    return false;
  }

  if (
    attributes.subject.provenance !== 'SERVER_DERIVED_SUBJECT' ||
    subjectValues.type !== request.subject.type ||
    subjectValues.id !== request.subject.id
  ) {
    return false;
  }

  if (
    attributes.resource.provenance !== 'VALIDATED_REQUEST_RESOURCE' ||
    resourceValues.type !== request.resource.type ||
    resourceValues.id !== request.resource.id ||
    resourceValues.scopeKind !== request.scope.kind ||
    (request.scope.kind === 'WORKSPACE' &&
      (resourceValues.workspaceId !== request.scope.workspaceId ||
        (request.scope.organizationId !== undefined &&
          resourceValues.organizationId !== request.scope.organizationId))) ||
    (request.scope.kind === 'ORGANIZATION' &&
      resourceValues.organizationId !== request.scope.organizationId)
  ) {
    return false;
  }

  return (
    attributes.execution.provenance === 'SERVER_DERIVED_EXECUTION_CONTEXT' &&
    typeof executionValues.origin === 'string' &&
    executionValues.origin.length > 0
  );
}

type AuthorizationEvaluationRequest = Omit<AuthorizationRequest, 'principal'>;

function combineConstraints(
  grants: readonly (PermissionGrant | PolicyRule)[],
): AuthorizationConstraint[] {
  const byGrant = grants.map((grant) => grant.constraints ?? []);
  const result: AuthorizationConstraint[] = [];

  if (
    byGrant.every((constraints) =>
      constraints.some((constraint) => constraint.kind === 'RECORD_FILTER'),
    )
  ) {
    const alternatives = byGrant.map((constraints) => {
      const terms = constraints
        .filter((constraint) => constraint.kind === 'RECORD_FILTER')
        .map((constraint) => constraint.expression);
      return terms.length === 1 ? terms[0] : { op: 'and' as const, terms };
    });
    result.push({
      kind: 'RECORD_FILTER',
      expression:
        alternatives.length === 1
          ? alternatives[0]
          : { op: 'or', terms: alternatives },
    });
  }

  for (const kind of [
    'FIELD_READ_ALLOWLIST',
    'FIELD_WRITE_ALLOWLIST',
    'FIELD_FILTER_ALLOWLIST',
    'FIELD_SORT_ALLOWLIST',
    'RELATION_ALLOWLIST',
    'FIELD_AGGREGATE_ALLOWLIST',
    'FIELD_GROUP_ALLOWLIST',
  ] as const) {
    if (
      !byGrant.every((constraints) =>
        constraints.some((constraint) => constraint.kind === kind),
      )
    ) {
      continue;
    }
    const values = byGrant.map((constraints) => {
      const lists: readonly string[][] = constraints.flatMap((constraint) => {
        if (kind === 'RELATION_ALLOWLIST' && constraint.kind === kind) {
          return [[...constraint.relationIds]];
        }
        if (kind === 'FIELD_READ_ALLOWLIST' && constraint.kind === kind) {
          return [[...constraint.fieldIds]];
        }
        if (kind === 'FIELD_WRITE_ALLOWLIST' && constraint.kind === kind) {
          return [[...constraint.fieldIds]];
        }
        if (kind === 'FIELD_FILTER_ALLOWLIST' && constraint.kind === kind) {
          return [[...constraint.fieldIds]];
        }
        if (kind === 'FIELD_SORT_ALLOWLIST' && constraint.kind === kind) {
          return [[...constraint.fieldIds]];
        }
        if (kind === 'FIELD_AGGREGATE_ALLOWLIST' && constraint.kind === kind) {
          return [[...constraint.fieldIds]];
        }
        if (kind === 'FIELD_GROUP_ALLOWLIST' && constraint.kind === kind) {
          return [[...constraint.fieldIds]];
        }
        return [];
      });
      return lists
        .slice(1)
        .reduce(
          (allowed, list) => allowed.filter((value) => list.includes(value)),
          [...(lists[0] ?? [])],
        );
    });
    const union = [...new Set(values.flat())];
    if (kind === 'RELATION_ALLOWLIST') {
      result.push({ kind, relationIds: union });
    } else {
      result.push({ kind, fieldIds: union });
    }
  }

  return result;
}

function isAssignmentActive(
  assignment: RoleAssignment,
  request: AuthorizationEvaluationRequest,
): boolean {
  return (
    assignment.status === 'ACTIVE' &&
    assignment.subject.type === request.subject.type &&
    assignment.subject.id === request.subject.id &&
    isWithinValidity(assignment.validFrom, assignment.validUntil, request.now)
  );
}

function isPolicyActive(
  policy: AuthorizationSnapshot['policies'][number],
  request: AuthorizationEvaluationRequest,
): boolean {
  return (
    policy.status === 'ACTIVE' &&
    scopesEqual(policy.scope, request.scope) &&
    isWithinValidity(policy.validFrom, policy.validUntil, request.now)
  );
}

function isWithinValidity(
  validFrom: Date | null,
  validUntil: Date | null,
  now: Date,
): boolean {
  return (
    (validFrom === null || validFrom.getTime() <= now.getTime()) &&
    (validUntil === null || validUntil.getTime() > now.getTime())
  );
}

function decision(
  effect: AuthorizationDecision['effect'],
  policyRevision: number,
  reason: AuthorizationDecision['reasonCodes'][number],
): AuthorizationDecision {
  return {
    effect,
    reasonCodes: [reason],
    policyRevision,
    constraints: [],
    obligations: [],
    validUntil: null,
  };
}

function stablePermissionKey(permission: PermissionGrant): string {
  return JSON.stringify({
    action: permission.action,
    resourceType: permission.resourceType,
    resourceId: permission.resourceId ?? null,
    effect: permission.effect,
    condition: permission.condition ?? null,
    constraints: permission.constraints ?? [],
  });
}

function validateRole(role: Omit<Role, 'version'> | Role): void {
  const candidate = { ...role, version: 'version' in role ? role.version : 1 };
  if (
    role.name.trim() !== role.name ||
    role.permissions.some(
      (permission) =>
        !isBoundedCondition(permission.condition) ||
        permission.constraints?.some(
          (constraint) =>
            constraint.kind === 'RECORD_FILTER' &&
            !isBoundedCondition(constraint.expression),
        ) ||
        permission.action === '*' ||
        permission.resourceType === '*' ||
        permission.action.includes('.*') ||
        permission.resourceType.includes('.*'),
    ) ||
    !roleSchema.safeParse(candidate).success
  ) {
    throw new AuthorizationError(
      'INVALID_POLICY',
      'Role definition is invalid',
    );
  }
}

function validateAssignment(assignment: RoleAssignment): void {
  if (
    !roleAssignmentSchema.safeParse(assignment).success ||
    assignment.status !== 'ACTIVE' ||
    (assignment.validFrom &&
      assignment.validUntil &&
      assignment.validUntil.getTime() <= assignment.validFrom.getTime())
  ) {
    throw new AuthorizationError('INVALID_SCOPE', 'Role assignment is invalid');
  }
}

function validatePolicy(
  policy: Omit<AuthorizationSnapshot['policies'][number], 'revision'>,
): void {
  if (
    policy.rules.some(
      (rule) =>
        !isBoundedCondition(rule.condition) ||
        rule.constraints?.some(
          (constraint) =>
            constraint.kind === 'RECORD_FILTER' &&
            !isBoundedCondition(constraint.expression),
        ),
    ) ||
    !policySchema.safeParse({ ...policy, revision: 1 }).success ||
    (policy.validFrom &&
      policy.validUntil &&
      policy.validUntil.getTime() <= policy.validFrom.getTime()) ||
    policy.rules.some(
      (rule) =>
        rule.action === '*' ||
        rule.resourceType === '*' ||
        rule.action.includes('.*') ||
        rule.resourceType.includes('.*'),
    )
  ) {
    throw new AuthorizationError(
      'INVALID_POLICY',
      'Policy definition is invalid',
    );
  }
}

function isBoundedCondition(condition: unknown): boolean {
  if (condition === undefined) {
    return true;
  }
  const pending: Array<{ value: unknown; depth: number }> = [
    { value: condition, depth: 0 },
  ];
  let visited = 0;
  while (pending.length > 0) {
    const current = pending.pop()!;
    visited += 1;
    if (visited > 64 || current.depth > 8) {
      return false;
    }
    if (
      current.value === null ||
      typeof current.value !== 'object' ||
      Array.isArray(current.value)
    ) {
      return false;
    }
    const node = current.value as Record<string, unknown>;
    if (node.op === 'and' || node.op === 'or') {
      if (
        !Array.isArray(node.terms) ||
        node.terms.length === 0 ||
        node.terms.length > 16
      ) {
        return false;
      }
      for (const term of node.terms) {
        pending.push({ value: term, depth: current.depth + 1 });
      }
    } else if (node.op === 'not') {
      pending.push({ value: node.term, depth: current.depth + 1 });
    } else if (
      ![
        'eq',
        'neq',
        'in',
        'notIn',
        'gt',
        'gte',
        'lt',
        'lte',
        'exists',
      ].includes(String(node.op)) ||
      !Array.isArray(node.path) ||
      node.path.length === 0 ||
      node.path.length > 8 ||
      (node.op === 'exists' && typeof node.value !== 'boolean') ||
      (node.op !== 'exists' && !isBoundedAuthorizationValue(node.value))
    ) {
      return false;
    }
  }
  return conditionExpressionSchema.safeParse(condition).success;
}

function isBoundedAuthorizationValue(value: unknown): boolean {
  const pending: Array<{ value: unknown; depth: number }> = [
    { value, depth: 0 },
  ];
  const seen = new WeakSet<object>();
  let visited = 0;
  while (pending.length > 0) {
    const current = pending.pop()!;
    visited += 1;
    if (visited > 256 || current.depth > 8) {
      return false;
    }
    if (
      current.value === null ||
      typeof current.value === 'boolean' ||
      (typeof current.value === 'number' && Number.isFinite(current.value)) ||
      (typeof current.value === 'string' && current.value.length <= 4096)
    ) {
      continue;
    }
    if (
      typeof current.value !== 'object' ||
      (Object.getPrototypeOf(current.value) !== Object.prototype &&
        Object.getPrototypeOf(current.value) !== null &&
        !Array.isArray(current.value)) ||
      seen.has(current.value)
    ) {
      return false;
    }
    seen.add(current.value);
    const entries = Array.isArray(current.value)
      ? current.value.map((entry) => [undefined, entry] as const)
      : Object.entries(current.value);
    if (entries.length > 64) {
      return false;
    }
    for (const [key, nested] of entries) {
      if (
        key !== undefined &&
        (key.length > 128 ||
          ['__proto__', 'constructor', 'prototype'].includes(key))
      ) {
        return false;
      }
      pending.push({ value: nested, depth: current.depth + 1 });
    }
  }
  return true;
}
