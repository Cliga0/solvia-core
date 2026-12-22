import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';

import {
  AUTHENTICATION_TRANSACTION_BRAND,
  AuthenticationTransaction,
  AuthenticationTransactionManager,
  IdentityAccessError,
} from '@solvia/identity-access';

export class PostgresAuthenticationTransaction implements AuthenticationTransaction {
  readonly [AUTHENTICATION_TRANSACTION_BRAND] = true as const;

  constructor(readonly manager: EntityManager) {}
}

export class PostgresAuthenticationTransactionManager implements AuthenticationTransactionManager {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async transaction<T>(
    work: (transaction: AuthenticationTransaction) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.dataSource.transaction(
        'READ COMMITTED',
        async (manager) =>
          await work(new PostgresAuthenticationTransaction(manager)),
      );
    } catch (error) {
      throw mapAuthenticationPersistenceError(error);
    }
  }
}

export function getPostgresAuthenticationManager(
  transaction: AuthenticationTransaction,
): EntityManager {
  if (!(transaction instanceof PostgresAuthenticationTransaction)) {
    throw new IdentityAccessError(
      'PERSISTENCE_ERROR',
      'A PostgreSQL authentication transaction is required by this adapter',
    );
  }

  return transaction.manager;
}

export function mapAuthenticationPersistenceError(error: unknown): Error {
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
      'Authentication data conflicts with an existing record',
      { cause: error },
    );
  }
  if (code === '23503') {
    return new IdentityAccessError(
      'NOT_FOUND',
      'A referenced account or session does not exist',
      { cause: error },
    );
  }
  if (code === '40001' || code === '40P01') {
    return new IdentityAccessError(
      'VERSION_CONFLICT',
      'Authentication state changed concurrently; retry the operation',
      { cause: error },
    );
  }

  return new IdentityAccessError(
    'PERSISTENCE_ERROR',
    'Authentication persistence failed',
    { cause: error },
  );
}
