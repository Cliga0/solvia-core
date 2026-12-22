import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';

import {
  IDENTITY_ACCESS_TRANSACTION_BRAND,
  IdentityAccessError,
  IdentityAccessTransaction,
  IdentityAccessTransactionManager,
} from '@solvia/identity-access';

export class PostgresIdentityAccessTransaction implements IdentityAccessTransaction {
  readonly [IDENTITY_ACCESS_TRANSACTION_BRAND] = true as const;

  constructor(readonly manager: EntityManager) {}
}

export class PostgresIdentityAccessTransactionManager implements IdentityAccessTransactionManager {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async transaction<T>(
    work: (transaction: IdentityAccessTransaction) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.dataSource.transaction(
        'READ COMMITTED',
        async (manager) =>
          await work(new PostgresIdentityAccessTransaction(manager)),
      );
    } catch (error) {
      throw mapIdentityPersistenceError(error);
    }
  }
}

export function getPostgresIdentityAccessManager(
  transaction: IdentityAccessTransaction,
): EntityManager {
  if (!(transaction instanceof PostgresIdentityAccessTransaction)) {
    throw new IdentityAccessError(
      'PERSISTENCE_ERROR',
      'A PostgreSQL identity transaction is required by this adapter',
    );
  }

  return transaction.manager;
}

export function mapIdentityPersistenceError(error: unknown): Error {
  if (error instanceof IdentityAccessError) {
    return error;
  }

  const driverError =
    error !== null && typeof error === 'object' && 'driverError' in error
      ? (error as { driverError?: unknown }).driverError
      : error;
  const code =
    driverError !== null &&
    typeof driverError === 'object' &&
    'code' in driverError
      ? String((driverError as { code?: unknown }).code)
      : undefined;

  if (code === '23505') {
    return new IdentityAccessError(
      'CONFLICT',
      'Identity or membership data conflicts with an existing record',
      { cause: error },
    );
  }
  if (code === '23503') {
    return new IdentityAccessError(
      'NOT_FOUND',
      'A referenced account or tenancy does not exist',
      { cause: error },
    );
  }
  if (code === '23514' || code === '22P02' || code === '22001') {
    return new IdentityAccessError(
      'INVALID_INPUT',
      'Identity or tenancy data violates a persistence constraint',
      { cause: error },
    );
  }
  if (code === '40001' || code === '40P01') {
    return new IdentityAccessError(
      'CONFLICT',
      'The operation conflicted with another transaction; retry it',
      { cause: error },
    );
  }

  return new IdentityAccessError(
    'PERSISTENCE_ERROR',
    'Identity or tenancy persistence failed',
    { cause: error },
  );
}
