import { EntityManager } from 'typeorm';

import {
  METADATA_TRANSACTION_BRAND,
  MetadataEngineError,
  MetadataTransaction,
} from '@solvia/metadata-engine';

export class PostgresMetadataTransaction implements MetadataTransaction {
  readonly [METADATA_TRANSACTION_BRAND] = true as const;

  constructor(readonly manager: EntityManager) {}
}

export function createPostgresMetadataTransaction(
  manager: EntityManager,
): MetadataTransaction {
  return new PostgresMetadataTransaction(manager);
}

export function getPostgresMetadataManager(
  transaction: MetadataTransaction,
): EntityManager {
  if (
    !(transaction instanceof PostgresMetadataTransaction) ||
    transaction[METADATA_TRANSACTION_BRAND] !== true
  ) {
    throw new MetadataEngineError(
      'PERSISTENCE_CONFLICT',
      'A PostgreSQL metadata transaction is required by this adapter',
    );
  }
  return transaction.manager;
}
