import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';

import {
  RecordEngineError,
  RecordTransaction,
  RECORD_TRANSACTION_BRAND,
  RecordTransactionManager,
} from '@solvia/record-engine';
import { PostgresMetadataTransaction } from '../metadata/postgres-metadata.transaction';

export class PostgresRecordTransaction
  extends PostgresMetadataTransaction
  implements RecordTransaction
{
  readonly [RECORD_TRANSACTION_BRAND] = true as const;
}

export class PostgresRecordTransactionManager implements RecordTransactionManager {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async transaction<T>(
    work: (transaction: RecordTransaction) => Promise<T>,
  ): Promise<T> {
    return await this.dataSource.transaction(
      'REPEATABLE READ',
      async (manager) => await work(new PostgresRecordTransaction(manager)),
    );
  }
}

export function getPostgresRecordManager(
  transaction: RecordTransaction,
): EntityManager {
  if (!(transaction instanceof PostgresRecordTransaction)) {
    throw new RecordEngineError(
      'PERSISTENCE_ERROR',
      'A PostgreSQL record transaction is required by this adapter',
    );
  }

  return transaction.manager;
}
