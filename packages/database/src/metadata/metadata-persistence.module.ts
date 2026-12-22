import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { PostgresMetadataRepository } from './postgres-metadata.repository';
import {
  MetadataFieldEntity,
  MetadataObjectEntity,
  MetadataRelationEntity,
} from './metadata.entities';

export const METADATA_REPOSITORY = Symbol('METADATA_REPOSITORY');

@Module({
  imports: [
    TypeOrmModule.forFeature([
      MetadataObjectEntity,
      MetadataFieldEntity,
      MetadataRelationEntity,
    ]),
  ],
  providers: [
    PostgresMetadataRepository,
    {
      provide: METADATA_REPOSITORY,
      useExisting: PostgresMetadataRepository,
    },
  ],
  exports: [METADATA_REPOSITORY],
})
export class MetadataPersistenceModule {}
