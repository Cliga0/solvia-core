import {
  AuthenticationService,
  type AuthenticationTransaction,
  type AuthenticationStore,
  type AuthenticationTransactionManager,
  type AuthenticationRateLimiter,
  type PasswordHasher,
} from '@solvia/identity-access';
import { createHumanAuthorizationPrincipal } from '../domain/authorization-principal';
import {
  AuthorizationEngine,
  evaluateAuthorizationSnapshot,
} from './authorization-engine';
import {
  type AuthorizationRepository,
  type AuthorizationScopeAccess,
  type AuthorizationSnapshot,
  type AuthorizationTransactionManager,
  type AuthorizationVocabulary,
} from './authorization.ports';
import {
  scopesEqual,
  type AuthorizationAttributeSnapshot,
  type PermissionGrant,
  type AuthorizationRequest,
  type AuthorizationScope,
} from '../domain/authorization.types';

const scope = {
  kind: 'WORKSPACE',
  workspaceId: '10000000-0000-4000-8000-000000000001',
} as const;
const subject = {
  type: 'HUMAN' as const,
  id: '20000000-0000-4000-8000-000000000001',
};
const now = new Date('2026-01-01T00:00:00.000Z');
const emptyAttributes: AuthorizationAttributeSnapshot = {
  principal: {
    provenance: 'AUTHENTICATED_PRINCIPAL',
    values: {
      actorType: 'HUMAN',
      accountId: subject.id,
      authenticationMethod: 'PASSWORD',
      authenticatedAt: now.toISOString(),
      sessionVersion: 1,
      workspaceId: scope.workspaceId,
    },
  },
  subject: {
    provenance: 'SERVER_DERIVED_SUBJECT',
    values: { type: subject.type, id: subject.id },
  },
  resource: {
    provenance: 'VALIDATED_REQUEST_RESOURCE',
    values: {
      type: 'record',
      scopeKind: scope.kind,
      workspaceId: scope.workspaceId,
    },
  },
  execution: {
    provenance: 'SERVER_DERIVED_EXECUTION_CONTEXT',
    values: { origin: 'unit-test' },
  },
};

async function trustedAuthorizationPrincipal() {
  const accountId = subject.id;
  const sessionId = '30000000-0000-4000-8000-000000000001';
  const auth = new AuthenticationService(
    {
      transaction: async <T>(
        work: (transaction: AuthenticationTransaction) => Promise<T>,
      ) => await work({} as AuthenticationTransaction),
    } as unknown as AuthenticationTransactionManager,
    {
      findActiveSessionByAccessTokenHash: async () => ({
        id: sessionId,
        accountId,
        accountVersion: 1,
        credentialVersion: 1,
        accessTokenHash: 'hashed',
        createdAt: now,
        accessExpiresAt: new Date(now.getTime() + 60_000),
        absoluteExpiresAt: new Date(now.getTime() + 120_000),
        idleExpiresAt: new Date(now.getTime() + 60_000),
        lastActiveAt: now,
        revokedAt: null,
        revokedReason: null,
        version: 1,
        accountStatus: 'ACTIVE',
        credentialStatus: 'ACTIVE',
      }),
      canAccessWorkspace: async () => true,
    } as unknown as AuthenticationStore,
    {} as PasswordHasher,
    {} as AuthenticationRateLimiter,
    { rateLimitHmacKey: 'r'.repeat(32) },
  );
  const authenticated = await auth.authenticateAccessToken(
    `solvia.access.v1.${'a'.repeat(43)}`,
  );
  if (!authenticated) {
    throw new Error('Test session should authenticate');
  }
  const scoped = await auth.authenticateWorkspaceAccess(
    authenticated,
    scope.workspaceId,
  );
  if (!scoped) {
    throw new Error('Test workspace membership should be active');
  }
  return createHumanAuthorizationPrincipal(scoped);
}

const baseRequest: Omit<AuthorizationRequest, 'principal'> = {
  actor: subject,
  subject,
  action: 'record.read',
  resource: {
    type: 'record',
    id: '30000000-0000-4000-8000-000000000001',
    scope,
  },
  scope,
  now,
};

function attributesForRequest(
  request: AuthorizationRequest,
): AuthorizationAttributeSnapshot {
  const {
    principal,
    resource,
    scope: requestScope,
    subject: requestedSubject,
  } = request;
  return {
    principal: {
      provenance: 'AUTHENTICATED_PRINCIPAL',
      values: {
        actorType: principal.actor.type,
        accountId: principal.actor.id,
        authenticationMethod: principal.authenticationMethod,
        authenticatedAt: principal.authenticatedAt.toISOString(),
        sessionVersion: principal.sessionVersion,
        ...(principal.scope.kind === 'WORKSPACE'
          ? { workspaceId: principal.scope.workspaceId }
          : {}),
      },
    },
    subject: {
      provenance: 'SERVER_DERIVED_SUBJECT',
      values: { type: requestedSubject.type, id: requestedSubject.id },
    },
    resource: {
      provenance: 'VALIDATED_REQUEST_RESOURCE',
      values: {
        type: resource.type,
        ...(resource.id ? { id: resource.id } : {}),
        scopeKind: requestScope.kind,
        ...(requestScope.kind === 'WORKSPACE'
          ? {
              workspaceId: requestScope.workspaceId,
              ...(requestScope.organizationId
                ? { organizationId: requestScope.organizationId }
                : {}),
            }
          : requestScope.kind === 'ORGANIZATION'
            ? { organizationId: requestScope.organizationId }
            : {}),
      },
    },
    execution: {
      provenance: 'SERVER_DERIVED_EXECUTION_CONTEXT',
      values: { origin: 'unit-test' },
    },
  };
}

describe('evaluateAuthorizationSnapshot', () => {
  it('defaults to not applicable when no role or policy grant matches', () => {
    expect(
      evaluateAuthorizationSnapshot(
        baseRequest,
        {
          revision: 0,
          roles: [],
          assignments: [],
          policies: [],
          relationships: [],
        },
        emptyAttributes,
      ),
    ).toMatchObject({ effect: 'NOT_APPLICABLE' });
  });

  it('rejects conflicting organization claims for one workspace', () => {
    expect(
      scopesEqual(
        {
          kind: 'WORKSPACE',
          organizationId: '40000000-0000-4000-8000-000000000001',
          workspaceId: scope.workspaceId,
        },
        {
          kind: 'WORKSPACE',
          organizationId: '40000000-0000-4000-8000-000000000002',
          workspaceId: scope.workspaceId,
        },
      ),
    ).toBe(false);
  });

  it('permits an active scoped role grant', () => {
    const snapshot: AuthorizationSnapshot = {
      revision: 3,
      roles: [
        {
          id: 'role-1',
          scope,
          name: 'Reader',
          status: 'ACTIVE',
          version: 1,
          permissions: [
            {
              id: 'grant-1',
              action: 'record.read',
              resourceType: 'record',
              resourceId: baseRequest.resource.id,
              effect: 'ALLOW',
            },
          ],
        },
      ],
      assignments: [
        {
          id: 'assignment-1',
          subject,
          roleId: 'role-1',
          scope,
          status: 'ACTIVE',
          validFrom: null,
          validUntil: null,
          version: 1,
        },
      ],
      policies: [],
      relationships: [],
    };

    expect(
      evaluateAuthorizationSnapshot(baseRequest, snapshot, emptyAttributes)
        .effect,
    ).toBe('PERMIT');
  });

  it('does not apply a resource-bound grant to a different resource ID', () => {
    const snapshot: AuthorizationSnapshot = {
      revision: 1,
      roles: [
        {
          id: 'role-1',
          scope,
          name: 'Object reader',
          status: 'ACTIVE',
          version: 1,
          permissions: [
            {
              id: 'grant-1',
              action: 'record.read',
              resourceType: 'record',
              resourceId: '40000000-0000-4000-8000-000000000001',
              effect: 'ALLOW',
            },
          ],
        },
      ],
      assignments: [
        {
          id: 'assignment-1',
          subject,
          roleId: 'role-1',
          scope,
          status: 'ACTIVE',
          validFrom: null,
          validUntil: null,
          version: 1,
        },
      ],
      policies: [],
      relationships: [],
    };

    expect(
      evaluateAuthorizationSnapshot(baseRequest, snapshot, emptyAttributes)
        .effect,
    ).toBe('NOT_APPLICABLE');
  });

  it('does not coerce trusted attribute values across types', () => {
    const snapshot: AuthorizationSnapshot = {
      revision: 1,
      roles: [
        {
          id: 'role-1',
          scope,
          name: 'Reader',
          status: 'ACTIVE',
          version: 1,
          permissions: [
            {
              id: 'grant-1',
              action: 'record.read',
              resourceType: 'record',
              resourceId: baseRequest.resource.id,
              effect: 'ALLOW',
              condition: {
                op: 'eq',
                path: ['principal', 'sessionVersion'],
                value: '1',
              },
            },
          ],
        },
      ],
      assignments: [
        {
          id: 'assignment-1',
          subject,
          roleId: 'role-1',
          scope,
          status: 'ACTIVE',
          validFrom: null,
          validUntil: null,
          version: 1,
        },
      ],
      policies: [],
      relationships: [],
    };
    const attributes: AuthorizationAttributeSnapshot = {
      ...emptyAttributes,
      principal: {
        provenance: 'AUTHENTICATED_PRINCIPAL',
        values: { ...emptyAttributes.principal.values, sessionVersion: 1 },
      },
    };

    expect(
      evaluateAuthorizationSnapshot(baseRequest, snapshot, attributes).effect,
    ).toBe('NOT_APPLICABLE');
  });

  it('lets an applicable explicit deny override a role grant', () => {
    const snapshot: AuthorizationSnapshot = {
      revision: 4,
      roles: [
        {
          id: 'role-1',
          scope,
          name: 'Reader',
          status: 'ACTIVE',
          version: 1,
          permissions: [
            {
              id: 'allow-1',
              action: 'record.read',
              resourceType: 'record',
              resourceId: baseRequest.resource.id,
              effect: 'ALLOW',
            },
          ],
        },
      ],
      assignments: [
        {
          id: 'assignment-1',
          subject,
          roleId: 'role-1',
          scope,
          status: 'ACTIVE',
          validFrom: null,
          validUntil: null,
          version: 1,
        },
      ],
      policies: [
        {
          id: 'policy-1',
          scope,
          status: 'ACTIVE',
          revision: 1,
          validFrom: null,
          validUntil: null,
          rules: [
            {
              id: 'deny-1',
              action: 'record.read',
              resourceType: 'record',
              resourceId: baseRequest.resource.id,
              effect: 'DENY',
            },
          ],
        },
      ],
      relationships: [],
    };

    expect(
      evaluateAuthorizationSnapshot(baseRequest, snapshot, emptyAttributes),
    ).toMatchObject({
      effect: 'DENY',
      reasonCodes: ['EXPLICIT_DENY'],
    });
  });

  it('does not inherit a role from an organization scope', () => {
    const organizationScope: AuthorizationScope = {
      kind: 'ORGANIZATION',
      organizationId: '40000000-0000-4000-8000-000000000001',
    };
    const snapshot: AuthorizationSnapshot = {
      revision: 1,
      roles: [
        {
          id: 'org-reader',
          scope: organizationScope,
          name: 'Organization Reader',
          status: 'ACTIVE',
          version: 1,
          permissions: [
            {
              id: 'org-grant',
              action: 'record.read',
              resourceType: 'record',
              resourceId: baseRequest.resource.id,
              effect: 'ALLOW',
            },
          ],
        },
      ],
      assignments: [
        {
          id: 'assignment-1',
          subject,
          roleId: 'org-reader',
          scope: organizationScope,
          status: 'ACTIVE',
          validFrom: null,
          validUntil: null,
          version: 1,
        },
      ],
      policies: [],
      relationships: [],
    };

    expect(
      evaluateAuthorizationSnapshot(baseRequest, snapshot, emptyAttributes)
        .effect,
    ).toBe('NOT_APPLICABLE');
  });

  it('combines query and field constraints across independent allow grants', () => {
    const snapshot: AuthorizationSnapshot = {
      revision: 7,
      roles: [
        {
          id: 'role-1',
          scope,
          name: 'Scoped reader',
          status: 'ACTIVE',
          version: 1,
          permissions: [
            {
              id: 'grant-eu',
              action: 'record.read',
              resourceType: 'record',
              resourceId: baseRequest.resource.id,
              effect: 'ALLOW',
              constraints: [
                {
                  kind: 'RECORD_FILTER',
                  expression: {
                    op: 'eq',
                    path: ['record', 'region'],
                    value: 'eu',
                  },
                },
                {
                  kind: 'FIELD_READ_ALLOWLIST',
                  fieldIds: [
                    '50000000-0000-4000-8000-000000000001',
                    '50000000-0000-4000-8000-000000000002',
                  ],
                },
                {
                  kind: 'FIELD_FILTER_ALLOWLIST',
                  fieldIds: [
                    '50000000-0000-4000-8000-000000000001',
                    '50000000-0000-4000-8000-000000000002',
                  ],
                },
                {
                  kind: 'FIELD_SORT_ALLOWLIST',
                  fieldIds: ['50000000-0000-4000-8000-000000000001'],
                },
                {
                  kind: 'FIELD_AGGREGATE_ALLOWLIST',
                  fieldIds: [
                    '50000000-0000-4000-8000-000000000001',
                    '50000000-0000-4000-8000-000000000002',
                  ],
                },
                {
                  kind: 'FIELD_GROUP_ALLOWLIST',
                  fieldIds: ['50000000-0000-4000-8000-000000000001'],
                },
              ],
            },
            {
              id: 'grant-us',
              action: 'record.read',
              resourceType: 'record',
              resourceId: baseRequest.resource.id,
              effect: 'ALLOW',
              constraints: [
                {
                  kind: 'RECORD_FILTER',
                  expression: {
                    op: 'eq',
                    path: ['record', 'region'],
                    value: 'us',
                  },
                },
                {
                  kind: 'FIELD_READ_ALLOWLIST',
                  fieldIds: [
                    '50000000-0000-4000-8000-000000000002',
                    '50000000-0000-4000-8000-000000000003',
                  ],
                },
                {
                  kind: 'FIELD_FILTER_ALLOWLIST',
                  fieldIds: [
                    '50000000-0000-4000-8000-000000000002',
                    '50000000-0000-4000-8000-000000000003',
                  ],
                },
                {
                  kind: 'FIELD_SORT_ALLOWLIST',
                  fieldIds: ['50000000-0000-4000-8000-000000000002'],
                },
                {
                  kind: 'FIELD_AGGREGATE_ALLOWLIST',
                  fieldIds: [
                    '50000000-0000-4000-8000-000000000002',
                    '50000000-0000-4000-8000-000000000003',
                  ],
                },
                {
                  kind: 'FIELD_GROUP_ALLOWLIST',
                  fieldIds: ['50000000-0000-4000-8000-000000000002'],
                },
              ],
            },
          ],
        },
      ],
      assignments: [
        {
          id: 'assignment-1',
          subject,
          roleId: 'role-1',
          scope,
          status: 'ACTIVE',
          validFrom: null,
          validUntil: null,
          version: 1,
        },
      ],
      policies: [],
      relationships: [],
    };

    expect(
      evaluateAuthorizationSnapshot(baseRequest, snapshot, emptyAttributes),
    ).toMatchObject({
      effect: 'PERMIT',
      constraints: [
        { kind: 'RECORD_FILTER', expression: { op: 'or' } },
        {
          kind: 'FIELD_READ_ALLOWLIST',
          fieldIds: [
            '50000000-0000-4000-8000-000000000001',
            '50000000-0000-4000-8000-000000000002',
            '50000000-0000-4000-8000-000000000003',
          ],
        },
        {
          kind: 'FIELD_FILTER_ALLOWLIST',
          fieldIds: [
            '50000000-0000-4000-8000-000000000001',
            '50000000-0000-4000-8000-000000000002',
            '50000000-0000-4000-8000-000000000003',
          ],
        },
        {
          kind: 'FIELD_SORT_ALLOWLIST',
          fieldIds: [
            '50000000-0000-4000-8000-000000000001',
            '50000000-0000-4000-8000-000000000002',
          ],
        },
        {
          kind: 'FIELD_AGGREGATE_ALLOWLIST',
          fieldIds: [
            '50000000-0000-4000-8000-000000000001',
            '50000000-0000-4000-8000-000000000002',
            '50000000-0000-4000-8000-000000000003',
          ],
        },
        {
          kind: 'FIELD_GROUP_ALLOWLIST',
          fieldIds: [
            '50000000-0000-4000-8000-000000000001',
            '50000000-0000-4000-8000-000000000002',
          ],
        },
      ],
    });
  });

  it('preserves the distinction between an absent and explicitly empty field-use allowlist', () => {
    const makeSnapshot = (
      constraints?: PermissionGrant['constraints'],
    ): AuthorizationSnapshot => ({
      revision: 8,
      roles: [
        {
          id: 'role-1',
          scope,
          name: 'Reader',
          status: 'ACTIVE',
          version: 1,
          permissions: [
            {
              id: 'grant-1',
              action: 'record.read',
              resourceType: 'record',
              resourceId: baseRequest.resource.id,
              effect: 'ALLOW',
              ...(constraints === undefined ? {} : { constraints }),
            },
          ],
        },
      ],
      assignments: [
        {
          id: 'assignment-1',
          subject,
          roleId: 'role-1',
          scope,
          status: 'ACTIVE',
          validFrom: null,
          validUntil: null,
          version: 1,
        },
      ],
      policies: [],
      relationships: [],
    });

    const absent = evaluateAuthorizationSnapshot(
      baseRequest,
      makeSnapshot(),
      emptyAttributes,
    );
    const empty = evaluateAuthorizationSnapshot(
      baseRequest,
      makeSnapshot([{ kind: 'FIELD_FILTER_ALLOWLIST', fieldIds: [] }]),
      emptyAttributes,
    );
    const populated = evaluateAuthorizationSnapshot(
      baseRequest,
      makeSnapshot([
        {
          kind: 'FIELD_FILTER_ALLOWLIST',
          fieldIds: ['50000000-0000-4000-8000-000000000001'],
        },
      ]),
      emptyAttributes,
    );

    expect(absent.constraints).toEqual([]);
    expect(empty.constraints).toEqual([
      { kind: 'FIELD_FILTER_ALLOWLIST', fieldIds: [] },
    ]);
    expect(populated.constraints).toEqual([
      {
        kind: 'FIELD_FILTER_ALLOWLIST',
        fieldIds: ['50000000-0000-4000-8000-000000000001'],
      },
    ]);
  });

  it('treats an unconstrained applicable grant as unrestricted in the grant union', () => {
    const snapshot: AuthorizationSnapshot = {
      revision: 9,
      roles: [
        {
          id: 'role-1',
          scope,
          name: 'Readers',
          status: 'ACTIVE',
          version: 1,
          permissions: [
            {
              id: 'limited',
              action: 'record.read',
              resourceType: 'record',
              resourceId: baseRequest.resource.id,
              effect: 'ALLOW',
              constraints: [
                {
                  kind: 'FIELD_FILTER_ALLOWLIST',
                  fieldIds: ['50000000-0000-4000-8000-000000000001'],
                },
              ],
            },
            {
              id: 'legacy-unrestricted',
              action: 'record.read',
              resourceType: 'record',
              resourceId: baseRequest.resource.id,
              effect: 'ALLOW',
            },
          ],
        },
      ],
      assignments: [
        {
          id: 'assignment-1',
          subject,
          roleId: 'role-1',
          scope,
          status: 'ACTIVE',
          validFrom: null,
          validUntil: null,
          version: 1,
        },
      ],
      policies: [],
      relationships: [],
    };

    expect(
      evaluateAuthorizationSnapshot(baseRequest, snapshot, emptyAttributes),
    ).toMatchObject({ effect: 'PERMIT', constraints: [] });
  });
});

describe('AuthorizationEngine', () => {
  it('accepts only a trusted principal and evaluates a matching scoped grant', async () => {
    const principal = await trustedAuthorizationPrincipal();
    const snapshot: AuthorizationSnapshot = {
      revision: 1,
      roles: [
        {
          id: 'role-1',
          scope,
          name: 'Reader',
          status: 'ACTIVE',
          version: 1,
          permissions: [
            {
              id: 'grant-1',
              action: 'record.read',
              resourceType: 'record',
              resourceId: baseRequest.resource.id,
              effect: 'ALLOW',
            },
          ],
        },
      ],
      assignments: [
        {
          id: 'assignment-1',
          subject,
          roleId: 'role-1',
          scope,
          status: 'ACTIVE',
          validFrom: null,
          validUntil: null,
          version: 1,
        },
      ],
      policies: [],
      relationships: [],
    };
    const repository: AuthorizationRepository = {
      loadSnapshot: jest.fn().mockResolvedValue(snapshot),
      findRole: jest.fn().mockResolvedValue(null),
      createRole: jest.fn(),
      saveRole: jest.fn(),
      createRoleAssignment: jest.fn(),
      revokeRoleAssignment: jest.fn(),
      createPolicy: jest.fn(),
      activatePolicy: jest.fn(),
      disablePolicy: jest.fn(),
      revokeRelationship: jest.fn(),
      createRelationship: jest.fn(),
    };
    const scopeAccess: AuthorizationScopeAccess = {
      canAccessScope: jest.fn().mockResolvedValue(true),
      subjectCanAccessScope: jest.fn().mockResolvedValue(true),
    };
    const vocabulary: AuthorizationVocabulary = {
      isRegistered: () => true,
    };
    const transactionManager: AuthorizationTransactionManager = {
      transaction: async (_scope, work) => await work({} as never),
    };
    const attributeProvider = {
      resolve: jest.fn(async (request: AuthorizationRequest) =>
        attributesForRequest(request),
      ),
    };
    const engine = new AuthorizationEngine(
      repository,
      scopeAccess,
      vocabulary,
      transactionManager,
      attributeProvider,
    );
    const request: AuthorizationRequest = {
      ...baseRequest,
      principal,
    };

    await expect(engine.authorize(request)).resolves.toMatchObject({
      effect: 'PERMIT',
      policyRevision: 1,
    });
    await expect(
      engine.authorize({ ...request, principal: {} as never }),
    ).resolves.toMatchObject({
      effect: 'DENY',
      reasonCodes: ['INVALID_PRINCIPAL'],
    });
    expect(repository.loadSnapshot).toHaveBeenCalledTimes(1);
  });

  it('rejects client supplied attribute context and fails closed on malformed trusted attributes', async () => {
    const principal = await trustedAuthorizationPrincipal();
    const repository: AuthorizationRepository = {
      loadSnapshot: jest.fn().mockResolvedValue({
        revision: 1,
        roles: [],
        assignments: [],
        policies: [],
        relationships: [],
      }),
      findRole: jest.fn().mockResolvedValue(null),
      createRole: jest.fn(),
      saveRole: jest.fn(),
      createRoleAssignment: jest.fn(),
      revokeRoleAssignment: jest.fn(),
      createPolicy: jest.fn(),
      activatePolicy: jest.fn(),
      disablePolicy: jest.fn(),
      revokeRelationship: jest.fn(),
      createRelationship: jest.fn(),
    };
    const scopeAccess: AuthorizationScopeAccess = {
      canAccessScope: jest.fn().mockResolvedValue(true),
      subjectCanAccessScope: jest.fn().mockResolvedValue(true),
    };
    const transactionManager: AuthorizationTransactionManager = {
      transaction: async (_scope, work) => await work({} as never),
    };
    const attributeProvider = {
      resolve: jest.fn().mockResolvedValue(null),
    };
    const engine = new AuthorizationEngine(
      repository,
      scopeAccess,
      { isRegistered: () => true },
      transactionManager,
      attributeProvider,
    );
    const request = { ...baseRequest, principal };
    const validAttributes = attributesForRequest(request);

    await expect(
      engine.authorize({
        ...request,
        context: {
          principal: { actorType: 'SYSTEM' },
        },
      } as AuthorizationRequest),
    ).resolves.toMatchObject({
      effect: 'DENY',
      reasonCodes: ['INVALID_REQUEST'],
    });
    await expect(engine.authorize(request)).resolves.toMatchObject({
      effect: 'INDETERMINATE',
      reasonCodes: ['EVALUATION_FAILED'],
    });
    attributeProvider.resolve.mockResolvedValue({
      ...validAttributes,
      principal: {
        provenance: 'AUTHENTICATED_PRINCIPAL',
        values: {
          authenticationMethod:
            validAttributes.principal.values.authenticationMethod,
          authenticatedAt: validAttributes.principal.values.authenticatedAt,
          sessionVersion: validAttributes.principal.values.sessionVersion,
          workspaceId: validAttributes.principal.values.workspaceId,
          actorType: validAttributes.principal.values.actorType,
        },
      },
    });
    await expect(engine.authorize(request)).resolves.toMatchObject({
      effect: 'INDETERMINATE',
      reasonCodes: ['EVALUATION_FAILED'],
    });
    attributeProvider.resolve.mockResolvedValue({
      ...validAttributes,
      principal: {
        provenance: 'AUTHENTICATED_PRINCIPAL',
        values: { ...validAttributes.principal.values, actorType: 'SYSTEM' },
      },
    });
    await expect(engine.authorize(request)).resolves.toMatchObject({
      effect: 'INDETERMINATE',
      reasonCodes: ['EVALUATION_FAILED'],
    });
  });

  it('enforces exact resource-bound grants for administrative writes', async () => {
    const principal = await trustedAuthorizationPrincipal();
    const targetRoleId = '40000000-0000-4000-8000-000000000001';
    const snapshot: AuthorizationSnapshot = {
      revision: 3,
      roles: [
        {
          id: '50000000-0000-4000-8000-000000000001',
          scope,
          name: 'Role Manager',
          status: 'ACTIVE',
          version: 1,
          permissions: [
            {
              id: '60000000-0000-4000-8000-000000000001',
              action: 'authorization.role.create',
              resourceType: 'authorization-resource',
              resourceId: targetRoleId,
              effect: 'ALLOW',
            },
          ],
        },
      ],
      assignments: [
        {
          id: '70000000-0000-4000-8000-000000000001',
          subject,
          roleId: '50000000-0000-4000-8000-000000000001',
          scope,
          status: 'ACTIVE',
          validFrom: null,
          validUntil: null,
          version: 1,
        },
      ],
      policies: [],
      relationships: [],
    };
    const repository: AuthorizationRepository = {
      loadSnapshot: jest.fn().mockResolvedValue(snapshot),
      findRole: jest.fn().mockResolvedValue(null),
      createRole: jest.fn(),
      saveRole: jest.fn(),
      createRoleAssignment: jest.fn(),
      revokeRoleAssignment: jest.fn(),
      createPolicy: jest.fn(),
      activatePolicy: jest.fn(),
      disablePolicy: jest.fn(),
      revokeRelationship: jest.fn(),
      createRelationship: jest.fn(),
    };
    const engine = new AuthorizationEngine(
      repository,
      {
        canAccessScope: jest.fn().mockResolvedValue(true),
        subjectCanAccessScope: jest.fn().mockResolvedValue(true),
      },
      { isRegistered: () => true },
      {
        transaction: async (_scope, work) => await work({} as never),
      },
      {
        resolve: async (request) => attributesForRequest(request),
      },
    );

    await expect(
      engine.createRole(principal, {
        id: targetRoleId,
        scope,
        name: 'Scoped role',
        status: 'ACTIVE',
        permissions: [],
      }),
    ).resolves.toMatchObject({ id: targetRoleId });
    await expect(
      engine.createRole(principal, {
        id: '40000000-0000-4000-8000-000000000002',
        scope,
        name: 'Other scoped role',
        status: 'ACTIVE',
        permissions: [],
      }),
    ).rejects.toMatchObject({ code: 'POLICY_CONFLICT' });
    expect(repository.createRole).toHaveBeenCalledTimes(1);
  });

  it('allows authorization snapshot reads only with an explicit scoped grant', async () => {
    const principal = await trustedAuthorizationPrincipal();
    const emptySnapshot: AuthorizationSnapshot = {
      revision: 4,
      roles: [],
      assignments: [],
      policies: [],
      relationships: [],
    };
    const snapshot: AuthorizationSnapshot = {
      revision: 4,
      roles: [
        {
          id: '50000000-0000-4000-8000-000000000001',
          scope,
          name: 'Authorization Reader',
          status: 'ACTIVE',
          version: 1,
          permissions: [
            {
              id: '60000000-0000-4000-8000-000000000001',
              action: 'authorization.scope.read',
              resourceType: 'authorization-resource',
              effect: 'ALLOW',
            },
          ],
        },
      ],
      assignments: [
        {
          id: '70000000-0000-4000-8000-000000000001',
          subject,
          roleId: '50000000-0000-4000-8000-000000000001',
          scope,
          status: 'ACTIVE',
          validFrom: null,
          validUntil: null,
          version: 1,
        },
      ],
      policies: [],
      relationships: [],
    };
    const repository: jest.Mocked<AuthorizationRepository> = {
      loadSnapshot: jest.fn().mockResolvedValue(emptySnapshot),
      findRole: jest.fn().mockResolvedValue(null),
      createRole: jest.fn(),
      saveRole: jest.fn(),
      createRoleAssignment: jest.fn(),
      revokeRoleAssignment: jest.fn(),
      createPolicy: jest.fn(),
      activatePolicy: jest.fn(),
      disablePolicy: jest.fn(),
      revokeRelationship: jest.fn(),
      createRelationship: jest.fn(),
    };
    const engine = new AuthorizationEngine(
      repository,
      {
        canAccessScope: jest.fn().mockResolvedValue(true),
        subjectCanAccessScope: jest.fn().mockResolvedValue(true),
      },
      { isRegistered: () => true },
      {
        transaction: async (_scope, work) => await work({} as never),
      },
      {
        resolve: async (request) => attributesForRequest(request),
      },
    );

    await expect(
      engine.getScopeSnapshot(principal, scope),
    ).rejects.toMatchObject({ code: 'POLICY_CONFLICT' });
    repository.loadSnapshot.mockResolvedValue(snapshot);
    await expect(engine.getScopeSnapshot(principal, scope)).resolves.toBe(
      snapshot,
    );
    expect(repository.loadSnapshot).toHaveBeenCalledTimes(3);
  });
});
