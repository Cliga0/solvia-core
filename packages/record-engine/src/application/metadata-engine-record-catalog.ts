import {
  MetadataEngine,
  MetadataEngineError,
  MetadataScope,
} from '@solvia/metadata-engine';

import { RecordEngineError } from '../domain/record-engine.error';
import { RecordMetadataProvider, RecordTransaction } from './record.ports';

export class MetadataEngineRecordCatalog implements RecordMetadataProvider {
  constructor(private readonly metadataEngine: MetadataEngine) {}

  async getSchemaSnapshot(
    scope: MetadataScope,
    objectId: string,
    transaction: RecordTransaction,
  ) {
    try {
      return await this.metadataEngine.getSchemaSnapshot(
        scope,
        objectId,
        transaction,
      );
    } catch (error) {
      if (error instanceof MetadataEngineError && error.code === 'NOT_FOUND') {
        throw new RecordEngineError(
          'NOT_FOUND',
          'Object metadata was not found',
          {
            cause: error,
          },
        );
      }
      if (
        error instanceof MetadataEngineError &&
        error.code === 'INVALID_INPUT'
      ) {
        throw new RecordEngineError(
          'INVALID_METADATA',
          'Object metadata is invalid',
          {
            cause: error,
          },
        );
      }
      throw error;
    }
  }
}
