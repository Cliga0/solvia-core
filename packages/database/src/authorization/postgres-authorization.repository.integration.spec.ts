import 'reflect-metadata';

import { createHash, randomUUID } from 'node:crypto';
import {
  AuthorizationEngine,
  AuthorizationError,
  createHumanAuthorizationPrincipal,
  type AuthorizationScope,
} from '@solvia/authorization';
import {
  AuthenticationService,
  type PasswordHasher,
  IdentityAccessService,
} from '@solvia/identity-access';
import { DataSource } from 'typeorm';

import { CreateMetadataEngine1710000000000 } from '../migrations/1710000000000-CreateMetadataEngine';
import { RemoveRedundantMetadataFieldIndex1710000001000 } from '../migrations/1710000001000-RemoveRedundantMetadataFieldIndex';
import { CreateRecordEngineInfrastructure1710000002000 } from '../migrations/1710000002000-CreateRecordEngineInfrastructure';
import { ProtectRecordMetadataReferences1710000003000 } from '../migrations/1710000003000-ProtectRecordMetadataReferences';
import { CreateIdentityAccessCore1710000004000 } from '../migrations/1710000004000-CreateIdentityAccessCore';
import { CreateAuthenticationSessions1710000005000 } from '../migrations/1710000005000-CreateAuthenticationSessions';
import { CreateAuthorizationEngine1710000006000 } from '../migrations/1710000006000-CreateAuthorizationEngine';
import { AddAuthorizationResourceBindings1710000007000 } from '../migrations/1710000007000-AddAuthorizationResourceBindings';
import {
  AccountEmailEntity,
  AccountEntity,
  OrganizationEntity,
  OrganizationMembershipEntity,
  WorkspaceEntity,
  WorkspaceMembershipEntity,
} from '../identity-access/identity-access.entities';
import {
  PostgresAccountRepository,
  PostgresMembershipRepository,
  PostgresOrganizationRepository,
  PostgresWorkspaceRepository,
} from '../identity-access/postgres-identity-access.repository';
import { PostgresIdentityAccessTransactionManager } from '../identity-access/postgres-identity-access.transaction';
import { PostgresAuthenticationRepository } from '../authentication/postgres-authentication.repository';
import { PostgresAuthenticationTransactionManager } from '../authentication/postgres-authentication.transaction';
import { PostgresAuthorizationTransactionManager } from './postgres-authorization.transaction';
import {
  AuthSessionEntity,
  AuthenticationRateLimitEntity,
  PasswordCredentialEntity,
  RefreshTokenEntity,
} from '../identity-access/authentication.entities';
import {
  AuthorizationPolicyEntity,
  AuthorizationPolicyRuleEntity,
  AuthorizationRelationshipEntity,
  AuthorizationRoleAssignmentEntity,
  AuthorizationRoleEntity,
  AuthorizationRolePermissionEntity,
  AuthorizationScopeRevisionEntity,
} from './authorization.entities';
import {
  assertSafeAuthorizationTestDatabaseUrl,
  assertVerifiedAuthorizationTestConnection,
} from './authorization-test-database';
import { PostgresAuthorizationRepository } from './postgres-authorization.repository';
import { PostgresAuthorizationScopeAccess } from './postgres-authorization-scope-access';

const databaseUrl = process.env.AUTHORIZATION_TEST_DATABASE_URL;
const integrationDescribe = databaseUrl ? describe : describe.skip;

class IntegrationPasswordHasher implements PasswordHasher {
  async hash(password: string): Promise<string> {
    const digest = createHash('sha256').update(password).digest('base64url');
    return `$argon2id$v=19$m=65536,t=3,p=4$authorization-test$${digest}`;
  }

  async verify(password: string, passwordHash: string): Promise<boolean> {
    return (await this.hash(password)) === passwordHash;
  }

  needsRehash(): boolean {
    return false;
  }

  async verifyDummy(): Promise<void> {}
}

integrationDescribe('authorization PostgreSQL integration', () => {
  let dataSource: DataSource;
  let repository: PostgresAuthorizationRepository;
  let scopeAccess: PostgresAuthorizationScopeAccess;
  let identity: IdentityAccessService;
  let authentication: AuthenticationService;
  let authorizationTransactions: PostgresAuthorizationTransactionManager;

  beforeAll(async () => {
    const url = assertSafeAuthorizationTestDatabaseUrl(databaseUrl!);
    dataSource = new DataSource({
      type: 'postgres',
      url: url.toString(),
      entities: [
        AccountEntity,
        AccountEmailEntity,
        OrganizationEntity,
        WorkspaceEntity,
        OrganizationMembershipEntity,
        WorkspaceMembershipEntity,
        PasswordCredentialEntity,
        AuthSessionEntity,
        RefreshTokenEntity,
        AuthenticationRateLimitEntity,
        AuthorizationRoleEntity,
        AuthorizationRolePermissionEntity,
        AuthorizationRoleAssignmentEntity,
        AuthorizationPolicyEntity,
        AuthorizationPolicyRuleEntity,
        AuthorizationRelationshipEntity,
        AuthorizationScopeRevisionEntity,
      ],
      migrations: [
        CreateMetadataEngine1710000000000,
        RemoveRedundantMetadataFieldIndex1710000001000,
        CreateRecordEngineInfrastructure1710000002000,
        ProtectRecordMetadataReferences1710000003000,
        CreateIdentityAccessCore1710000004000,
        CreateAuthenticationSessions1710000005000,
        CreateAuthorizationEngine1710000006000,
        AddAuthorizationResourceBindings1710000007000,
      ],
      migrationsTableName: 'solvia_migrations',
      synchronize: false,
      migrationsRun: false,
      extra: { max: 8 },
    });
    await dataSource.initialize();
    try {
      const rows = (await dataSource.query(
        `SELECT current_database() AS "databaseName",
                inet_server_addr()::text AS "serverAddress",
                inet_client_addr()::text AS "clientAddress"`,
      )) as Array<{
        databaseName: string;
        serverAddress: string | null;
        clientAddress: string | null;
      }>;
      assertVerifiedAuthorizationTestConnection(rows[0]);
      await dataSource.runMigrations({ transaction: 'all' });
      await expect(
        dataSource.runMigrations({ transaction: 'all' }),
      ).resolves.toEqual([]);
    } catch (error) {
      await dataSource.destroy();
      throw error;
    }

    identity = new IdentityAccessService(
      new PostgresIdentityAccessTransactionManager(dataSource),
      new PostgresAccountRepository(),
      new PostgresOrganizationRepository(),
      new PostgresWorkspaceRepository(),
      new PostgresMembershipRepository(),
    );
    const authenticationRepository = new PostgresAuthenticationRepository(
      dataSource,
    );
    authentication = new AuthenticationService(
      new PostgresAuthenticationTransactionManager(dataSource),
      authenticationRepository,
      new IntegrationPasswordHasher(),
      authenticationRepository,
      { rateLimitHmacKey: 'authorization-integration-key-at-least-32-bytes' },
    );
    repository = new PostgresAuthorizationRepository(dataSource);
    scopeAccess = new PostgresAuthorizationScopeAccess(dataSource);
    authorizationTransactions = new PostgresAuthorizationTransactionManager(
      dataSource,
    );
  });

  afterAll(async () => {
    if (dataSource?.isInitialized) {
      await dataSource.destroy();
    }
  });

  it('persists scoped roles, assignments, policy revisions and relationships atomically', async () => {
    const account = await identity.createAccount(
      `authz-${randomUUID()}@example.test`,
    );
    await identity.verifyAccountEmail(account.id, account.primaryEmailId);
    const organization = await identity.createOrganization(
      `org-${randomUUID()}`,
    );
    const workspace = await identity.createWorkspace(
      organization.id,
      `ws-${randomUUID()}`,
    );
    await identity.addWorkspaceMembership(account.id, workspace.id);
    const scope: AuthorizationScope = {
      kind: 'WORKSPACE',
      organizationId: organization.id,
      workspaceId: workspace.id,
    };
    const roleId = randomUUID();
    const grantId = randomUUID();
    const role = {
      id: roleId,
      scope,
      name: `reader-${randomUUID()}`,
      status: 'ACTIVE' as const,
      version: 1,
      permissions: [
        {
          id: grantId,
          action: 'record.read',
          resourceType: 'object',
          effect: 'ALLOW' as const,
        },
      ],
    };
    await repository.createRole(role);
    const assignment = {
      id: randomUUID(),
      subject: { type: 'HUMAN' as const, id: account.id },
      roleId,
      scope,
      status: 'ACTIVE' as const,
      validFrom: null,
      validUntil: null,
      version: 1,
    };
    await repository.createRoleAssignment(assignment);
    await expect(
      repository.createRoleAssignment({ ...assignment, id: randomUUID() }),
    ).rejects.toBeDefined();

    const snapshot = await repository.loadSnapshot(scope, assignment.subject);
    expect(snapshot.revision).toBe(2);
    expect(snapshot.roles[0]?.permissions).toMatchObject([
      { id: grantId, action: 'record.read', effect: 'ALLOW' },
    ]);
    expect(snapshot.assignments[0]?.id).toBe(assignment.id);
    await expect(
      scopeAccess.subjectCanAccessScope(assignment.subject, scope),
    ).resolves.toBe(true);
    await expect(
      scopeAccess.subjectCanAccessScope(assignment.subject, {
        kind: 'WORKSPACE',
        organizationId: randomUUID(),
        workspaceId: workspace.id,
      }),
    ).resolves.toBe(false);

    const policyId = randomUUID();
    await repository.createPolicy({
      id: policyId,
      scope,
      status: 'DRAFT',
      revision: 1,
      validFrom: null,
      validUntil: null,
      rules: [
        {
          id: randomUUID(),
          action: 'record.delete',
          resourceType: 'object',
          effect: 'DENY',
        },
      ],
    });
    const draftPolicy = (await dataSource.query(
      `SELECT "status", "revision"
       FROM "solvia_authorization"."authorization_policy"
       WHERE "id" = $1 AND "workspace_id" = $2`,
      [policyId, workspace.id],
    )) as Array<{ status: string; revision: number }>;
    expect(draftPolicy).toEqual([{ status: 'DRAFT', revision: 1 }]);

    await expect(repository.activatePolicy(policyId, scope, 1)).resolves.toBe(
      2,
    );
    const activePolicy = (await dataSource.query(
      `SELECT "status", "revision"
       FROM "solvia_authorization"."authorization_policy"
       WHERE "id" = $1 AND "workspace_id" = $2`,
      [policyId, workspace.id],
    )) as Array<{ status: string; revision: number }>;
    expect(activePolicy).toEqual([{ status: 'ACTIVE', revision: 2 }]);

    await expect(
      repository.disablePolicy(policyId, scope, 1),
    ).rejects.toMatchObject({ code: 'POLICY_CONFLICT' });
    await expect(
      repository.loadSnapshot(scope, assignment.subject),
    ).resolves.toMatchObject({ revision: 4 });
    await expect(repository.disablePolicy(policyId, scope, 2)).resolves.toBe(3);
    const activated = await repository.loadSnapshot(scope, assignment.subject);
    expect(activated.revision).toBe(5);
    expect(activated.policies).toMatchObject([
      { id: policyId, status: 'DISABLED', revision: 3 },
    ]);

    const emptyPolicyId = randomUUID();
    await repository.createPolicy({
      id: emptyPolicyId,
      scope,
      status: 'DRAFT',
      revision: 1,
      validFrom: null,
      validUntil: null,
      rules: [],
    });
    await expect(
      repository.activatePolicy(emptyPolicyId, scope, 1),
    ).rejects.toMatchObject({ code: 'INVALID_POLICY' });

    const relationship = {
      id: randomUUID(),
      type: 'OWNS' as const,
      subject: assignment.subject,
      resource: { type: 'asset', id: randomUUID(), scope },
      status: 'ACTIVE' as const,
      validFrom: null,
      validUntil: null,
      version: 1,
    };
    await repository.createRelationship(relationship);
    await expect(
      repository.createRelationship({ ...relationship, id: randomUUID() }),
    ).rejects.toBeDefined();
    const withRelationship = await repository.loadSnapshot(
      scope,
      assignment.subject,
    );
    expect(withRelationship.relationships).toHaveLength(1);
    await repository.revokeRelationship(relationship.id, scope, 1);
    const afterRevoke = await repository.loadSnapshot(
      scope,
      assignment.subject,
    );
    expect(afterRevoke.relationships[0]?.status).toBe('REVOKED');
    expect(afterRevoke.revision).toBe(8);

    await repository.revokeRoleAssignment(assignment.id, scope, 1);
    await repository.createRoleAssignment({ ...assignment, id: randomUUID() });
    expect(
      (await repository.loadSnapshot(scope, assignment.subject)).revision,
    ).toBe(10);
  });

  it('isolates authorization state by workspace and rejects cross-scope role references', async () => {
    const account = await identity.createAccount(
      `authz-scope-${randomUUID()}@example.test`,
    );
    await identity.verifyAccountEmail(account.id, account.primaryEmailId);
    const organization = await identity.createOrganization(
      `org-${randomUUID()}`,
    );
    const firstWorkspace = await identity.createWorkspace(
      organization.id,
      `ws-${randomUUID()}`,
    );
    const secondWorkspace = await identity.createWorkspace(
      organization.id,
      `ws-${randomUUID()}`,
    );
    await identity.addWorkspaceMembership(account.id, firstWorkspace.id);
    await identity.addWorkspaceMembership(account.id, secondWorkspace.id);
    const firstScope: AuthorizationScope = {
      kind: 'WORKSPACE',
      organizationId: organization.id,
      workspaceId: firstWorkspace.id,
    };
    const secondScope: AuthorizationScope = {
      kind: 'WORKSPACE',
      organizationId: organization.id,
      workspaceId: secondWorkspace.id,
    };
    const role = {
      id: randomUUID(),
      scope: firstScope,
      name: `isolated-${randomUUID()}`,
      status: 'ACTIVE' as const,
      version: 1,
      permissions: [],
    };
    await repository.createRole(role);

    await expect(
      repository.loadSnapshot(secondScope, {
        type: 'HUMAN',
        id: account.id,
      }),
    ).resolves.toMatchObject({ roles: [], assignments: [], policies: [] });
    await expect(
      repository.createRoleAssignment({
        id: randomUUID(),
        subject: { type: 'HUMAN', id: account.id },
        roleId: role.id,
        scope: secondScope,
        status: 'ACTIVE',
        validFrom: null,
        validUntil: null,
        version: 1,
      }),
    ).rejects.toBeDefined();

    await expect(
      dataSource.query(
        `INSERT INTO "solvia_authorization"."authorization_role"
         ("id", "scope_type", "organization_id", "workspace_id", "name", "status", "version")
         VALUES ($1, 'WORKSPACE', $2, $3, $4, 'ACTIVE', 1)`,
        [
          randomUUID(),
          randomUUID(),
          firstWorkspace.id,
          `invalid-${randomUUID()}`,
        ],
      ),
    ).rejects.toMatchObject({ driverError: { code: '23503' } });
  });

  it('rolls back role creation and scope revision together', async () => {
    const organization = await identity.createOrganization(
      `org-${randomUUID()}`,
    );
    const workspace = await identity.createWorkspace(
      organization.id,
      `ws-${randomUUID()}`,
    );
    const scope: AuthorizationScope = {
      kind: 'WORKSPACE',
      organizationId: organization.id,
      workspaceId: workspace.id,
    };
    const role = {
      id: randomUUID(),
      scope,
      name: `rollback-${randomUUID()}`,
      status: 'ACTIVE' as const,
      version: 1,
      permissions: [],
    };

    await expect(
      authorizationTransactions.transaction(scope, async (transaction) => {
        await repository.createRole(role, transaction);
        throw new Error('force transaction rollback');
      }),
    ).rejects.toThrow('force transaction rollback');
    await expect(repository.findRole(role.id, scope)).resolves.toBeNull();
    await expect(
      repository.loadSnapshot(scope, { type: 'HUMAN', id: randomUUID() }),
    ).resolves.toMatchObject({ revision: 0, roles: [] });
  });

  it('uses optimistic locking so concurrent role updates have one winner', async () => {
    const account = await identity.createAccount(
      `authz-race-${randomUUID()}@example.test`,
    );
    await identity.verifyAccountEmail(account.id, account.primaryEmailId);
    const organization = await identity.createOrganization(
      `org-${randomUUID()}`,
    );
    const workspace = await identity.createWorkspace(
      organization.id,
      `ws-${randomUUID()}`,
    );
    const scope: AuthorizationScope = {
      kind: 'WORKSPACE',
      organizationId: organization.id,
      workspaceId: workspace.id,
    };
    const roleId = randomUUID();
    const role = {
      id: roleId,
      scope,
      name: `racer-${randomUUID()}`,
      status: 'ACTIVE' as const,
      version: 1,
      permissions: [],
    };
    await repository.createRole(role);
    const updates = await Promise.allSettled(
      [`${role.name}-one`, `${role.name}-two`].map(async (name) => {
        await repository.saveRole({ ...role, name, version: 2 }, 1);
        return name;
      }),
    );
    const successfulUpdates = updates.flatMap((result) =>
      result.status === 'fulfilled' ? [result.value] : [],
    );
    const rejectedUpdates = updates.flatMap((result) =>
      result.status === 'rejected' ? [result.reason] : [],
    );
    const rejectionDiagnostics = rejectedUpdates.map((reason) => ({
      name: reason instanceof Error ? reason.name : typeof reason,
      code: reason instanceof AuthorizationError ? reason.code : undefined,
      message: reason instanceof Error ? reason.message : String(reason),
    }));
    expect({
      successfulUpdates,
      rejectionDiagnostics,
    }).toEqual({
      successfulUpdates: [expect.stringMatching(/-one$|-two$/)],
      rejectionDiagnostics: [
        {
          name: 'AuthorizationError',
          code: 'POLICY_CONFLICT',
          message: 'Role version conflict',
        },
      ],
    });

    const stored = await repository.findRole(roleId, scope);
    expect(stored?.version).toBe(2);
    expect(stored?.name).toBe(successfulUpdates[0]);
    await expect(
      repository.loadSnapshot(scope, { type: 'HUMAN', id: account.id }),
    ).resolves.toMatchObject({ revision: 2 });

    await expect(
      repository.saveRole({ ...stored!, name: 'stale-update', version: 3 }, 1),
    ).rejects.toMatchObject({ code: 'POLICY_CONFLICT' });
    await expect(repository.findRole(roleId, scope)).resolves.toMatchObject({
      name: successfulUpdates[0],
      version: 2,
    });
    await expect(
      repository.loadSnapshot(scope, { type: 'HUMAN', id: account.id }),
    ).resolves.toMatchObject({ revision: 2 });
  });

  it('rejects a retained authorization principal after its session is revoked', async () => {
    const email = `authz-session-${randomUUID()}@example.test`;
    const account = await identity.createAccount(email);
    await identity.verifyAccountEmail(account.id, account.primaryEmailId);
    const organization = await identity.createOrganization(
      `org-${randomUUID()}`,
    );
    const workspace = await identity.createWorkspace(
      organization.id,
      `ws-${randomUUID()}`,
    );
    await identity.addWorkspaceMembership(account.id, workspace.id);

    await authentication.registerPasswordCredential(
      account.id,
      'correct horse battery staple',
    );
    const session = await authentication.authenticateWithPassword({
      email,
      password: 'correct horse battery staple',
    });
    const authenticated = await authentication.authenticateAccessToken(
      session.accessToken,
    );
    expect(authenticated).not.toBeNull();
    const workspacePrincipal = await authentication.authenticateWorkspaceAccess(
      authenticated!,
      workspace.id,
    );
    expect(workspacePrincipal).not.toBeNull();

    const authorizationPrincipal = createHumanAuthorizationPrincipal(
      workspacePrincipal!,
    );
    const scope: AuthorizationScope = {
      kind: 'WORKSPACE',
      organizationId: organization.id,
      workspaceId: workspace.id,
    };
    await expect(
      scopeAccess.canAccessScope(authorizationPrincipal, scope),
    ).resolves.toBe(true);

    await authentication.revokeSession(
      authenticated!,
      authenticated!.sessionId,
    );

    await expect(
      scopeAccess.canAccessScope(authorizationPrincipal, scope),
    ).resolves.toBe(false);
  });

  it('serializes an administrative write behind concurrent authority revocation', async () => {
    const email = `authz-admin-race-${randomUUID()}@example.test`;
    const account = await identity.createAccount(email);
    await identity.verifyAccountEmail(account.id, account.primaryEmailId);
    const organization = await identity.createOrganization(
      `org-${randomUUID()}`,
    );
    const workspace = await identity.createWorkspace(
      organization.id,
      `ws-${randomUUID()}`,
    );
    await identity.addWorkspaceMembership(account.id, workspace.id);

    await authentication.registerPasswordCredential(
      account.id,
      'correct horse battery staple',
    );
    const issued = await authentication.authenticateWithPassword({
      email,
      password: 'correct horse battery staple',
    });
    const authenticated = await authentication.authenticateAccessToken(
      issued.accessToken,
    );
    expect(authenticated).not.toBeNull();
    const workspacePrincipal = await authentication.authenticateWorkspaceAccess(
      authenticated!,
      workspace.id,
    );
    expect(workspacePrincipal).not.toBeNull();
    const principal = createHumanAuthorizationPrincipal(workspacePrincipal!);

    const scope: AuthorizationScope = {
      kind: 'WORKSPACE',
      organizationId: organization.id,
      workspaceId: workspace.id,
    };
    const administratorRole = {
      id: randomUUID(),
      scope,
      name: `admin-${randomUUID()}`,
      status: 'ACTIVE' as const,
      version: 1,
      permissions: [
        {
          id: randomUUID(),
          action: 'authorization.role.create',
          resourceType: 'authorization-resource',
          effect: 'ALLOW' as const,
        },
      ],
    };
    await repository.createRole(administratorRole);
    const assignment = {
      id: randomUUID(),
      subject: { type: 'HUMAN' as const, id: account.id },
      roleId: administratorRole.id,
      scope,
      status: 'ACTIVE' as const,
      validFrom: null,
      validUntil: null,
      version: 1,
    };
    await repository.createRoleAssignment(assignment);

    const engine = new AuthorizationEngine(
      repository,
      scopeAccess,
      {
        isRegistered: (action, resourceType) =>
          action === 'authorization.role.create' &&
          resourceType === 'authorization-resource',
      },
      authorizationTransactions,
      {
        resolve: async (request) => ({
          principal: {
            provenance: 'AUTHENTICATED_PRINCIPAL',
            values: {
              actorType: request.principal.actor.type,
              accountId: request.principal.actor.id,
              authenticationMethod: request.principal.authenticationMethod,
              authenticatedAt: request.principal.authenticatedAt.toISOString(),
              sessionVersion: request.principal.sessionVersion,
              ...(request.principal.scope.kind === 'WORKSPACE'
                ? { workspaceId: request.principal.scope.workspaceId }
                : {}),
            },
          },
          subject: {
            provenance: 'SERVER_DERIVED_SUBJECT',
            values: { id: request.subject.id, type: request.subject.type },
          },
          resource: {
            provenance: 'VALIDATED_REQUEST_RESOURCE',
            values: {
              type: request.resource.type,
              scopeKind: request.scope.kind,
              ...(request.scope.kind === 'WORKSPACE'
                ? {
                    workspaceId: request.scope.workspaceId,
                    ...(request.scope.organizationId
                      ? { organizationId: request.scope.organizationId }
                      : {}),
                  }
                : request.scope.kind === 'ORGANIZATION'
                  ? { organizationId: request.scope.organizationId }
                  : {}),
            },
          },
          execution: {
            provenance: 'SERVER_DERIVED_EXECUTION_CONTEXT',
            values: { origin: 'integration-test' },
          },
        }),
      },
    );

    let signalRevoked!: () => void;
    let signalRevocationFailed!: (reason: unknown) => void;
    let releaseRevocation!: () => void;
    const revocationApplied = new Promise<void>((resolve, reject) => {
      signalRevoked = resolve;
      signalRevocationFailed = reject;
    });
    const keepTransactionOpen = new Promise<void>((resolve) => {
      releaseRevocation = resolve;
    });
    const revocationOutcome = authorizationTransactions
      .transaction(scope, async (transaction) => {
        await repository.revokeRoleAssignment(
          assignment.id,
          scope,
          assignment.version,
          transaction,
        );
        signalRevoked();
        await keepTransactionOpen;
      })
      .then(
        () => ({ status: 'fulfilled' as const }),
        (reason: unknown) => {
          signalRevocationFailed(reason);
          return { status: 'rejected' as const, reason };
        },
      );
    await revocationApplied;

    const attemptedRoleId = randomUUID();
    const administrativeOutcome = engine
      .createRole(principal, {
        id: attemptedRoleId,
        scope,
        name: `after-revoke-${randomUUID()}`,
        status: 'ACTIVE',
        permissions: [],
      })
      .then(
        (value) => ({ status: 'fulfilled' as const, value }),
        (reason: unknown) => ({ status: 'rejected' as const, reason }),
      );
    try {
      await waitForAuthorizationLockWait(dataSource);
    } finally {
      releaseRevocation();
    }

    expect(await revocationOutcome).toEqual({ status: 'fulfilled' });
    const administrativeResult = await administrativeOutcome;
    expect(administrativeResult).toMatchObject({
      status: 'rejected',
      reason: { code: 'POLICY_CONFLICT' },
    });
    await expect(
      repository.findRole(attemptedRoleId, scope),
    ).resolves.toBeNull();
    await expect(
      repository.loadSnapshot(scope, principal.subject),
    ).resolves.toMatchObject({
      revision: 3,
      assignments: [expect.objectContaining({ status: 'REVOKED' })],
    });

    await expect(
      repository.revokeRoleAssignment(assignment.id, scope, assignment.version),
    ).rejects.toMatchObject({ code: 'POLICY_CONFLICT' });
    await expect(
      repository.loadSnapshot(scope, principal.subject),
    ).resolves.toMatchObject({
      revision: 3,
      assignments: [expect.objectContaining({ status: 'REVOKED', version: 2 })],
    });
    await expect(
      authorizationTransactions.transaction(scope, async () => 'lock-released'),
    ).resolves.toBe('lock-released');
  });
});

async function waitForAuthorizationLockWait(
  source: DataSource,
  timeoutMilliseconds = 5_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMilliseconds;
  while (Date.now() < deadline) {
    const rows = (await source.query(`
      SELECT EXISTS (
        SELECT 1
        FROM pg_locks
        WHERE locktype = 'advisory'
          AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
          AND granted = false
      ) AS "waiting"
    `)) as Array<{ waiting: boolean }>;
    if (rows[0]?.waiting) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('Administrative write did not wait for the scope lock');
}
