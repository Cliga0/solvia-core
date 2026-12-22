import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';

import {
  AuthorizationError,
  type AuthorizationRelationship,
  type AuthorizationRepository,
  type AuthorizationScope,
  type AuthorizationSnapshot,
  type AuthorizationTransaction,
  type AuthorizationConstraint,
  type ConditionExpression,
  type PermissionGrant,
  type Policy,
  type PolicyRule,
  type Role,
  type RoleAssignment,
  type Subject,
  scopeKey,
} from '@solvia/authorization';

import { getPostgresAuthorizationManager } from './postgres-authorization.transaction';

type ScopeRow = {
  scope_type: AuthorizationScope['kind'];
  organization_id: string | null;
  workspace_id: string | null;
};

type RoleRow = ScopeRow & {
  id: string;
  name: string;
  status: Role['status'];
  version: number;
};

type GrantRow = {
  id: string;
  role_id: string;
  action: string;
  resource_type: string;
  resource_id: string | null;
  effect: PermissionGrant['effect'];
  condition: ConditionExpression | null;
  constraints: readonly AuthorizationConstraint[];
};

type AssignmentRow = ScopeRow & {
  id: string;
  subject_type: Subject['type'];
  subject_id: string;
  role_id: string;
  status: RoleAssignment['status'];
  valid_from: Date | null;
  valid_until: Date | null;
  version: number;
};

type PolicyRow = ScopeRow & {
  id: string;
  status: Policy['status'];
  revision: number;
  valid_from: Date | null;
  valid_until: Date | null;
};

type PolicyRuleRow = {
  id: string;
  policy_id: string;
  action: string;
  resource_type: string;
  resource_id: string | null;
  effect: PolicyRule['effect'];
  relationship_type: PolicyRule['relationshipType'] | null;
  condition: ConditionExpression | null;
  constraints: readonly AuthorizationConstraint[];
};

type RelationshipRow = ScopeRow & {
  id: string;
  relationship_type: AuthorizationRelationship['type'];
  subject_type: Subject['type'];
  subject_id: string;
  resource_type: string;
  resource_id: string;
  status: AuthorizationRelationship['status'];
  valid_from: Date | null;
  valid_until: Date | null;
  version: number;
};

function mutationRows<T>(result: unknown): T[] {
  if (!Array.isArray(result)) {
    throw new AuthorizationError(
      'PERSISTENCE_ERROR',
      'PostgreSQL returned an invalid authorization mutation result',
    );
  }

  if (
    result.length === 2 &&
    Array.isArray(result[0]) &&
    typeof result[1] === 'number'
  ) {
    const rows = result[0] as T[];
    if (rows.length !== result[1]) {
      throw new AuthorizationError(
        'PERSISTENCE_ERROR',
        'PostgreSQL returned inconsistent authorization mutation counts',
      );
    }
    return rows;
  }

  return result as T[];
}

@Injectable()
export class PostgresAuthorizationRepository implements AuthorizationRepository {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async loadSnapshot(
    scope: AuthorizationScope,
    subject: Subject,
    transaction?: AuthorizationTransaction,
  ): Promise<AuthorizationSnapshot> {
    const load = async (
      manager: EntityManager,
    ): Promise<AuthorizationSnapshot> => {
      const resolvedScope = await this.normalizeScope(manager, scope);
      const scopeValues = scopeParameters(resolvedScope);
      const revisionRows = (await manager.query(
        `SELECT "revision" FROM "solvia_authorization"."authorization_scope_revision"
         WHERE "scope_key" = $1`,
        [scopeKey(resolvedScope)],
      )) as Array<{ revision: number }>;
      const roleRows = (await manager.query(
        `SELECT "id", "scope_type", "organization_id", "workspace_id", "name", "status", "version"
         FROM "solvia_authorization"."authorization_role"
         WHERE "scope_type" = $1 AND "organization_id" IS NOT DISTINCT FROM $2::uuid
           AND "workspace_id" IS NOT DISTINCT FROM $3::uuid`,
        scopeValues,
      )) as RoleRow[];
      const roleIds = roleRows.map((role) => role.id);
      const grantRows =
        roleIds.length === 0
          ? []
          : ((await manager.query(
              `SELECT "id", "role_id", "action", "resource_type", "resource_id", "effect", "condition", "constraints"
             FROM "solvia_authorization"."authorization_role_permission"
             WHERE "role_id" = ANY($1::uuid[])`,
              [roleIds],
            )) as GrantRow[]);
      const assignmentRows = (await manager.query(
        `SELECT "id", "subject_type", "subject_id", "role_id", "scope_type", "organization_id", "workspace_id",
                "status", "valid_from", "valid_until", "version"
         FROM "solvia_authorization"."authorization_role_assignment"
         WHERE "subject_type" = $1 AND "subject_id" = $2::uuid
           AND "scope_type" = $3 AND "organization_id" IS NOT DISTINCT FROM $4::uuid
           AND "workspace_id" IS NOT DISTINCT FROM $5::uuid`,
        [subject.type, subject.id, ...scopeValues],
      )) as AssignmentRow[];
      const policyRows = (await manager.query(
        `SELECT "id", "scope_type", "organization_id", "workspace_id", "status", "revision", "valid_from", "valid_until"
         FROM "solvia_authorization"."authorization_policy"
         WHERE "scope_type" = $1 AND "organization_id" IS NOT DISTINCT FROM $2::uuid
           AND "workspace_id" IS NOT DISTINCT FROM $3::uuid`,
        scopeValues,
      )) as PolicyRow[];
      const policyIds = policyRows.map((policy) => policy.id);
      const ruleRows =
        policyIds.length === 0
          ? []
          : ((await manager.query(
              `SELECT "id", "policy_id", "action", "resource_type", "resource_id", "effect", "relationship_type", "condition", "constraints"
             FROM "solvia_authorization"."authorization_policy_rule"
             WHERE "policy_id" = ANY($1::uuid[])`,
              [policyIds],
            )) as PolicyRuleRow[]);
      const relationshipRows = (await manager.query(
        `SELECT "id", "relationship_type", "subject_type", "subject_id", "resource_type", "resource_id",
                "scope_type", "organization_id", "workspace_id", "status", "valid_from", "valid_until", "version"
         FROM "solvia_authorization"."authorization_relationship"
         WHERE "subject_type" = $1 AND "subject_id" = $2::uuid
           AND "scope_type" = $3 AND "organization_id" IS NOT DISTINCT FROM $4::uuid
           AND "workspace_id" IS NOT DISTINCT FROM $5::uuid`,
        [subject.type, subject.id, ...scopeValues],
      )) as RelationshipRow[];

      return {
        revision: revisionRows[0]?.revision ?? 0,
        roles: roleRows.map((role) => ({
          id: role.id,
          scope: scopeFromRow(role),
          name: role.name,
          status: role.status,
          version: role.version,
          permissions: grantRows
            .filter((grant) => grant.role_id === role.id)
            .map(mapGrant),
        })),
        assignments: assignmentRows.map((assignment) => ({
          id: assignment.id,
          subject: {
            type: assignment.subject_type,
            id: assignment.subject_id,
          },
          roleId: assignment.role_id,
          scope: scopeFromRow(assignment),
          status: assignment.status,
          validFrom: assignment.valid_from,
          validUntil: assignment.valid_until,
          version: assignment.version,
        })),
        policies: policyRows.map((policy) => ({
          id: policy.id,
          scope: scopeFromRow(policy),
          status: policy.status,
          revision: policy.revision,
          validFrom: policy.valid_from,
          validUntil: policy.valid_until,
          rules: ruleRows
            .filter((rule) => rule.policy_id === policy.id)
            .map((rule) => ({
              id: rule.id,
              action: rule.action,
              resourceType: rule.resource_type,
              ...(rule.resource_id ? { resourceId: rule.resource_id } : {}),
              effect: rule.effect,
              ...(rule.condition ? { condition: rule.condition } : {}),
              constraints: rule.constraints ?? [],
              ...(rule.relationship_type
                ? { relationshipType: rule.relationship_type }
                : {}),
            })),
        })),
        relationships: relationshipRows.map((relationship) => ({
          id: relationship.id,
          type: relationship.relationship_type,
          subject: {
            type: relationship.subject_type,
            id: relationship.subject_id,
          },
          resource: {
            type: relationship.resource_type,
            id: relationship.resource_id,
            scope: scopeFromRow(relationship),
          },
          status: relationship.status,
          validFrom: relationship.valid_from,
          validUntil: relationship.valid_until,
          version: relationship.version,
        })),
      };
    };
    return transaction
      ? await load(getPostgresAuthorizationManager(transaction))
      : await this.dataSource.transaction('REPEATABLE READ', load);
  }

  async createRole(
    role: Role,
    transaction?: AuthorizationTransaction,
  ): Promise<void> {
    await this.withScopeTransaction(
      role.scope,
      transaction,
      async (manager) => {
        const scope = await this.normalizeScope(manager, role.scope);
        await manager.query(
          `INSERT INTO "solvia_authorization"."authorization_role"
         ("id", "scope_type", "organization_id", "workspace_id", "name", "status", "version")
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            role.id,
            ...scopeParameters(scope),
            role.name,
            role.status,
            role.version,
          ],
        );
        await this.replaceRolePermissions(manager, role.id, role.permissions);
        await this.advanceRevision(manager, scope);
      },
    );
  }

  async findRole(
    roleId: string,
    scope: AuthorizationScope,
    transaction?: AuthorizationTransaction,
  ): Promise<Role | null> {
    const find = async (manager: EntityManager): Promise<Role | null> => {
      const resolvedScope = await this.normalizeScope(manager, scope);
      const rows = (await manager.query(
        `SELECT "id", "scope_type", "organization_id", "workspace_id", "name", "status", "version"
         FROM "solvia_authorization"."authorization_role"
         WHERE "id" = $1 AND "scope_type" = $2 AND "organization_id" IS NOT DISTINCT FROM $3::uuid
           AND "workspace_id" IS NOT DISTINCT FROM $4::uuid`,
        [roleId, ...scopeParameters(resolvedScope)],
      )) as RoleRow[];
      const row = rows[0];
      if (!row) {
        return null;
      }
      const grants = (await manager.query(
        `SELECT "id", "role_id", "action", "resource_type", "resource_id", "effect", "condition", "constraints"
         FROM "solvia_authorization"."authorization_role_permission" WHERE "role_id" = $1`,
        [roleId],
      )) as GrantRow[];
      return {
        id: row.id,
        scope: scopeFromRow(row),
        name: row.name,
        status: row.status,
        version: row.version,
        permissions: grants.map(mapGrant),
      };
    };
    return transaction
      ? await find(getPostgresAuthorizationManager(transaction))
      : await this.dataSource.transaction('REPEATABLE READ', find);
  }

  async saveRole(
    role: Role,
    expectedVersion: number,
    transaction?: AuthorizationTransaction,
  ): Promise<void> {
    await this.withScopeTransaction(
      role.scope,
      transaction,
      async (manager) => {
        const scope = await this.normalizeScope(manager, role.scope);
        const rows = mutationRows<{ version: number }>(
          await manager.query(
            `UPDATE "solvia_authorization"."authorization_role"
         SET "name" = $5, "status" = $6, "version" = "version" + 1, "updated_at" = now()
         WHERE "id" = $1 AND "scope_type" = $2 AND "organization_id" IS NOT DISTINCT FROM $3::uuid
           AND "workspace_id" IS NOT DISTINCT FROM $4::uuid AND "version" = $7
         RETURNING "version"`,
            [
              role.id,
              ...scopeParameters(scope),
              role.name,
              role.status,
              expectedVersion,
            ],
          ),
        );
        if (rows.length !== 1 || rows[0].version !== role.version) {
          throw new AuthorizationError(
            'POLICY_CONFLICT',
            'Role version conflict',
          );
        }
        await this.replaceRolePermissions(manager, role.id, role.permissions);
        await this.advanceRevision(manager, scope);
      },
    );
  }

  async createRoleAssignment(
    assignment: RoleAssignment,
    transaction?: AuthorizationTransaction,
  ): Promise<void> {
    await this.withScopeTransaction(
      assignment.scope,
      transaction,
      async (manager) => {
        const scope = await this.normalizeScope(manager, assignment.scope);
        await manager.query(
          `INSERT INTO "solvia_authorization"."authorization_role_assignment"
         ("id", "subject_type", "subject_id", "account_id", "role_id", "scope_type", "organization_id", "workspace_id",
          "status", "valid_from", "valid_until", "version")
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
          [
            assignment.id,
            assignment.subject.type,
            assignment.subject.id,
            assignment.subject.type === 'HUMAN' ? assignment.subject.id : null,
            assignment.roleId,
            ...scopeParameters(scope),
            assignment.status,
            assignment.validFrom,
            assignment.validUntil,
            assignment.version,
          ],
        );
        await this.advanceRevision(manager, scope);
      },
    );
  }

  async revokeRoleAssignment(
    assignmentId: string,
    scope: AuthorizationScope,
    expectedVersion: number,
    transaction?: AuthorizationTransaction,
  ): Promise<void> {
    await this.withScopeTransaction(scope, transaction, async (manager) => {
      scope = await this.normalizeScope(manager, scope);
      const rows = mutationRows<{ id: string }>(
        await manager.query(
          `UPDATE "solvia_authorization"."authorization_role_assignment"
         SET "status" = 'REVOKED', "version" = "version" + 1, "updated_at" = now()
         WHERE "id" = $1 AND "scope_type" = $2 AND "organization_id" IS NOT DISTINCT FROM $3::uuid
           AND "workspace_id" IS NOT DISTINCT FROM $4::uuid AND "status" = 'ACTIVE' AND "version" = $5
         RETURNING "id"`,
          [assignmentId, ...scopeParameters(scope), expectedVersion],
        ),
      );
      if (rows.length !== 1) {
        throw new AuthorizationError(
          'POLICY_CONFLICT',
          'Role assignment version conflict',
        );
      }
      await this.advanceRevision(manager, scope);
    });
  }

  async createPolicy(
    policy: Policy,
    transaction?: AuthorizationTransaction,
  ): Promise<void> {
    await this.withScopeTransaction(
      policy.scope,
      transaction,
      async (manager) => {
        const scope = await this.normalizeScope(manager, policy.scope);
        await manager.query(
          `INSERT INTO "solvia_authorization"."authorization_policy"
         ("id", "scope_type", "organization_id", "workspace_id", "status", "revision", "valid_from", "valid_until")
         VALUES ($1, $2, $3, $4, 'DRAFT', $5, $6, $7)`,
          [
            policy.id,
            ...scopeParameters(scope),
            policy.revision,
            policy.validFrom,
            policy.validUntil,
          ],
        );
        for (const rule of policy.rules) {
          await manager.query(
            `INSERT INTO "solvia_authorization"."authorization_policy_rule"
           ("id", "policy_id", "action", "resource_type", "resource_id", "effect", "relationship_type", "condition", "constraints")
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb)`,
            [
              rule.id,
              policy.id,
              rule.action,
              rule.resourceType,
              rule.resourceId ?? null,
              rule.effect,
              rule.relationshipType ?? null,
              rule.condition ? JSON.stringify(rule.condition) : null,
              JSON.stringify(rule.constraints ?? []),
            ],
          );
        }
        await this.advanceRevision(manager, scope);
      },
    );
  }

  async activatePolicy(
    policyId: string,
    scope: AuthorizationScope,
    expectedRevision: number,
    transaction?: AuthorizationTransaction,
  ): Promise<number> {
    return await this.withScopeTransaction(
      scope,
      transaction,
      async (manager) => {
        scope = await this.normalizeScope(manager, scope);
        const ruleCount = (await manager.query(
          `SELECT count(*)::integer AS "count" FROM "solvia_authorization"."authorization_policy_rule"
         WHERE "policy_id" = $1`,
          [policyId],
        )) as Array<{ count: number }>;
        if ((ruleCount[0]?.count ?? 0) < 1) {
          throw new AuthorizationError(
            'INVALID_POLICY',
            'An empty policy cannot be activated',
          );
        }
        const rows = mutationRows<{ revision: number }>(
          await manager.query(
            `UPDATE "solvia_authorization"."authorization_policy"
         SET "status" = 'ACTIVE', "revision" = "revision" + 1, "updated_at" = now()
         WHERE "id" = $1 AND "scope_type" = $2 AND "organization_id" IS NOT DISTINCT FROM $3::uuid
           AND "workspace_id" IS NOT DISTINCT FROM $4::uuid AND "status" = 'DRAFT' AND "revision" = $5
         RETURNING "revision"`,
            [policyId, ...scopeParameters(scope), expectedRevision],
          ),
        );
        if (rows.length !== 1) {
          throw new AuthorizationError(
            'POLICY_CONFLICT',
            'Policy revision conflict',
          );
        }
        await this.advanceRevision(manager, scope);
        return rows[0].revision;
      },
    );
  }

  async disablePolicy(
    policyId: string,
    scope: AuthorizationScope,
    expectedRevision: number,
    transaction?: AuthorizationTransaction,
  ): Promise<number> {
    return await this.withScopeTransaction(
      scope,
      transaction,
      async (manager) => {
        scope = await this.normalizeScope(manager, scope);
        const rows = mutationRows<{ revision: number }>(
          await manager.query(
            `UPDATE "solvia_authorization"."authorization_policy"
         SET "status" = 'DISABLED', "revision" = "revision" + 1, "updated_at" = now()
         WHERE "id" = $1 AND "scope_type" = $2 AND "organization_id" IS NOT DISTINCT FROM $3::uuid
           AND "workspace_id" IS NOT DISTINCT FROM $4::uuid AND "status" = 'ACTIVE' AND "revision" = $5
         RETURNING "revision"`,
            [policyId, ...scopeParameters(scope), expectedRevision],
          ),
        );
        if (rows.length !== 1) {
          throw new AuthorizationError(
            'POLICY_CONFLICT',
            'Policy revision conflict',
          );
        }
        await this.advanceRevision(manager, scope);
        return rows[0].revision;
      },
    );
  }

  async revokeRelationship(
    relationshipId: string,
    scope: AuthorizationScope,
    expectedVersion: number,
    transaction?: AuthorizationTransaction,
  ): Promise<void> {
    await this.withScopeTransaction(scope, transaction, async (manager) => {
      scope = await this.normalizeScope(manager, scope);
      const rows = mutationRows<{ id: string }>(
        await manager.query(
          `UPDATE "solvia_authorization"."authorization_relationship"
         SET "status" = 'REVOKED', "version" = "version" + 1, "updated_at" = now()
         WHERE "id" = $1 AND "scope_type" = $2 AND "organization_id" IS NOT DISTINCT FROM $3::uuid
           AND "workspace_id" IS NOT DISTINCT FROM $4::uuid AND "status" = 'ACTIVE' AND "version" = $5
         RETURNING "id"`,
          [relationshipId, ...scopeParameters(scope), expectedVersion],
        ),
      );
      if (rows.length !== 1) {
        throw new AuthorizationError(
          'POLICY_CONFLICT',
          'Relationship version conflict',
        );
      }
      await this.advanceRevision(manager, scope);
    });
  }

  async createRelationship(
    relationship: AuthorizationRelationship,
    transaction?: AuthorizationTransaction,
  ): Promise<void> {
    await this.withScopeTransaction(
      relationship.resource.scope,
      transaction,
      async (manager) => {
        const scope = await this.normalizeScope(
          manager,
          relationship.resource.scope,
        );
        await manager.query(
          `INSERT INTO "solvia_authorization"."authorization_relationship"
         ("id", "relationship_type", "subject_type", "subject_id", "account_id", "resource_type", "resource_id",
          "scope_type", "organization_id", "workspace_id", "status", "valid_from", "valid_until", "version")
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
          [
            relationship.id,
            relationship.type,
            relationship.subject.type,
            relationship.subject.id,
            relationship.subject.type === 'HUMAN'
              ? relationship.subject.id
              : null,
            relationship.resource.type,
            relationship.resource.id,
            ...scopeParameters(scope),
            relationship.status,
            relationship.validFrom,
            relationship.validUntil,
            relationship.version,
          ],
        );
        await this.advanceRevision(manager, scope);
      },
    );
  }

  private async replaceRolePermissions(
    manager: EntityManager,
    roleId: string,
    permissions: readonly PermissionGrant[],
  ): Promise<void> {
    await manager.query(
      `DELETE FROM "solvia_authorization"."authorization_role_permission" WHERE "role_id" = $1`,
      [roleId],
    );
    for (const permission of permissions) {
      await manager.query(
        `INSERT INTO "solvia_authorization"."authorization_role_permission"
         ("id", "role_id", "action", "resource_type", "resource_id", "effect", "condition", "constraints")
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb)`,
        [
          permission.id,
          roleId,
          permission.action,
          permission.resourceType,
          permission.resourceId ?? null,
          permission.effect,
          permission.condition ? JSON.stringify(permission.condition) : null,
          JSON.stringify(permission.constraints ?? []),
        ],
      );
    }
  }

  private async advanceRevision(
    manager: EntityManager,
    scope: AuthorizationScope,
  ): Promise<void> {
    await manager.query(
      `INSERT INTO "solvia_authorization"."authorization_scope_revision"
       ("scope_key", "scope_type", "organization_id", "workspace_id", "revision")
       VALUES ($1, $2, $3, $4, 1)
       ON CONFLICT ("scope_key") DO UPDATE
       SET "revision" = "solvia_authorization"."authorization_scope_revision"."revision" + 1`,
      [scopeKey(scope), ...scopeParameters(scope)],
    );
  }

  private async withScopeTransaction<T>(
    scope: AuthorizationScope,
    transaction: AuthorizationTransaction | undefined,
    work: (manager: EntityManager) => Promise<T>,
  ): Promise<T> {
    if (transaction) {
      return await work(getPostgresAuthorizationManager(transaction));
    }
    return await this.dataSource.transaction(async (manager) => {
      const resolvedScope = await this.normalizeScope(manager, scope);
      await manager.query(
        'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
        [scopeKey(resolvedScope)],
      );
      return await work(manager);
    });
  }

  private async normalizeScope(
    manager: EntityManager,
    scope: AuthorizationScope,
  ): Promise<AuthorizationScope> {
    if (scope.kind !== 'WORKSPACE') {
      return scope;
    }
    const rows = (await manager.query(
      `SELECT "organization_id" FROM "solvia_identity"."workspace" WHERE "id" = $1`,
      [scope.workspaceId],
    )) as Array<{ organization_id: string }>;
    const organizationId = rows[0]?.organization_id;
    if (
      !organizationId ||
      (scope.organizationId && scope.organizationId !== organizationId)
    ) {
      throw new AuthorizationError(
        'INVALID_SCOPE',
        'Workspace scope is invalid',
      );
    }
    return {
      kind: 'WORKSPACE',
      organizationId,
      workspaceId: scope.workspaceId,
    };
  }
}

function scopeParameters(
  scope: AuthorizationScope,
): [string, string | null, string | null] {
  switch (scope.kind) {
    case 'PLATFORM':
      return ['PLATFORM', null, null];
    case 'ORGANIZATION':
      return ['ORGANIZATION', scope.organizationId, null];
    case 'WORKSPACE':
      return ['WORKSPACE', scope.organizationId ?? null, scope.workspaceId];
  }
}

function scopeFromRow(row: ScopeRow): AuthorizationScope {
  switch (row.scope_type) {
    case 'PLATFORM':
      return { kind: 'PLATFORM' };
    case 'ORGANIZATION':
      if (!row.organization_id) {
        throw new AuthorizationError(
          'PERSISTENCE_ERROR',
          'Stored authorization scope is invalid',
        );
      }
      return { kind: 'ORGANIZATION', organizationId: row.organization_id };
    case 'WORKSPACE':
      if (!row.workspace_id) {
        throw new AuthorizationError(
          'PERSISTENCE_ERROR',
          'Stored authorization scope is invalid',
        );
      }
      return {
        kind: 'WORKSPACE',
        ...(row.organization_id ? { organizationId: row.organization_id } : {}),
        workspaceId: row.workspace_id,
      };
  }
}

function mapGrant(row: GrantRow): PermissionGrant {
  return {
    id: row.id,
    action: row.action,
    resourceType: row.resource_type,
    ...(row.resource_id ? { resourceId: row.resource_id } : {}),
    effect: row.effect,
    ...(row.condition ? { condition: row.condition } : {}),
    constraints: row.constraints ?? [],
  };
}
