import {
  RecordOutboxEvent,
  RecordOutboxPort,
  RecordTransaction,
} from '@solvia/record-engine';

import { getPostgresRecordManager } from './postgres-record-transaction';

export class PostgresRecordOutbox implements RecordOutboxPort {
  async append(
    transaction: RecordTransaction,
    event: RecordOutboxEvent,
  ): Promise<void> {
    const manager = getPostgresRecordManager(transaction);
    await manager.query(
      `INSERT INTO "solvia_records"."record_outbox" ("id", "workspace_id", "object_id", "record_id", "actor_id", "operation", "record_version", "occurred_at", "snapshot") VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)`,
      [
        event.id,
        event.workspaceId,
        event.objectId,
        event.recordId,
        event.actorId,
        event.operation,
        event.recordVersion,
        event.occurredAt,
        JSON.stringify(event.snapshot),
      ],
    );
    await manager.query(
      `INSERT INTO "solvia_records"."record_audit" ("id", "workspace_id", "object_id", "record_id", "actor_id", "operation", "record_version", "occurred_at") VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        event.id,
        event.workspaceId,
        event.objectId,
        event.recordId,
        event.actorId,
        event.operation,
        event.recordVersion,
        event.occurredAt,
      ],
    );
  }
}
