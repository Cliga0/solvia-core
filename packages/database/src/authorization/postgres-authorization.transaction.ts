import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';

import {
  AUTHORIZATION_TRANSACTION_BRAND,
  AuthorizationError,
  type AuthorizationScope,
  type AuthorizationTransaction,
  type AuthorizationTransactionManager,
  scopeKey,
} from '@solvia/authorization';

export class PostgresAuthorizationTransaction implements AuthorizationTransaction {
  readonly [AUTHORIZATION_TRANSACTION_BRAND] = true as const;

  constructor(readonly manager: EntityManager) {}
}

@Injectable()
export class PostgresAuthorizationTransactionManager implements AuthorizationTransactionManager {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async transaction<T>(
    scope: AuthorizationScope,
    work: (transaction: AuthorizationTransaction) => Promise<T>,
  ): Promise<T> {
    return await this.dataSource.transaction(
      'READ COMMITTED',
      async (manager) => {
        const resolvedScope = await this.resolveScope(manager, scope);
        await manager.query(
          'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
          [scopeKey(resolvedScope)],
        );
        return await work(new PostgresAuthorizationTransaction(manager));
      },
    );
  }

  private async resolveScope(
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

export function getPostgresAuthorizationManager(
  transaction: AuthorizationTransaction,
): EntityManager {
  if (
    !(transaction instanceof PostgresAuthorizationTransaction) ||
    transaction[AUTHORIZATION_TRANSACTION_BRAND] !== true
  ) {
    throw new AuthorizationError(
      'PERSISTENCE_ERROR',
      'Authorization transaction belongs to another persistence adapter',
    );
  }
  return transaction.manager;
}
