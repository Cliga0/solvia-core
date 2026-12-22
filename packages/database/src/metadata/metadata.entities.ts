import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  Unique,
  UpdateDateColumn,
} from 'typeorm';

import {
  FieldConstraints,
  FieldDataType,
  MetadataOrigin,
  RelationCardinality,
  RelationDeleteBehavior,
} from '@solvia/metadata-engine';

@Entity({ name: 'metadata_object', schema: 'solvia_metadata' })
@Unique('uq_solvia_metadata_object_workspace_id_id', ['workspaceId', 'id'])
@Unique('uq_solvia_metadata_object_workspace_name', ['workspaceId', 'name'])
@Index(
  'uq_solvia_metadata_object_workspace_universal_id',
  ['workspaceId', 'universalId'],
  { unique: true, where: '"universal_id" IS NOT NULL' },
)
export class MetadataObjectEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid', name: 'workspace_id' })
  workspaceId!: string;

  @Column({
    type: 'varchar',
    length: 200,
    nullable: true,
    name: 'universal_id',
  })
  universalId!: string | null;

  @Column({ type: 'varchar', length: 63 })
  name!: string;

  @Column({ type: 'varchar', length: 120 })
  label!: string;

  @Column({ type: 'text', nullable: true })
  description!: string | null;

  @Column({ type: 'varchar', length: 16 })
  origin!: MetadataOrigin;

  @Column({ type: 'integer', default: 1 })
  version!: number;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;
}

@Entity({ name: 'metadata_field', schema: 'solvia_metadata' })
@Unique('uq_solvia_metadata_field_workspace_id_id', ['workspaceId', 'id'])
@Unique('uq_solvia_metadata_field_workspace_object_name', [
  'workspaceId',
  'objectId',
  'name',
])
@Index(
  'uq_solvia_metadata_field_workspace_universal_id',
  ['workspaceId', 'universalId'],
  { unique: true, where: '"universal_id" IS NOT NULL' },
)
export class MetadataFieldEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid', name: 'workspace_id' })
  workspaceId!: string;

  @Column({ type: 'uuid', name: 'object_id' })
  objectId!: string;

  @Column({
    type: 'varchar',
    length: 200,
    nullable: true,
    name: 'universal_id',
  })
  universalId!: string | null;

  @Column({ type: 'varchar', length: 63 })
  name!: string;

  @Column({ type: 'varchar', length: 120 })
  label!: string;

  @Column({ type: 'varchar', length: 16, name: 'data_type' })
  dataType!: FieldDataType;

  @Column({ type: 'text', nullable: true })
  description!: string | null;

  @Column({
    type: 'jsonb',
    default: () => "'{}'::jsonb",
  })
  constraints!: FieldConstraints;

  @Column({ type: 'varchar', length: 16 })
  origin!: MetadataOrigin;

  @Column({ type: 'integer', default: 1 })
  version!: number;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;
}

@Entity({ name: 'metadata_relation', schema: 'solvia_metadata' })
@Unique('uq_solvia_metadata_relation_workspace_id_id', ['workspaceId', 'id'])
@Unique('uq_solvia_metadata_relation_source_name', [
  'workspaceId',
  'sourceObjectId',
  'sourceName',
])
@Unique('uq_solvia_metadata_relation_target_name', [
  'workspaceId',
  'targetObjectId',
  'targetName',
])
@Index('idx_solvia_metadata_relation_workspace_source', [
  'workspaceId',
  'sourceObjectId',
])
@Index('idx_solvia_metadata_relation_workspace_target', [
  'workspaceId',
  'targetObjectId',
])
@Index(
  'uq_solvia_metadata_relation_workspace_universal_id',
  ['workspaceId', 'universalId'],
  { unique: true, where: '"universal_id" IS NOT NULL' },
)
export class MetadataRelationEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid', name: 'workspace_id' })
  workspaceId!: string;

  @Column({ type: 'uuid', name: 'source_object_id' })
  sourceObjectId!: string;

  @Column({ type: 'uuid', name: 'target_object_id' })
  targetObjectId!: string;

  @Column({
    type: 'varchar',
    length: 200,
    nullable: true,
    name: 'universal_id',
  })
  universalId!: string | null;

  @Column({ type: 'varchar', length: 63, name: 'source_name' })
  sourceName!: string;

  @Column({ type: 'varchar', length: 63, name: 'target_name' })
  targetName!: string;

  @Column({ type: 'varchar', length: 32 })
  cardinality!: RelationCardinality;

  @Column({ type: 'boolean', default: false })
  required!: boolean;

  @Column({ type: 'varchar', length: 16, name: 'on_delete' })
  onDelete!: RelationDeleteBehavior;

  @Column({ type: 'varchar', length: 16 })
  origin!: MetadataOrigin;

  @Column({ type: 'integer', default: 1 })
  version!: number;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;
}
