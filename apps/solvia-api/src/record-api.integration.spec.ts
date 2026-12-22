import 'reflect-metadata';

import { INestApplication } from '@nestjs/common';
import {
  AUTHORIZATION_REPOSITORY,
  type AuthorizationRepository,
} from '@solvia/authorization';
import {
  AccountEmailEntity,
  AccountEntity,
  AccountLifecycleTokenEntity,
  AuthenticationEmailOutboxEntity,
  AuthSessionEntity,
  AuthenticationRateLimitEntity,
  MetadataFieldEntity,
  MetadataObjectEntity,
  MetadataRelationEntity,
  OrganizationEntity,
  OrganizationMembershipEntity,
  PasswordCredentialEntity,
  RefreshTokenEntity,
  WorkspaceEntity,
  WorkspaceMembershipEntity,
  assertSafeRecordApiTestDatabaseUrl,
  assertVerifiedRecordTestConnection,
} from '@solvia/database';
import {
  AuthenticationService,
  IdentityAccessService,
} from '@solvia/identity-access';
import { parseEnvironment } from '@solvia/shared';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';

import { CreateMetadataEngine1710000000000 } from '../../../packages/database/src/migrations/1710000000000-CreateMetadataEngine';
import { RemoveRedundantMetadataFieldIndex1710000001000 } from '../../../packages/database/src/migrations/1710000001000-RemoveRedundantMetadataFieldIndex';
import { CreateRecordEngineInfrastructure1710000002000 } from '../../../packages/database/src/migrations/1710000002000-CreateRecordEngineInfrastructure';
import { ProtectRecordMetadataReferences1710000003000 } from '../../../packages/database/src/migrations/1710000003000-ProtectRecordMetadataReferences';
import { CreateIdentityAccessCore1710000004000 } from '../../../packages/database/src/migrations/1710000004000-CreateIdentityAccessCore';
import { CreateAuthenticationSessions1710000005000 } from '../../../packages/database/src/migrations/1710000005000-CreateAuthenticationSessions';
import { CreateAuthorizationEngine1710000006000 } from '../../../packages/database/src/migrations/1710000006000-CreateAuthorizationEngine';
import { AddAuthorizationResourceBindings1710000007000 } from '../../../packages/database/src/migrations/1710000007000-AddAuthorizationResourceBindings';
import { BoundAuthenticationRateLimitStorage1710000008000 } from '../../../packages/database/src/migrations/1710000008000-BoundAuthenticationRateLimitStorage';
import { CreateAccountLifecycleTokens1710000009000 } from '../../../packages/database/src/migrations/1710000009000-CreateAccountLifecycleTokens';
import { CreateAuthenticationEmailOutbox1710000010000 } from '../../../packages/database/src/migrations/1710000010000-CreateAuthenticationEmailOutbox';
import { createApplication } from './main';

const databaseUrl = process.env.RECORD_API_TEST_DATABASE_URL;
const integration = databaseUrl ? describe : describe.skip;

integration('Record API HTTP integration', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let workspaceId: string;
  let otherWorkspaceId: string;
  let objectId: string;
  let accountId: string;
  let organizationId: string;
  let email: string;
  let accessToken: string;
  let refreshToken: string;
  const authorizationRoleIds: string[] = [];

  beforeAll(async () => {
    const url = assertSafeRecordApiTestDatabaseUrl(databaseUrl!);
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
        AccountLifecycleTokenEntity,
        AuthenticationEmailOutboxEntity,
        MetadataObjectEntity,
        MetadataFieldEntity,
        MetadataRelationEntity,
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
        BoundAuthenticationRateLimitStorage1710000008000,
        CreateAccountLifecycleTokens1710000009000,
        CreateAuthenticationEmailOutbox1710000010000,
      ],
      migrationsTableName: 'solvia_migrations',
      synchronize: false,
      migrationsRun: false,
    });
    await dataSource.initialize();
    try {
      const identity = (await dataSource.query(
        `SELECT current_database() AS "databaseName",
          inet_server_addr()::text AS "serverAddress",
          inet_client_addr()::text AS "clientAddress"`,
      )) as Array<{
        databaseName: string;
        serverAddress: string | null;
        clientAddress: string | null;
      }>;
      assertVerifiedRecordTestConnection(identity[0], true);
      await dataSource.runMigrations({ transaction: 'all' });
    } catch (error) {
      await dataSource.destroy();
      throw error;
    }

    email = `record-api-${randomUUID()}@example.test`;

    app = await createApplication(
      parseEnvironment({
        NODE_ENV: 'test',
        DATABASE_ENABLED: 'true',
        DATABASE_URL: url.toString(),
        AUTHENTICATION_ENABLED: 'true',
        AUTHENTICATION_RATE_LIMIT_HMAC_KEY:
          'record-api-integration-hmac-key-with-over-32-bytes',
        AUTHENTICATION_OUTBOX_ENCRYPTION_KEYS:
          '{"test":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"}',
        AUTHENTICATION_OUTBOX_ACTIVE_KEY_ID: 'test',
      }),
    );
    await app.init();

    const identity = app.get(IdentityAccessService);
    const account = await identity.createAccount(email);
    accountId = account.id;
    const activatedAccount = await identity.verifyAccountEmail(
      account.id,
      account.primaryEmailId,
    );
    expect(activatedAccount.status).toBe('ACTIVE');

    const organization = await identity.createOrganization(
      'Record API integration organization',
    );
    organizationId = organization.id;
    const workspace = await identity.createWorkspace(
      organization.id,
      'Record API integration workspace',
    );
    workspaceId = workspace.id;
    const otherWorkspace = await identity.createWorkspace(
      organization.id,
      'Record API integration non-member workspace',
    );
    otherWorkspaceId = otherWorkspace.id;
    const membership = await identity.addWorkspaceMembership(
      account.id,
      workspace.id,
    );
    expect(membership.status).toBe('ACTIVE');

    await app
      .get(AuthenticationService)
      .registerPasswordCredential(accountId, 'record api integration password');
    const login = await request(app.getHttpServer())
      .post('/v1/auth/sessions')
      .send({ email, password: 'record api integration password' })
      .expect(201);
    accessToken = login.body.accessToken as string;
    refreshToken = login.body.refreshToken as string;
  }, 30_000);

  afterAll(async () => {
    try {
      if (app) {
        await app.close();
      }
      if (dataSource?.isInitialized && workspaceId) {
        const relations = (await dataSource.query(
          'SELECT "id" FROM "solvia_metadata"."metadata_relation" WHERE "workspace_id" = $1',
          [workspaceId],
        )) as Array<{ id: string }>;
        const objects = (await dataSource.query(
          'SELECT "id" FROM "solvia_metadata"."metadata_object" WHERE "workspace_id" = $1',
          [workspaceId],
        )) as Array<{ id: string }>;
        for (const { id } of relations) {
          await dataSource.query(
            `DROP TABLE IF EXISTS "solvia_records"."l_${id.replace(/-/g, '')}"`,
          );
        }
        for (const { id } of objects) {
          await dataSource.query(
            `DROP TABLE IF EXISTS "solvia_records"."r_${id.replace(/-/g, '')}"`,
          );
        }
        await dataSource.query(
          'DELETE FROM "solvia_records"."record_outbox" WHERE "workspace_id" = $1',
          [workspaceId],
        );
        await dataSource.query(
          'DELETE FROM "solvia_records"."record_audit" WHERE "workspace_id" = $1',
          [workspaceId],
        );
        await dataSource.query(
          'DELETE FROM "solvia_records"."record_relation_schema_state" WHERE "workspace_id" = $1',
          [workspaceId],
        );
        await dataSource.query(
          'DELETE FROM "solvia_records"."record_schema_state" WHERE "workspace_id" = $1',
          [workspaceId],
        );
        await dataSource.query(
          'DELETE FROM "solvia_metadata"."metadata_relation" WHERE "workspace_id" = $1',
          [workspaceId],
        );
        await dataSource.query(
          'DELETE FROM "solvia_metadata"."metadata_field" WHERE "workspace_id" = $1',
          [workspaceId],
        );
        await dataSource.query(
          'DELETE FROM "solvia_metadata"."metadata_object" WHERE "workspace_id" = $1',
          [workspaceId],
        );
        if (accountId) {
          await dataSource.query(
            'DELETE FROM "solvia_authorization"."authorization_role_assignment" WHERE "account_id" = $1',
            [accountId],
          );
          if (authorizationRoleIds.length > 0) {
            await dataSource.query(
              'DELETE FROM "solvia_authorization"."authorization_role" WHERE "id" = ANY($1::uuid[])',
              [authorizationRoleIds],
            );
          }
          await dataSource.query(
            'DELETE FROM "solvia_authorization"."authorization_relationship" WHERE "workspace_id" = $1',
            [workspaceId],
          );
          await dataSource.query(
            'DELETE FROM "solvia_authorization"."authorization_policy" WHERE "workspace_id" = $1',
            [workspaceId],
          );
          const remainingPolicies = (await dataSource.query(
            'SELECT count(*)::integer AS "count" FROM "solvia_authorization"."authorization_policy" WHERE "workspace_id" = $1',
            [workspaceId],
          )) as Array<{ count: number }>;
          expect(remainingPolicies[0]?.count).toBe(0);
          await dataSource.query(
            'DELETE FROM "solvia_authorization"."authorization_scope_revision" WHERE "workspace_id" = $1',
            [workspaceId],
          );
          await dataSource.query(
            'DELETE FROM "solvia_auth"."auth_session" WHERE "account_id" = $1',
            [accountId],
          );
          await dataSource.query(
            'DELETE FROM "solvia_auth"."password_credential" WHERE "account_id" = $1',
            [accountId],
          );
          await dataSource.query(
            'DELETE FROM "solvia_identity"."workspace_membership" WHERE "account_id" = $1',
            [accountId],
          );
          await dataSource.query(
            'DELETE FROM "solvia_identity"."account" WHERE "id" = $1',
            [accountId],
          );
          await dataSource.query(
            'DELETE FROM "solvia_identity"."workspace" WHERE "organization_id" = $1',
            [organizationId],
          );
          await dataSource.query(
            'DELETE FROM "solvia_identity"."organization" WHERE "id" = $1',
            [organizationId],
          );
        }
      }
    } finally {
      if (dataSource?.isInitialized) {
        await dataSource.destroy();
      }
    }
  });

  const grantPermissions = async (
    permissions: Array<{
      action: string;
      resourceType: string;
      resourceId?: string;
    }>,
    name: string,
  ) => {
    const authorizationRepository = app.get<AuthorizationRepository>(
      AUTHORIZATION_REPOSITORY,
    );
    const roleId = randomUUID();
    authorizationRoleIds.push(roleId);
    const authorizationScope = {
      kind: 'WORKSPACE' as const,
      organizationId,
      workspaceId,
    };
    await authorizationRepository.createRole({
      id: roleId,
      scope: authorizationScope,
      name: `record-api-test-role-${name}-${roleId}`,
      status: 'ACTIVE',
      version: 1,
      permissions: permissions.map(({ action, resourceType, resourceId }) => ({
        id: randomUUID(),
        action,
        resourceType,
        ...(resourceId ? { resourceId } : {}),
        effect: 'ALLOW' as const,
      })),
    });
    await authorizationRepository.createRoleAssignment({
      id: randomUUID(),
      subject: { type: 'HUMAN', id: accountId },
      roleId,
      scope: authorizationScope,
      status: 'ACTIVE',
      validFrom: null,
      validUntil: null,
      version: 1,
    });
  };

  const grantMetadataCreation = async () =>
    await grantPermissions(
      [
        { action: 'metadata.object.create', resourceType: 'metadata-object' },
        { action: 'metadata.field.create', resourceType: 'metadata-field' },
      ],
      'metadata-create',
    );

  const addMetadataCreateDeny = async () => {
    const authorizationRepository = app.get<AuthorizationRepository>(
      AUTHORIZATION_REPOSITORY,
    );
    const policyId = randomUUID();
    const authorizationScope = {
      kind: 'WORKSPACE' as const,
      organizationId,
      workspaceId,
    };
    await authorizationRepository.createPolicy({
      id: policyId,
      scope: authorizationScope,
      status: 'DRAFT',
      revision: 1,
      validFrom: null,
      validUntil: null,
      rules: [
        {
          id: randomUUID(),
          action: 'metadata.object.create',
          resourceType: 'metadata-object',
          effect: 'DENY',
        },
      ],
    });
    await authorizationRepository.activatePolicy(
      policyId,
      authorizationScope,
      1,
    );
    return async () =>
      await authorizationRepository.disablePolicy(
        policyId,
        authorizationScope,
        2,
      );
  };

  const grantMetadataObjectOperations = async (
    metadataObjectId: string,
    fieldIds: string[],
  ) => {
    await grantPermissions(
      [
        ...['read', 'update', 'delete'].map((operation) => ({
          action: `metadata.object.${operation}`,
          resourceType: 'metadata-object',
          resourceId: metadataObjectId,
        })),
        ...['list', 'create'].map((operation) => ({
          action: `metadata.field.${operation}`,
          resourceType: 'metadata-field',
          resourceId: metadataObjectId,
        })),
        ...fieldIds.flatMap((fieldId) =>
          ['read', 'update', 'delete'].map((operation) => ({
            action: `metadata.field.${operation}`,
            resourceType: 'metadata-field',
            resourceId: fieldId,
          })),
        ),
        ...['list', 'create'].map((operation) => ({
          action: `metadata.relation.${operation}`,
          resourceType: 'metadata-relation',
          resourceId: metadataObjectId,
        })),
      ],
      'metadata-object',
    );
  };

  const grantRecordOperations = async (metadataObjectId: string) =>
    await grantPermissions(
      ['create', 'read', 'update'].map((operation) => ({
        action: `record.${operation}`,
        resourceType: 'object',
        resourceId: metadataObjectId,
      })),
      'record',
    );

  it('serves metadata-driven REST and GraphQL operations through a verified session and explicit authorization grant', async () => {
    await request(app.getHttpServer())
      .get('/v1/auth/sessions/current')
      .expect(401);
    await request(app.getHttpServer())
      .get('/v1/auth/sessions/current')
      .set('Authorization', 'Bearer solvia.access.v1.invalid')
      .expect(401);
    await request(app.getHttpServer())
      .get('/v1/auth/sessions/current')
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(200);

    await request(app.getHttpServer())
      .post(`/v1/metadata/workspaces/${workspaceId}/objects`)
      .set('x-test-workspace', workspaceId)
      .send({
        name: 'document',
        label: 'Document',
        fields: [{ name: 'title', label: 'Title', dataType: 'TEXT' }],
      })
      .expect(401);

    await request(app.getHttpServer())
      .post(`/v1/metadata/workspaces/${workspaceId}/objects`)
      .set('Authorization', 'Bearer solvia.access.v1.invalid')
      .send({
        name: 'document_invalid_token',
        label: 'Document invalid token',
        fields: [],
      })
      .expect(401);

    await request(app.getHttpServer())
      .post(`/v1/metadata/workspaces/${workspaceId}/objects`)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        name: 'document',
        label: 'Document',
        fields: [{ name: 'title', label: 'Title', dataType: 'TEXT' }],
      })
      .expect(403);
    await grantMetadataCreation();
    const disableCreateDeny = await addMetadataCreateDeny();
    await request(app.getHttpServer())
      .post(`/v1/metadata/workspaces/${workspaceId}/objects`)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        name: 'document_denied',
        label: 'Document denied by policy',
        fields: [],
      })
      .expect(403);
    await disableCreateDeny();
    const authorizedMetadataResponse = await request(app.getHttpServer())
      .post(`/v1/metadata/workspaces/${workspaceId}/objects`)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        name: 'document',
        label: 'Document',
        fields: [{ name: 'title', label: 'Title', dataType: 'TEXT' }],
      })
      .expect(201);
    objectId = authorizedMetadataResponse.body.id as string;

    await request(app.getHttpServer())
      .post(`/v1/metadata/workspaces/${otherWorkspaceId}/objects`)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ name: 'foreign', label: 'Foreign', fields: [] })
      .expect(403);

    const created = await request(app.getHttpServer())
      .post(`/v1/records/workspaces/${workspaceId}/objects/${objectId}/records`)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ data: { title: 'Denied without an authorization grant' } })
      .expect(403);
    expect(created.body).toMatchObject({ code: 'FORBIDDEN' });

    const graphqlDeniedWithoutGrant = await request(app.getHttpServer())
      .post('/graphql')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        query:
          'mutation($workspaceId: String!, $objectId: String!, $input: JSON!) { createRecord(workspaceId: $workspaceId, objectId: $objectId, input: $input) }',
        variables: {
          workspaceId,
          objectId,
          input: { data: { title: 'Denied without an authorization grant' } },
        },
      })
      .expect(200);
    expect(graphqlDeniedWithoutGrant.body.errors?.[0]?.extensions?.code).toBe(
      'FORBIDDEN',
    );

    const documentFields = authorizedMetadataResponse.body.fields as Array<{
      id: string;
    }>;
    await grantMetadataObjectOperations(
      objectId,
      documentFields.map(({ id }) => id),
    );
    await grantRecordOperations(objectId);

    const recordCreated = await request(app.getHttpServer())
      .post(`/v1/records/workspaces/${workspaceId}/objects/${objectId}/records`)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ data: { title: 'From REST' } })
      .expect(201);
    const recordId = recordCreated.body.id as string;

    await request(app.getHttpServer())
      .get(
        `/v1/records/workspaces/${workspaceId}/objects/${objectId}/records/${recordId}`,
      )
      .expect(401);

    const unauthenticatedGraphqlRead = await request(app.getHttpServer())
      .post('/graphql')
      .send({
        query:
          'query($workspaceId: String!, $objectId: String!, $recordId: String!) { record(workspaceId: $workspaceId, objectId: $objectId, recordId: $recordId) }',
        variables: { workspaceId, objectId, recordId },
      })
      .expect(200);
    expect(unauthenticatedGraphqlRead.body.errors?.[0]?.extensions?.code).toBe(
      'UNAUTHENTICATED',
    );

    const invalidAccessToken = `solvia.access.v1.${'b'.repeat(43)}`;
    await request(app.getHttpServer())
      .get(
        `/v1/records/workspaces/${workspaceId}/objects/${objectId}/records/${recordId}`,
      )
      .set('Authorization', `Bearer ${invalidAccessToken}`)
      .expect(401);

    const invalidTokenGraphqlRead = await request(app.getHttpServer())
      .post('/graphql')
      .set('Authorization', `Bearer ${invalidAccessToken}`)
      .send({
        query:
          'query($workspaceId: String!, $objectId: String!, $recordId: String!) { record(workspaceId: $workspaceId, objectId: $objectId, recordId: $recordId) }',
        variables: { workspaceId, objectId, recordId },
      })
      .expect(200);
    expect(invalidTokenGraphqlRead.body.errors?.[0]?.extensions?.code).toBe(
      'UNAUTHENTICATED',
    );

    const graphqlRead = await request(app.getHttpServer())
      .post('/graphql')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        query:
          'query($workspaceId: String!, $objectId: String!, $recordId: String!) { record(workspaceId: $workspaceId, objectId: $objectId, recordId: $recordId) }',
        variables: { workspaceId, objectId, recordId },
      })
      .expect(200);
    expect(graphqlRead.body.errors).toBeUndefined();
    expect(graphqlRead.body.data.record).toMatchObject({
      id: recordId,
      data: { title: 'From REST' },
    });

    await request(app.getHttpServer())
      .get(
        `/v1/records/workspaces/${otherWorkspaceId}/objects/${objectId}/records/${recordId}`,
      )
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(403);

    const mismatchedGraphqlWorkspace = await request(app.getHttpServer())
      .post('/graphql')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        query:
          'query($workspaceId: String!, $objectId: String!, $recordId: String!) { record(workspaceId: $workspaceId, objectId: $objectId, recordId: $recordId) }',
        variables: {
          workspaceId: otherWorkspaceId,
          objectId,
          recordId,
        },
      })
      .expect(200);
    expect(mismatchedGraphqlWorkspace.body.errors?.[0]?.extensions?.code).toBe(
      'FORBIDDEN',
    );

    const graphqlCreate = await request(app.getHttpServer())
      .post('/graphql')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        query:
          'mutation($workspaceId: String!, $objectId: String!, $input: JSON!) { createRecord(workspaceId: $workspaceId, objectId: $objectId, input: $input) }',
        variables: {
          workspaceId,
          objectId,
          input: { data: { title: 'From GraphQL' } },
        },
      })
      .expect(200);
    expect(graphqlCreate.body.errors).toBeUndefined();
    expect(graphqlCreate.body.data.createRecord.data.title).toBe(
      'From GraphQL',
    );

    await app.get(IdentityAccessService).suspendAccount(accountId);
    await request(app.getHttpServer())
      .get('/v1/auth/sessions/current')
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(401);
    await request(app.getHttpServer())
      .post('/v1/auth/sessions')
      .send({ email, password: 'record api integration password' })
      .expect(401);
    await request(app.getHttpServer())
      .post('/v1/auth/sessions/refresh')
      .send({ refreshToken })
      .expect(401);

    await request(app.getHttpServer())
      .get(
        `/v1/records/workspaces/${workspaceId}/objects/${objectId}/records/${recordId}`,
      )
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(401);

    const revokedTokenGraphqlRead = await request(app.getHttpServer())
      .post('/graphql')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        query:
          'query($workspaceId: String!, $objectId: String!, $recordId: String!) { record(workspaceId: $workspaceId, objectId: $objectId, recordId: $recordId) }',
        variables: { workspaceId, objectId, recordId },
      })
      .expect(200);
    expect(revokedTokenGraphqlRead.body.errors?.[0]?.extensions?.code).toBe(
      'UNAUTHENTICATED',
    );

    const revokedSession = (await dataSource.query(
      `SELECT "revoked_at" IS NOT NULL AS "revoked", "revoked_reason" AS "reason"
       FROM "solvia_auth"."auth_session" WHERE "account_id" = $1`,
      [accountId],
    )) as Array<{ revoked: boolean; reason: string | null }>;
    expect(revokedSession[0]).toEqual({
      revoked: true,
      reason: 'ACCOUNT_STATE_CHANGED',
    });

    await app.get(IdentityAccessService).reactivateAccount(accountId);
    await request(app.getHttpServer())
      .get('/v1/auth/sessions/current')
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(401);
    const reactivatedLogin = await request(app.getHttpServer())
      .post('/v1/auth/sessions')
      .send({ email, password: 'record api integration password' })
      .expect(201);
    accessToken = reactivatedLogin.body.accessToken as string;
    refreshToken = reactivatedLogin.body.refreshToken as string;
  }, 30_000);

  it('keeps existing records safe across supported and incompatible metadata changes', async () => {
    await grantMetadataCreation();
    const metadataResponse = await request(app.getHttpServer())
      .post(`/v1/metadata/workspaces/${workspaceId}/objects`)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        name: 'evolving_document',
        label: 'Evolving Document',
        fields: [
          { name: 'title', label: 'Title', dataType: 'TEXT' },
          { name: 'legacy_note', label: 'Legacy Note', dataType: 'TEXT' },
        ],
      })
      .expect(201);
    const evolvingObjectId = metadataResponse.body.id as string;
    const initialFields = metadataResponse.body.fields as Array<{ id: string }>;
    await grantMetadataObjectOperations(
      evolvingObjectId,
      initialFields.map(({ id }) => id),
    );
    await grantRecordOperations(evolvingObjectId);
    const recordBase = `/v1/records/workspaces/${workspaceId}/objects/${evolvingObjectId}/records`;
    const metadataBase = `/v1/metadata/workspaces/${workspaceId}/objects/${evolvingObjectId}`;

    const first = await request(app.getHttpServer())
      .post(recordBase)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ data: { title: 'First', legacy_note: 'legacy first' } })
      .expect(201);
    const second = await request(app.getHttpServer())
      .post(recordBase)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ data: { title: 'Second', legacy_note: 'legacy second' } })
      .expect(201);

    const fieldsResponse = await request(app.getHttpServer())
      .get(`${metadataBase}/fields`)
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(200);
    const fields = fieldsResponse.body as Array<{
      id: string;
      name: string;
      version: number;
    }>;
    const titleField = fields.find((field) => field.name === 'title');
    const legacyField = fields.find((field) => field.name === 'legacy_note');
    expect(titleField).toBeDefined();
    expect(legacyField).toBeDefined();

    await request(app.getHttpServer())
      .patch(
        `${metadataBase}/fields/${titleField!.id}?expectedVersion=${titleField!.version}`,
      )
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ name: 'display_title' })
      .expect(200);

    await request(app.getHttpServer())
      .patch(
        `${metadataBase}/fields/${titleField!.id}?expectedVersion=${titleField!.version + 1}`,
      )
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ dataType: 'NUMBER' })
      .expect(400);

    const firstSnapshot = await request(app.getHttpServer())
      .get(`${recordBase}/${first.body.id as string}`)
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(200);
    expect(firstSnapshot.body.data).toEqual({
      display_title: 'First',
      legacy_note: 'legacy first',
    });

    await request(app.getHttpServer())
      .patch(
        `${recordBase}/${first.body.id as string}?expectedVersion=${first.body.version as number}`,
      )
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ data: { display_title: 'First updated' } })
      .expect(200);

    await request(app.getHttpServer())
      .delete(
        `${metadataBase}/fields/${legacyField!.id}?expectedVersion=${legacyField!.version}`,
      )
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(200);

    const afterDelete = await request(app.getHttpServer())
      .get(`${recordBase}/${first.body.id as string}`)
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(200);
    expect(afterDelete.body.data).toEqual({ display_title: 'First updated' });

    const recordTable = `r_${evolvingObjectId.replace(/-/g, '')}`;
    const retiredColumn = `f_${legacyField!.id.replace(/-/g, '')}`;
    const retainedValues = (await dataSource.query(
      `SELECT ${JSON.stringify(retiredColumn)} AS "legacyNote"
       FROM "solvia_records".${JSON.stringify(recordTable)}
       WHERE "workspace_id" = $1 AND "id" = ANY($2::uuid[])`,
      [workspaceId, [first.body.id, second.body.id]],
    )) as Array<{ legacyNote: string }>;
    expect(retainedValues.map(({ legacyNote }) => legacyNote).sort()).toEqual([
      'legacy first',
      'legacy second',
    ]);

    const incompatibleField = await request(app.getHttpServer())
      .post(`${metadataBase}/fields`)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        name: 'requires_backfill',
        label: 'Requires Backfill',
        dataType: 'TEXT',
        constraints: { required: true, unique: false },
      })
      .expect(201);
    await grantPermissions(
      [
        {
          action: 'metadata.field.delete',
          resourceType: 'metadata-field',
          resourceId: incompatibleField.body.id as string,
        },
      ],
      'metadata-field-cleanup',
    );

    const rejectedRead = await request(app.getHttpServer())
      .get(`${recordBase}/${second.body.id as string}`)
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(409);
    expect(rejectedRead.body.code).toBe('SCHEMA_MIGRATION_REQUIRED');

    const retainedRecord = (await dataSource.query(
      `SELECT "id", "version" FROM "solvia_records".${JSON.stringify(recordTable)}
       WHERE "workspace_id" = $1 AND "id" = $2`,
      [workspaceId, second.body.id],
    )) as Array<{ id: string; version: number }>;
    expect(retainedRecord).toHaveLength(1);
    expect(retainedRecord[0]?.id).toBe(second.body.id);

    await request(app.getHttpServer())
      .delete(
        `${metadataBase}/fields/${incompatibleField.body.id as string}?expectedVersion=${incompatibleField.body.version as number}`,
      )
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(200);

    const afterRemovingIncompatibleField = await request(app.getHttpServer())
      .get(`${recordBase}/${second.body.id as string}`)
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(200);
    expect(afterRemovingIncompatibleField.body.data).toEqual({
      display_title: 'Second',
    });
  }, 30_000);
});
