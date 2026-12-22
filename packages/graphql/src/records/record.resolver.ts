import { Inject, Logger, Optional } from '@nestjs/common';
import { Args, Context, Int, Mutation, Query, Resolver } from '@nestjs/graphql';
import { AuthenticationService } from '@solvia/identity-access';
import {
  RecordEngine,
  RecordEngineError,
  RecordRelationSelection,
  RecordAggregateRequest,
  RecordBulkDeleteItem,
  RecordBulkUpdateItem,
} from '@solvia/record-engine';
import { GraphQLError } from 'graphql';

import { GraphQLJsonScalar } from './graphql-json.scalar';

type RecordGraphQLContext = {
  authorization?: string;
};

@Resolver()
export class RecordResolver {
  private readonly logger = new Logger(RecordResolver.name);

  constructor(
    @Inject(RecordEngine) private readonly recordEngine: RecordEngine,
    @Optional()
    @Inject(AuthenticationService)
    private readonly authentication?: AuthenticationService,
  ) {}

  @Query(() => GraphQLJsonScalar, { name: 'record' })
  async getRecord(
    @Args('workspaceId') workspaceId: string,
    @Args('objectId') objectId: string,
    @Args('recordId') recordId: string,
    @Context() context: RecordGraphQLContext,
    @Args('fields', { type: () => [String], nullable: true }) fields?: string[],
    @Args('includeRelations', { nullable: true }) includeRelations?: boolean,
    @Args('relations', { type: () => GraphQLJsonScalar, nullable: true })
    relations?: RecordRelationSelection,
  ) {
    return await this.invoke(async () =>
      this.recordEngine.get(
        await this.executionContext(context, workspaceId),
        objectId,
        recordId,
        { fields, includeRelations: relations ?? includeRelations },
      ),
    );
  }

  @Query(() => GraphQLJsonScalar, { name: 'records' })
  async findRecords(
    @Args('workspaceId') workspaceId: string,
    @Args('objectId') objectId: string,
    @Context() context: RecordGraphQLContext,
    @Args('query', { type: () => GraphQLJsonScalar, nullable: true })
    query?: Record<string, unknown>,
  ) {
    return await this.invoke(async () =>
      this.recordEngine.find(
        await this.executionContext(context, workspaceId),
        objectId,
        query,
      ),
    );
  }

  @Query(() => GraphQLJsonScalar, { name: 'aggregateRecords' })
  async aggregateRecords(
    @Args('workspaceId') workspaceId: string,
    @Args('objectId') objectId: string,
    @Args('query', { type: () => GraphQLJsonScalar })
    query: RecordAggregateRequest,
    @Context() context: RecordGraphQLContext,
  ) {
    return await this.invoke(async () =>
      this.recordEngine.aggregate(
        await this.executionContext(context, workspaceId),
        objectId,
        query,
      ),
    );
  }

  @Mutation(() => GraphQLJsonScalar, { name: 'createRecord' })
  async createRecord(
    @Args('workspaceId') workspaceId: string,
    @Args('objectId') objectId: string,
    @Args('input', { type: () => GraphQLJsonScalar }) input: unknown,
    @Context() context: RecordGraphQLContext,
  ) {
    return await this.invoke(async () =>
      this.recordEngine.create(
        await this.executionContext(context, workspaceId),
        objectId,
        input,
      ),
    );
  }

  @Mutation(() => GraphQLJsonScalar, { name: 'bulkCreateRecords' })
  async bulkCreateRecords(
    @Args('workspaceId') workspaceId: string,
    @Args('objectId') objectId: string,
    @Args('records', { type: () => GraphQLJsonScalar }) records: unknown,
    @Context() context: RecordGraphQLContext,
  ) {
    return await this.invoke(async () =>
      this.recordEngine.bulkCreate(
        await this.executionContext(context, workspaceId),
        objectId,
        requireArray(records),
      ),
    );
  }

  @Mutation(() => GraphQLJsonScalar, { name: 'bulkUpdateRecords' })
  async bulkUpdateRecords(
    @Args('workspaceId') workspaceId: string,
    @Args('objectId') objectId: string,
    @Args('items', { type: () => GraphQLJsonScalar }) items: unknown,
    @Context() context: RecordGraphQLContext,
  ) {
    return await this.invoke(async () =>
      this.recordEngine.bulkUpdate(
        await this.executionContext(context, workspaceId),
        objectId,
        requireArray(items) as RecordBulkUpdateItem[],
      ),
    );
  }

  @Mutation(() => GraphQLJsonScalar, { name: 'bulkDeleteRecords' })
  async bulkDeleteRecords(
    @Args('workspaceId') workspaceId: string,
    @Args('objectId') objectId: string,
    @Args('items', { type: () => GraphQLJsonScalar }) items: unknown,
    @Context() context: RecordGraphQLContext,
  ) {
    return await this.invoke(async () =>
      this.recordEngine.bulkDelete(
        await this.executionContext(context, workspaceId),
        objectId,
        requireArray(items) as RecordBulkDeleteItem[],
        'soft',
      ),
    );
  }

  @Mutation(() => GraphQLJsonScalar, { name: 'updateRecord' })
  async updateRecord(
    @Args('workspaceId') workspaceId: string,
    @Args('objectId') objectId: string,
    @Args('recordId') recordId: string,
    @Args('expectedVersion', { type: () => Int }) expectedVersion: number,
    @Args('input', { type: () => GraphQLJsonScalar }) input: unknown,
    @Context() context: RecordGraphQLContext,
  ) {
    return await this.invoke(async () =>
      this.recordEngine.update(
        await this.executionContext(context, workspaceId),
        objectId,
        recordId,
        expectedVersion,
        input,
      ),
    );
  }

  @Mutation(() => GraphQLJsonScalar, { name: 'deleteRecord' })
  async deleteRecord(
    @Args('workspaceId') workspaceId: string,
    @Args('objectId') objectId: string,
    @Args('recordId') recordId: string,
    @Args('expectedVersion', { type: () => Int }) expectedVersion: number,
    @Context() context: RecordGraphQLContext,
  ) {
    return await this.invoke(async () => {
      await this.recordEngine.delete(
        await this.executionContext(context, workspaceId),
        objectId,
        recordId,
        expectedVersion,
        'soft',
      );
      return { deleted: true, mode: 'soft' };
    });
  }

  private async executionContext(
    context: RecordGraphQLContext | null | undefined,
    workspaceId: string,
  ): Promise<{
    workspaceId: string;
    principal: unknown;
    actorId?: string | null;
  }> {
    const authorization =
      context !== null && typeof context === 'object'
        ? context.authorization
        : undefined;
    const match =
      typeof authorization === 'string'
        ? /^Bearer ([^\s]+)$/i.exec(authorization)
        : null;
    if (!match || !this.authentication) {
      throw authenticationGraphQLError('UNAUTHENTICATED');
    }
    const authenticated = await this.authentication.authenticateAccessToken(
      match[1],
    );
    if (!authenticated) {
      throw authenticationGraphQLError('UNAUTHENTICATED');
    }
    const principal = await this.authentication.authenticateWorkspaceAccess(
      authenticated,
      workspaceId,
    );
    if (!principal) {
      throw authenticationGraphQLError('FORBIDDEN');
    }
    return { workspaceId, principal, actorId: principal.accountId };
  }

  private async invoke<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof RecordEngineError) {
        throw new GraphQLError(error.message, {
          extensions: { code: error.code },
          originalError: error,
        });
      }
      if (error instanceof GraphQLError) {
        throw error;
      }
      const safeStack =
        error instanceof Error
          ? error.stack?.split('\n').slice(1).join('\n')
          : undefined;
      this.logger.error('Record GraphQL operation failed', safeStack);
      throw new GraphQLError('Internal server error', {
        extensions: { code: 'INTERNAL_SERVER_ERROR' },
      });
    }
  }
}

function requireArray(value: unknown): unknown[] {
  if (!Array.isArray(value)) {
    throw new GraphQLError('Expected an array', {
      extensions: { code: 'INVALID_INPUT' },
    });
  }
  return value;
}

function authenticationGraphQLError(
  code: 'UNAUTHENTICATED' | 'FORBIDDEN',
): GraphQLError {
  return new GraphQLError(
    code === 'UNAUTHENTICATED'
      ? 'Authentication required'
      : 'Workspace access denied',
    { extensions: { code } },
  );
}
