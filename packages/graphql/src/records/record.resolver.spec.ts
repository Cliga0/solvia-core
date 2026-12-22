import { Logger } from '@nestjs/common';
import { GraphQLError } from 'graphql';
import { AuthenticationService } from '@solvia/identity-access';
import {
  RecordEngine,
  RecordEngineError,
  RecordRelationSelection,
} from '@solvia/record-engine';

import { GraphQLJsonScalar } from './graphql-json.scalar';
import { RecordResolver } from './record.resolver';

const workspaceId = 'f3030f09-6e68-4c2c-b6d6-0a4d5f71d050';
const objectId = '81c68d3d-6804-42c7-9547-07442bb12f41';
const recordId = 'ca154d4a-9766-4c6a-bb42-a7b9020b9ed0';
const authenticatedPrincipal = {
  actorType: 'HUMAN' as const,
  accountId: 'a63bde7a-9238-41c8-90d0-0cc8505de15e',
  sessionId: '5a551ef6-4e15-45ea-bb42-7eaa1822e5fd',
  authenticationMethod: 'PASSWORD' as const,
  authenticatedAt: new Date('2026-06-01T00:00:00.000Z'),
  sessionVersion: 1,
};
const workspacePrincipal = { ...authenticatedPrincipal, workspaceId };
const bearerContext = {
  authorization:
    'Bearer solvia.access.v1.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
};

describe('RecordResolver', () => {
  const recordEngine = {
    aggregate: jest.fn(),
    bulkCreate: jest.fn(),
    bulkDelete: jest.fn(),
    bulkUpdate: jest.fn(),
    create: jest.fn(),
    find: jest.fn(),
    get: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
  } as unknown as jest.Mocked<RecordEngine>;
  const authentication = {
    authenticateAccessToken: jest
      .fn()
      .mockResolvedValue(authenticatedPrincipal),
    authenticateWorkspaceAccess: jest
      .fn()
      .mockResolvedValue(workspacePrincipal),
  } as unknown as AuthenticationService;
  const resolver = new RecordResolver(recordEngine, authentication);

  beforeEach(() => {
    jest.clearAllMocks();
    (authentication.authenticateAccessToken as jest.Mock).mockResolvedValue(
      authenticatedPrincipal,
    );
    (authentication.authenticateWorkspaceAccess as jest.Mock).mockResolvedValue(
      workspacePrincipal,
    );
  });

  it('routes GraphQL record queries and mutations through the shared use cases', async () => {
    recordEngine.get.mockResolvedValue(
      {} as Awaited<ReturnType<RecordEngine['get']>>,
    );
    recordEngine.find.mockResolvedValue({ items: [], nextCursor: null });
    recordEngine.create.mockResolvedValue(
      {} as Awaited<ReturnType<RecordEngine['create']>>,
    );
    recordEngine.update.mockResolvedValue(
      {} as Awaited<ReturnType<RecordEngine['update']>>,
    );
    recordEngine.delete.mockResolvedValue(undefined);
    recordEngine.aggregate.mockResolvedValue({ groups: [] });
    recordEngine.bulkCreate.mockResolvedValue({ affected: 0, records: [] });
    recordEngine.bulkUpdate.mockResolvedValue({ affected: 0, records: [] });
    recordEngine.bulkDelete.mockResolvedValue({ affected: 0, recordIds: [] });
    const context = bearerContext;

    await resolver.getRecord(
      workspaceId,
      objectId,
      recordId,
      context,
      ['name'],
      true,
    );
    const nestedRelations: RecordRelationSelection = {
      category: { products: true },
    };
    await resolver.getRecord(
      workspaceId,
      objectId,
      recordId,
      context,
      undefined,
      undefined,
      nestedRelations,
    );
    await resolver.findRecords(workspaceId, objectId, context, { limit: 5 });
    await resolver.createRecord(
      workspaceId,
      objectId,
      { data: { name: 'New' } },
      context,
    );
    await resolver.updateRecord(
      workspaceId,
      objectId,
      recordId,
      3,
      { data: { name: 'Edit' } },
      context,
    );
    await resolver.deleteRecord(workspaceId, objectId, recordId, 4, context);

    const executionContext = {
      workspaceId,
      principal: workspacePrincipal,
      actorId: workspacePrincipal.accountId,
    };
    expect(recordEngine.get).toHaveBeenCalledWith(
      executionContext,
      objectId,
      recordId,
      {
        fields: ['name'],
        includeRelations: true,
      },
    );
    expect(recordEngine.get).toHaveBeenLastCalledWith(
      executionContext,
      objectId,
      recordId,
      { fields: undefined, includeRelations: nestedRelations },
    );
    expect(recordEngine.find).toHaveBeenCalledWith(executionContext, objectId, {
      limit: 5,
    });
    expect(recordEngine.create).toHaveBeenCalledWith(
      executionContext,
      objectId,
      {
        data: { name: 'New' },
      },
    );
    expect(recordEngine.update).toHaveBeenCalledWith(
      executionContext,
      objectId,
      recordId,
      3,
      {
        data: { name: 'Edit' },
      },
    );
    expect(recordEngine.delete).toHaveBeenCalledWith(
      executionContext,
      objectId,
      recordId,
      4,
      'soft',
    );
  });

  it('routes aggregate and bulk operations through the same authenticated context', async () => {
    const context = bearerContext;
    const aggregateRequest = {
      operations: [{ operation: 'COUNT' as const, as: 'count' }],
    };
    const createRows = [{ data: { name: 'One' } }];
    const updateRows = [
      {
        recordId,
        expectedVersion: 1,
        input: { data: { name: 'Updated' } },
      },
    ];
    const deleteRows = [{ recordId, expectedVersion: 1 }];
    await resolver.aggregateRecords(
      workspaceId,
      objectId,
      aggregateRequest,
      context,
    );
    await resolver.bulkCreateRecords(
      workspaceId,
      objectId,
      createRows,
      context,
    );
    await resolver.bulkUpdateRecords(
      workspaceId,
      objectId,
      updateRows,
      context,
    );
    await resolver.bulkDeleteRecords(
      workspaceId,
      objectId,
      deleteRows,
      context,
    );

    const executionContext = {
      workspaceId,
      principal: workspacePrincipal,
      actorId: workspacePrincipal.accountId,
    };
    expect(recordEngine.aggregate).toHaveBeenCalledWith(
      executionContext,
      objectId,
      aggregateRequest,
    );
    expect(recordEngine.bulkCreate).toHaveBeenCalledWith(
      executionContext,
      objectId,
      createRows,
    );
    expect(recordEngine.bulkUpdate).toHaveBeenCalledWith(
      executionContext,
      objectId,
      updateRows,
    );
    expect(recordEngine.bulkDelete).toHaveBeenCalledWith(
      executionContext,
      objectId,
      deleteRows,
      'soft',
    );
    expect(authentication.authenticateAccessToken).toHaveBeenCalledTimes(4);
  });

  it('fails closed when GraphQL context has no verified bearer session', async () => {
    await expect(
      resolver.createRecord(workspaceId, objectId, { data: {} }, {}),
    ).rejects.toMatchObject({
      extensions: { code: 'UNAUTHENTICATED' },
    });
    expect(recordEngine.create).not.toHaveBeenCalled();
  });

  it('requires authentication for every GraphQL record operation', async () => {
    const operations = [
      resolver.getRecord(workspaceId, objectId, recordId, {}),
      resolver.findRecords(workspaceId, objectId, {}),
      resolver.aggregateRecords(
        workspaceId,
        objectId,
        { operations: [{ operation: 'COUNT', as: 'count' }] },
        {},
      ),
      resolver.createRecord(workspaceId, objectId, { data: {} }, {}),
      resolver.bulkCreateRecords(workspaceId, objectId, [], {}),
      resolver.bulkUpdateRecords(workspaceId, objectId, [], {}),
      resolver.bulkDeleteRecords(workspaceId, objectId, [], {}),
      resolver.updateRecord(workspaceId, objectId, recordId, 1, {}, {}),
      resolver.deleteRecord(workspaceId, objectId, recordId, 1, {}),
    ];

    for (const operation of operations) {
      await expect(operation).rejects.toMatchObject({
        extensions: { code: 'UNAUTHENTICATED' },
      });
    }
    expect(authentication.authenticateAccessToken).not.toHaveBeenCalled();
    expect(recordEngine.get).not.toHaveBeenCalled();
    expect(recordEngine.find).not.toHaveBeenCalled();
    expect(recordEngine.aggregate).not.toHaveBeenCalled();
    expect(recordEngine.create).not.toHaveBeenCalled();
    expect(recordEngine.bulkCreate).not.toHaveBeenCalled();
    expect(recordEngine.bulkUpdate).not.toHaveBeenCalled();
    expect(recordEngine.bulkDelete).not.toHaveBeenCalled();
    expect(recordEngine.update).not.toHaveBeenCalled();
    expect(recordEngine.delete).not.toHaveBeenCalled();
  });

  it('rejects an invalid bearer token before invoking the record engine', async () => {
    (authentication.authenticateAccessToken as jest.Mock).mockResolvedValueOnce(
      null,
    );

    await expect(
      resolver.getRecord(workspaceId, objectId, recordId, {
        authorization:
          'Bearer solvia.access.v1.bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      }),
    ).rejects.toMatchObject({ extensions: { code: 'UNAUTHENTICATED' } });
    expect(authentication.authenticateAccessToken).toHaveBeenCalled();
    expect(authentication.authenticateWorkspaceAccess).not.toHaveBeenCalled();
    expect(recordEngine.get).not.toHaveBeenCalled();
  });

  it('preserves domain error codes and serializes arbitrary JSON values', async () => {
    recordEngine.get.mockRejectedValueOnce(
      new RecordEngineError('VERSION_CONFLICT', 'The record changed'),
    );
    const failedRead = resolver.getRecord(
      workspaceId,
      objectId,
      recordId,
      bearerContext,
    );
    await expect(failedRead).rejects.toMatchObject({
      extensions: { code: 'VERSION_CONFLICT' },
    });
    await expect(failedRead).rejects.toBeInstanceOf(GraphQLError);

    const scalar = new GraphQLJsonScalar();
    expect(scalar.serialize({ name: 'Example' })).toEqual({ name: 'Example' });
    expect(scalar.parseValue({ count: 3 })).toEqual({ count: 3 });
  });

  it('masks unexpected persistence errors and keeps their messages out of logs', async () => {
    const logger = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    recordEngine.get.mockRejectedValueOnce(
      new Error('database query exposed private-record-value'),
    );

    try {
      await expect(
        resolver.getRecord(workspaceId, objectId, recordId, bearerContext),
      ).rejects.toMatchObject({
        message: 'Internal server error',
        extensions: { code: 'INTERNAL_SERVER_ERROR' },
      });
      expect(logger.mock.calls.flat().join(' ')).not.toContain(
        'private-record-value',
      );
    } finally {
      logger.mockRestore();
    }
  });

  it('resolves a GraphQL tenant principal from a bearer session and membership', async () => {
    const authentication = {
      authenticateAccessToken: jest
        .fn()
        .mockResolvedValue(authenticatedPrincipal),
      authenticateWorkspaceAccess: jest
        .fn()
        .mockResolvedValue(workspacePrincipal),
    } as unknown as AuthenticationService;
    const secureResolver = new RecordResolver(recordEngine, authentication);
    recordEngine.get.mockResolvedValue(
      {} as Awaited<ReturnType<RecordEngine['get']>>,
    );

    await secureResolver.getRecord(
      workspaceId,
      objectId,
      recordId,
      bearerContext,
    );

    expect(authentication.authenticateAccessToken).toHaveBeenCalled();
    expect(authentication.authenticateWorkspaceAccess).toHaveBeenCalledWith(
      authenticatedPrincipal,
      workspaceId,
    );
    expect(recordEngine.get).toHaveBeenCalledWith(
      {
        workspaceId,
        principal: workspacePrincipal,
        actorId: authenticatedPrincipal.accountId,
      },
      objectId,
      recordId,
      { fields: undefined, includeRelations: undefined },
    );
  });

  it('rejects GraphQL access when the authenticated account has no active workspace membership', async () => {
    const authentication = {
      authenticateAccessToken: jest
        .fn()
        .mockResolvedValue(authenticatedPrincipal),
      authenticateWorkspaceAccess: jest.fn().mockResolvedValue(null),
    } as unknown as AuthenticationService;
    const secureResolver = new RecordResolver(recordEngine, authentication);

    await expect(
      secureResolver.getRecord(workspaceId, objectId, recordId, {
        authorization:
          'Bearer solvia.access.v1.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      }),
    ).rejects.toMatchObject({ extensions: { code: 'FORBIDDEN' } });
    expect(recordEngine.get).not.toHaveBeenCalled();
  });
});
