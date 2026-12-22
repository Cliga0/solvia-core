import { Module } from '@nestjs/common';

import {
  RECORD_OUTBOX,
  RECORD_REPOSITORY,
  RECORD_TRANSACTION_MANAGER,
} from '@solvia/record-engine';

import { PostgresRecordOutbox } from './postgres-record-outbox';
import { PostgresRecordRepository } from './postgres-record.repository';
import { PostgresRecordTransactionManager } from './postgres-record-transaction';

@Module({
  providers: [
    PostgresRecordRepository,
    PostgresRecordTransactionManager,
    PostgresRecordOutbox,
    { provide: RECORD_REPOSITORY, useExisting: PostgresRecordRepository },
    {
      provide: RECORD_TRANSACTION_MANAGER,
      useExisting: PostgresRecordTransactionManager,
    },
    { provide: RECORD_OUTBOX, useExisting: PostgresRecordOutbox },
  ],
  exports: [RECORD_REPOSITORY, RECORD_TRANSACTION_MANAGER, RECORD_OUTBOX],
})
export class RecordPersistenceModule {}
