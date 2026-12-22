import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';

import {
  IdentityAccessError,
  IdentityAccessTransaction,
  IdentityAccessTransactionManager,
  IdentityAccessService,
  MembershipRepository,
  WorkspaceMembership,
} from '@solvia/identity-access';

import {
  AccountEmailEntity,
  AccountEntity,
  OrganizationEntity,
  OrganizationMembershipEntity,
  WorkspaceEntity,
  WorkspaceMembershipEntity,
} from './identity-access.entities';
import {
  assertSafeIdentityAccessTestDatabaseUrl,
  assertVerifiedIdentityAccessTestDatabase,
} from './identity-access-test-database';
import { CreateMetadataEngine1710000000000 } from '../migrations/1710000000000-CreateMetadataEngine';
import { RemoveRedundantMetadataFieldIndex1710000001000 } from '../migrations/1710000001000-RemoveRedundantMetadataFieldIndex';
import { CreateRecordEngineInfrastructure1710000002000 } from '../migrations/1710000002000-CreateRecordEngineInfrastructure';
import { ProtectRecordMetadataReferences1710000003000 } from '../migrations/1710000003000-ProtectRecordMetadataReferences';
import { CreateIdentityAccessCore1710000004000 } from '../migrations/1710000004000-CreateIdentityAccessCore';
import {
  PostgresAccountRepository,
  PostgresMembershipRepository,
  PostgresOrganizationRepository,
  PostgresWorkspaceRepository,
} from './postgres-identity-access.repository';
import { PostgresIdentityAccessTransactionManager } from './postgres-identity-access.transaction';

const testUrl = process.env.IDENTITY_ACCESS_TEST_DATABASE_URL;
const integrationDescribe = testUrl ? describe : describe.skip;

integrationDescribe('identity access PostgreSQL integration', () => {
  let dataSource: DataSource;
  let service: IdentityAccessService;
  let databaseVerified = false;
  const accountIds: string[] = [];
  const organizationIds: string[] = [];
  const workspaceIds: string[] = [];
  const organizationMembershipIds: string[] = [];
  const workspaceMembershipIds: string[] = [];

  function createBarrierService(
    barrier: TwoPartyBarrier,
    memberships: MembershipRepository = new PostgresMembershipRepository(),
  ): IdentityAccessService {
    const postgresTransactions = new PostgresIdentityAccessTransactionManager(
      dataSource,
    );
    const transactions: IdentityAccessTransactionManager = {
      async transaction<T>(
        work: (transaction: IdentityAccessTransaction) => Promise<T>,
      ): Promise<T> {
        return await postgresTransactions.transaction(async (transaction) => {
          await barrier.wait();
          return await work(transaction);
        });
      },
    };

    return new IdentityAccessService(
      transactions,
      new PostgresAccountRepository(),
      new PostgresOrganizationRepository(),
      new PostgresWorkspaceRepository(),
      memberships,
    );
  }

  beforeAll(async () => {
    const safeUrl = assertSafeIdentityAccessTestDatabaseUrl(testUrl!);
    dataSource = new DataSource({
      type: 'postgres',
      url: safeUrl.toString(),
      entities: [
        AccountEntity,
        AccountEmailEntity,
        OrganizationEntity,
        WorkspaceEntity,
        OrganizationMembershipEntity,
        WorkspaceMembershipEntity,
      ],
      migrations: [
        CreateMetadataEngine1710000000000,
        RemoveRedundantMetadataFieldIndex1710000001000,
        CreateRecordEngineInfrastructure1710000002000,
        ProtectRecordMetadataReferences1710000003000,
        CreateIdentityAccessCore1710000004000,
      ],
      migrationsTableName: 'solvia_identity_test_migrations',
      synchronize: false,
      migrationsRun: false,
    });
    await dataSource.initialize();
    const rows = (await dataSource.query(
      `SELECT current_database() AS name,
        inet_server_addr()::text AS "serverAddress",
        inet_client_addr()::text AS "clientAddress"`,
    )) as Array<{
      name: string;
      serverAddress: string | null;
      clientAddress: string | null;
    }>;
    try {
      assertVerifiedIdentityAccessTestDatabase(rows[0]);
    } catch (error) {
      await dataSource.destroy();
      throw error;
    }
    databaseVerified = true;
    await dataSource.runMigrations();
    expect(await dataSource.runMigrations()).toHaveLength(0);

    service = new IdentityAccessService(
      new PostgresIdentityAccessTransactionManager(dataSource),
      new PostgresAccountRepository(),
      new PostgresOrganizationRepository(),
      new PostgresWorkspaceRepository(),
      new PostgresMembershipRepository(),
    );
  });

  afterEach(async () => {
    if (!dataSource?.isInitialized || !databaseVerified) {
      return;
    }

    if (workspaceMembershipIds.length > 0) {
      await dataSource.query(
        'DELETE FROM "solvia_identity"."workspace_membership" WHERE "id" = ANY($1::uuid[])',
        [workspaceMembershipIds.splice(0)],
      );
    }
    if (organizationMembershipIds.length > 0) {
      await dataSource.query(
        'DELETE FROM "solvia_identity"."organization_membership" WHERE "id" = ANY($1::uuid[])',
        [organizationMembershipIds.splice(0)],
      );
    }
    if (workspaceIds.length > 0) {
      await dataSource.query(
        'DELETE FROM "solvia_identity"."workspace" WHERE "id" = ANY($1::uuid[])',
        [workspaceIds.splice(0)],
      );
    }
    if (organizationIds.length > 0) {
      await dataSource.query(
        'DELETE FROM "solvia_identity"."organization" WHERE "id" = ANY($1::uuid[])',
        [organizationIds.splice(0)],
      );
    }
    if (accountIds.length > 0) {
      await dataSource.query(
        'DELETE FROM "solvia_identity"."account" WHERE "id" = ANY($1::uuid[])',
        [accountIds.splice(0)],
      );
    }
  });

  afterAll(async () => {
    if (dataSource?.isInitialized) {
      await dataSource.destroy();
    }
  });

  it('creates the full migration chain with PostgreSQL keys, types and deferred constraints', async () => {
    const tableRows = (await dataSource.query(
      'SELECT tablename FROM pg_tables WHERE schemaname = $1 ORDER BY tablename',
      ['solvia_identity'],
    )) as Array<{ tablename: string }>;
    expect(tableRows.map((row) => row.tablename)).toEqual([
      'account',
      'account_email',
      'organization',
      'organization_membership',
      'workspace',
      'workspace_membership',
    ]);

    const constraints = (await dataSource.query(
      'SELECT constraint_row.conname AS name, constraint_row.contype AS type, constraint_row.condeferrable AS deferrable, constraint_row.condeferred AS initially_deferred FROM pg_constraint AS constraint_row JOIN pg_namespace AS namespace ON namespace.oid = constraint_row.connamespace WHERE namespace.nspname = $1 AND constraint_row.conname = ANY($2::text[])',
      [
        'solvia_identity',
        [
          'fk_solvia_identity_email_account',
          'fk_solvia_identity_account_primary_email',
          'uq_solvia_identity_org_membership_account_organization',
          'uq_solvia_identity_workspace_membership_account_workspace',
          'ck_solvia_identity_account_version',
        ],
      ],
    )) as Array<{
      name: string;
      type: string;
      deferrable: boolean;
      initially_deferred: boolean;
    }>;
    expect(constraints).toHaveLength(5);
    expect(
      constraints.find(
        (constraint) =>
          constraint.name === 'fk_solvia_identity_account_primary_email',
      ),
    ).toMatchObject({ type: 'f', deferrable: true, initially_deferred: true });
    expect(
      constraints.find(
        (constraint) =>
          constraint.name ===
          'uq_solvia_identity_org_membership_account_organization',
      )?.type,
    ).toBe('u');
    expect(
      constraints.find(
        (constraint) =>
          constraint.name === 'ck_solvia_identity_account_version',
      )?.type,
    ).toBe('c');

    const indexRows = (await dataSource.query(
      'SELECT indexname FROM pg_indexes WHERE schemaname = $1 AND indexname = $2',
      ['solvia_identity', 'uq_solvia_identity_account_email_normalized'],
    )) as Array<{ indexname: string }>;
    expect(indexRows).toHaveLength(1);

    const columnRows = (await dataSource.query(
      'SELECT column_name, data_type, character_maximum_length FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2 AND column_name = ANY($3::text[])',
      [
        'solvia_identity',
        'account_email',
        ['id', 'normalized_email', 'verified_at'],
      ],
    )) as Array<{
      column_name: string;
      data_type: string;
      character_maximum_length: number | null;
    }>;
    expect(columnRows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ column_name: 'id', data_type: 'uuid' }),
        expect.objectContaining({
          column_name: 'normalized_email',
          data_type: 'character varying',
          character_maximum_length: 320,
        }),
        expect.objectContaining({
          column_name: 'verified_at',
          data_type: 'timestamp with time zone',
        }),
      ]),
    );
  });

  it('creates and verifies an account and persists optimistic versions', async () => {
    const account = await service.createAccount(
      `person-${randomUUID()}@example.test`,
    );
    accountIds.push(account.id);
    expect(account.status).toBe('PENDING_VERIFICATION');

    const active = await service.verifyAccountEmail(
      account.id,
      account.primaryEmailId,
    );
    expect(active.status).toBe('ACTIVE');
    expect(active.version).toBe(2);

    const suspended = await service.suspendAccount(account.id);
    expect(suspended.status).toBe('SUSPENDED');
    expect(suspended.version).toBe(3);
    expect((await service.reactivateAccount(account.id)).status).toBe('ACTIVE');
  });

  it('enforces global normalized-email uniqueness and rolls back the losing account insert', async () => {
    const email = `race-${randomUUID()}@example.test`;
    const concurrentService = createBarrierService(new TwoPartyBarrier());
    const settled = await Promise.allSettled([
      concurrentService.createAccount(email.toUpperCase()),
      concurrentService.createAccount(email),
    ]);
    const created = settled.filter(
      (
        item,
      ): item is PromiseFulfilledResult<
        Awaited<ReturnType<typeof service.createAccount>>
      > => item.status === 'fulfilled',
    );
    const rejected = settled.filter((item) => item.status === 'rejected');

    expect(created).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    accountIds.push(created[0]!.value.id);
    expect(
      rejected[0]!.status === 'rejected' && rejected[0].reason,
    ).toBeInstanceOf(IdentityAccessError);
    const emailRows = (await dataSource.query(
      'SELECT count(*)::int AS count FROM "solvia_identity"."account_email" WHERE "normalized_email" = $1',
      [email],
    )) as Array<{ count: number }>;
    expect(Number(emailRows[0]?.count)).toBe(1);
  });

  it('races workspace membership inserts while keeping it independent of organization membership', async () => {
    const account = await service.createAccount(
      `member-${randomUUID()}@example.test`,
    );
    accountIds.push(account.id);
    await service.verifyAccountEmail(account.id, account.primaryEmailId);
    const organization = await service.createOrganization(
      'External collaboration',
    );
    organizationIds.push(organization.id);
    const workspace = await service.createWorkspace(
      organization.id,
      'Shared project',
    );
    workspaceIds.push(workspace.id);

    const barrier = new TwoPartyBarrier();
    const concurrentService = createBarrierService(barrier);
    const settled = await Promise.allSettled([
      concurrentService.addWorkspaceMembership(account.id, workspace.id),
      concurrentService.addWorkspaceMembership(account.id, workspace.id),
    ]);
    const fulfilled = settled.filter(
      (item): item is PromiseFulfilledResult<WorkspaceMembership> =>
        item.status === 'fulfilled',
    );
    const rejected = settled.filter((item) => item.status === 'rejected');

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    workspaceMembershipIds.push(fulfilled[0]!.value.id);
    expect(
      rejected[0]!.status === 'rejected' && rejected[0].reason,
    ).toMatchObject({
      code: 'CONFLICT',
    });
    const organizationMembershipRows = (await dataSource.query(
      'SELECT count(*)::int AS count FROM "solvia_identity"."organization_membership" WHERE "account_id" = $1 AND "organization_id" = $2',
      [account.id, organization.id],
    )) as Array<{ count: number }>;
    expect(Number(organizationMembershipRows[0]?.count)).toBe(0);

    const readBarrier = new TwoPartyBarrier();
    const concurrentRevoker = createBarrierService(
      new TwoPartyBarrier(),
      new ReadBarrierMembershipRepository(readBarrier),
    );
    const revocations = await Promise.allSettled([
      concurrentRevoker.transitionWorkspaceMembership(
        fulfilled[0]!.value.id,
        'REVOKED',
      ),
      concurrentRevoker.transitionWorkspaceMembership(
        fulfilled[0]!.value.id,
        'REVOKED',
      ),
    ]);
    expect(revocations.every((result) => result.status === 'fulfilled')).toBe(
      true,
    );
    const membershipRows = (await dataSource.query(
      'SELECT "status", "version" FROM "solvia_identity"."workspace_membership" WHERE "id" = $1',
      [fulfilled[0]!.value.id],
    )) as Array<{ status: string; version: number }>;
    expect(membershipRows[0]).toMatchObject({ status: 'REVOKED', version: 2 });
  });

  it('does not create workspace memberships when organization membership is granted', async () => {
    const account = await service.createAccount(
      `organization-member-${randomUUID()}@example.test`,
    );
    accountIds.push(account.id);
    await service.verifyAccountEmail(account.id, account.primaryEmailId);
    const organization = await service.createOrganization(
      'Organization membership',
    );
    organizationIds.push(organization.id);
    const workspace = await service.createWorkspace(
      organization.id,
      'Separate scope',
    );
    workspaceIds.push(workspace.id);

    const membership = await service.addOrganizationMembership(
      account.id,
      organization.id,
    );
    organizationMembershipIds.push(membership.id);

    const workspaceMembershipRows = (await dataSource.query(
      'SELECT count(*)::int AS count FROM "solvia_identity"."workspace_membership" WHERE "account_id" = $1 AND "workspace_id" = $2',
      [account.id, workspace.id],
    )) as Array<{ count: number }>;
    expect(Number(workspaceMembershipRows[0]?.count)).toBe(0);
  });

  it('serializes concurrent account lifecycle updates without losing a transition', async () => {
    const account = await service.createAccount(
      `state-${randomUUID()}@example.test`,
    );
    accountIds.push(account.id);
    await service.verifyAccountEmail(account.id, account.primaryEmailId);

    const concurrentService = createBarrierService(new TwoPartyBarrier());
    const results = await Promise.allSettled([
      concurrentService.suspendAccount(account.id),
      concurrentService.suspendAccount(account.id),
    ]);
    const fulfilled = results.filter((item) => item.status === 'fulfilled');
    const rejected = results.filter((item) => item.status === 'rejected');

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(
      rejected[0]!.status === 'rejected' && rejected[0].reason,
    ).toMatchObject({
      code: 'INVALID_STATE',
    });
    const rows = (await dataSource.query(
      'SELECT "status", "version" FROM "solvia_identity"."account" WHERE "id" = $1',
      [account.id],
    )) as Array<{ status: string; version: number }>;
    expect(rows[0]).toMatchObject({ status: 'SUSPENDED', version: 3 });
  });

  it('rejects a stale optimistic account version in PostgreSQL', async () => {
    const account = await service.createAccount(
      `version-${randomUUID()}@example.test`,
    );
    accountIds.push(account.id);
    const active = await service.verifyAccountEmail(
      account.id,
      account.primaryEmailId,
    );
    const accountRepository = new PostgresAccountRepository();
    const transactionManager = new PostgresIdentityAccessTransactionManager(
      dataSource,
    );

    await expect(
      transactionManager.transaction(async (transaction) => {
        const current = await accountRepository.findForUpdate(
          transaction,
          account.id,
        );
        if (!current) {
          throw new Error('Test account unexpectedly disappeared');
        }
        await accountRepository.saveAccount(transaction, current, 1);
      }),
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    expect(active.version).toBe(2);
  });

  it('keeps workspaces and memberships intact when an organization is suspended', async () => {
    const account = await service.createAccount(
      `suspend-${randomUUID()}@example.test`,
    );
    accountIds.push(account.id);
    await service.verifyAccountEmail(account.id, account.primaryEmailId);
    const organization = await service.createOrganization(
      'Suspended organization',
    );
    organizationIds.push(organization.id);
    const workspace = await service.createWorkspace(
      organization.id,
      'Retained workspace',
    );
    workspaceIds.push(workspace.id);
    const membership = await service.addWorkspaceMembership(
      account.id,
      workspace.id,
    );
    workspaceMembershipIds.push(membership.id);

    await service.transitionOrganization(organization.id, 'SUSPENDED');
    await expect(
      service.addWorkspaceMembership(account.id, workspace.id),
    ).rejects.toMatchObject({ code: 'INVALID_STATE' });
    await expect(
      dataSource.query(
        'DELETE FROM "solvia_identity"."organization" WHERE "id" = $1',
        [organization.id],
      ),
    ).rejects.toThrow();

    const rows = (await dataSource.query(
      'SELECT organization."status" AS "organizationStatus", workspace."status" AS "workspaceStatus", membership."status" AS "membershipStatus" FROM "solvia_identity"."organization" AS organization JOIN "solvia_identity"."workspace" AS workspace ON workspace."organization_id" = organization."id" JOIN "solvia_identity"."workspace_membership" AS membership ON membership."workspace_id" = workspace."id" WHERE organization."id" = $1 AND membership."id" = $2',
      [organization.id, membership.id],
    )) as Array<{
      organizationStatus: string;
      workspaceStatus: string;
      membershipStatus: string;
    }>;
    expect(rows[0]).toEqual({
      organizationStatus: 'SUSPENDED',
      workspaceStatus: 'ACTIVE',
      membershipStatus: 'ACTIVE',
    });
  });

  it('protects the primary email and membership references with database foreign keys', async () => {
    const account = await service.createAccount(
      `fk-${randomUUID()}@example.test`,
    );
    accountIds.push(account.id);
    const invalidEmailId = randomUUID();

    await expect(
      dataSource.query(
        'UPDATE "solvia_identity"."account" SET "primary_email_id" = $1 WHERE "id" = $2',
        [invalidEmailId, account.id],
      ),
    ).rejects.toThrow();

    await expect(
      dataSource.query(
        'UPDATE "solvia_identity"."account" SET "status" = $1 WHERE "id" = $2',
        ['ACTIVE', account.id],
      ),
    ).rejects.toThrow();
  });
});

class TwoPartyBarrier {
  private arrivals = 0;
  private readonly released: Promise<void>;
  private release!: () => void;

  constructor() {
    this.released = new Promise<void>((resolve) => {
      this.release = resolve;
    });
  }

  async wait(): Promise<void> {
    this.arrivals += 1;
    if (this.arrivals === 2) {
      this.release();
    }
    await this.released;
  }
}

class ReadBarrierMembershipRepository extends PostgresMembershipRepository {
  constructor(private readonly barrier: TwoPartyBarrier) {
    super();
  }

  override async findWorkspaceMembership(
    transaction: IdentityAccessTransaction,
    membershipId: string,
  ): Promise<WorkspaceMembership | null> {
    const membership = await super.findWorkspaceMembership(
      transaction,
      membershipId,
    );
    await this.barrier.wait();
    return membership;
  }
}
