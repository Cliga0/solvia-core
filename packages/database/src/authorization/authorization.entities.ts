import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryColumn,
  Unique,
  UpdateDateColumn,
} from 'typeorm';

import {
  type ActorType,
  type AuthorizationScope,
  type AuthorizationConstraint,
  type ConditionExpression,
  type PermissionEffect,
  type RelationshipType,
} from '@solvia/authorization';

@Entity({ name: 'authorization_role', schema: 'solvia_authorization' })
@Unique('uq_solvia_authorization_role_id_scope', [
  'id',
  'scopeType',
  'organizationId',
  'workspaceId',
])
@Unique('uq_solvia_authorization_role_id_scope_key', ['id', 'scopeKey'])
@Check(
  'ck_solvia_authorization_role_scope',
  '("scope_type" = \'PLATFORM\' AND "organization_id" IS NULL AND "workspace_id" IS NULL) OR ("scope_type" = \'ORGANIZATION\' AND "organization_id" IS NOT NULL AND "workspace_id" IS NULL) OR ("scope_type" = \'WORKSPACE\' AND "organization_id" IS NOT NULL AND "workspace_id" IS NOT NULL)',
)
@Index('uq_solvia_authorization_role_workspace_name', ['workspaceId', 'name'], {
  unique: true,
  where: '"scope_type" = \'WORKSPACE\'',
})
@Index(
  'uq_solvia_authorization_role_organization_name',
  ['organizationId', 'name'],
  {
    unique: true,
    where: '"scope_type" = \'ORGANIZATION\'',
  },
)
@Index('uq_solvia_authorization_role_platform_name', ['name'], {
  unique: true,
  where: '"scope_type" = \'PLATFORM\'',
})
export class AuthorizationRoleEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'scope_type', type: 'varchar', length: 16 })
  scopeType!: AuthorizationScope['kind'];

  @Column({ name: 'organization_id', type: 'uuid', nullable: true })
  organizationId!: string | null;

  @Column({ name: 'workspace_id', type: 'uuid', nullable: true })
  workspaceId!: string | null;

  @Column({
    name: 'scope_key',
    type: 'varchar',
    length: 160,
    insert: false,
    update: false,
  })
  scopeKey!: string;

  @Column({ type: 'varchar', length: 120 })
  name!: string;

  @Column({ type: 'varchar', length: 16 })
  status!: 'ACTIVE' | 'DISABLED';

  @Column({ type: 'integer', default: 1 })
  version!: number;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;
}

@Entity({
  name: 'authorization_role_permission',
  schema: 'solvia_authorization',
})
export class AuthorizationRolePermissionEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'role_id', type: 'uuid' })
  roleId!: string;

  @Column({ type: 'varchar', length: 128 })
  action!: string;

  @Column({ name: 'resource_type', type: 'varchar', length: 128 })
  resourceType!: string;

  @Column({ name: 'resource_id', type: 'uuid', nullable: true })
  resourceId!: string | null;

  @Column({ type: 'varchar', length: 8 })
  effect!: PermissionEffect;

  @Column({ type: 'jsonb', nullable: true })
  condition!: ConditionExpression | null;

  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" })
  constraints!: readonly AuthorizationConstraint[];
}

@Entity({
  name: 'authorization_role_assignment',
  schema: 'solvia_authorization',
})
@Check(
  'ck_solvia_authorization_assignment_scope',
  '("scope_type" = \'PLATFORM\' AND "organization_id" IS NULL AND "workspace_id" IS NULL) OR ("scope_type" = \'ORGANIZATION\' AND "organization_id" IS NOT NULL AND "workspace_id" IS NULL) OR ("scope_type" = \'WORKSPACE\' AND "organization_id" IS NOT NULL AND "workspace_id" IS NOT NULL)',
)
@Check(
  'ck_solvia_authorization_assignment_subject',
  '("subject_type" = \'HUMAN\' AND "account_id" = "subject_id") OR ("subject_type" <> \'HUMAN\' AND "account_id" IS NULL)',
)
@Index('idx_solvia_authorization_assignment_subject_scope', [
  'subjectType',
  'subjectId',
  'scopeType',
  'organizationId',
  'workspaceId',
])
@Index(
  'uq_solvia_authorization_assignment_workspace',
  ['subjectType', 'subjectId', 'roleId', 'workspaceId'],
  {
    unique: true,
    where: '"scope_type" = \'WORKSPACE\' AND "status" = \'ACTIVE\'',
  },
)
@Index(
  'uq_solvia_authorization_assignment_organization',
  ['subjectType', 'subjectId', 'roleId', 'organizationId'],
  {
    unique: true,
    where: '"scope_type" = \'ORGANIZATION\' AND "status" = \'ACTIVE\'',
  },
)
@Index(
  'uq_solvia_authorization_assignment_platform',
  ['subjectType', 'subjectId', 'roleId'],
  {
    unique: true,
    where: '"scope_type" = \'PLATFORM\' AND "status" = \'ACTIVE\'',
  },
)
@Index('idx_solvia_authorization_assignment_role_scope', [
  'roleId',
  'scopeType',
  'organizationId',
  'workspaceId',
])
export class AuthorizationRoleAssignmentEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'subject_type', type: 'varchar', length: 16 })
  subjectType!: ActorType;

  @Column({ name: 'subject_id', type: 'uuid' })
  subjectId!: string;

  @Column({ name: 'account_id', type: 'uuid', nullable: true })
  accountId!: string | null;

  @Column({ name: 'role_id', type: 'uuid' })
  roleId!: string;

  @Column({ name: 'scope_type', type: 'varchar', length: 16 })
  scopeType!: AuthorizationScope['kind'];

  @Column({ name: 'organization_id', type: 'uuid', nullable: true })
  organizationId!: string | null;

  @Column({ name: 'workspace_id', type: 'uuid', nullable: true })
  workspaceId!: string | null;

  @Column({
    name: 'scope_key',
    type: 'varchar',
    length: 160,
    insert: false,
    update: false,
  })
  scopeKey!: string;

  @Column({ type: 'varchar', length: 16 })
  status!: 'ACTIVE' | 'REVOKED' | 'SUSPENDED';

  @Column({ name: 'valid_from', type: 'timestamptz', nullable: true })
  validFrom!: Date | null;

  @Column({ name: 'valid_until', type: 'timestamptz', nullable: true })
  validUntil!: Date | null;

  @Column({ type: 'integer', default: 1 })
  version!: number;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;
}

@Entity({ name: 'authorization_policy', schema: 'solvia_authorization' })
@Unique('uq_solvia_authorization_policy_id_scope', [
  'id',
  'scopeType',
  'organizationId',
  'workspaceId',
])
@Check(
  'ck_solvia_authorization_policy_scope',
  '("scope_type" = \'PLATFORM\' AND "organization_id" IS NULL AND "workspace_id" IS NULL) OR ("scope_type" = \'ORGANIZATION\' AND "organization_id" IS NOT NULL AND "workspace_id" IS NULL) OR ("scope_type" = \'WORKSPACE\' AND "organization_id" IS NOT NULL AND "workspace_id" IS NOT NULL)',
)
export class AuthorizationPolicyEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'scope_type', type: 'varchar', length: 16 })
  scopeType!: AuthorizationScope['kind'];

  @Column({ name: 'organization_id', type: 'uuid', nullable: true })
  organizationId!: string | null;

  @Column({ name: 'workspace_id', type: 'uuid', nullable: true })
  workspaceId!: string | null;

  @Column({ type: 'varchar', length: 16 })
  status!: 'DRAFT' | 'ACTIVE' | 'DISABLED';

  @Column({ type: 'integer', default: 1 })
  revision!: number;

  @Column({ name: 'valid_from', type: 'timestamptz', nullable: true })
  validFrom!: Date | null;

  @Column({ name: 'valid_until', type: 'timestamptz', nullable: true })
  validUntil!: Date | null;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;
}

@Entity({ name: 'authorization_policy_rule', schema: 'solvia_authorization' })
export class AuthorizationPolicyRuleEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'policy_id', type: 'uuid' })
  policyId!: string;

  @Column({ type: 'varchar', length: 128 })
  action!: string;

  @Column({ name: 'resource_type', type: 'varchar', length: 128 })
  resourceType!: string;

  @Column({ name: 'resource_id', type: 'uuid', nullable: true })
  resourceId!: string | null;

  @Column({ type: 'varchar', length: 8 })
  effect!: PermissionEffect;

  @Column({
    name: 'relationship_type',
    type: 'varchar',
    length: 24,
    nullable: true,
  })
  relationshipType!: RelationshipType | null;

  @Column({ type: 'jsonb', nullable: true })
  condition!: ConditionExpression | null;

  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" })
  constraints!: readonly AuthorizationConstraint[];
}

@Entity({ name: 'authorization_relationship', schema: 'solvia_authorization' })
@Check(
  'ck_solvia_authorization_relationship_scope',
  '("scope_type" = \'PLATFORM\' AND "organization_id" IS NULL AND "workspace_id" IS NULL) OR ("scope_type" = \'ORGANIZATION\' AND "organization_id" IS NOT NULL AND "workspace_id" IS NULL) OR ("scope_type" = \'WORKSPACE\' AND "organization_id" IS NOT NULL AND "workspace_id" IS NOT NULL)',
)
@Check(
  'ck_solvia_authorization_relationship_subject',
  '("subject_type" = \'HUMAN\' AND "account_id" = "subject_id") OR ("subject_type" <> \'HUMAN\' AND "account_id" IS NULL)',
)
@Index('idx_solvia_authorization_relationship_lookup', [
  'subjectType',
  'subjectId',
  'resourceType',
  'resourceId',
  'status',
])
export class AuthorizationRelationshipEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ type: 'varchar', length: 24 })
  relationshipType!: RelationshipType;

  @Column({ name: 'subject_type', type: 'varchar', length: 16 })
  subjectType!: ActorType;

  @Column({ name: 'subject_id', type: 'uuid' })
  subjectId!: string;

  @Column({ name: 'account_id', type: 'uuid', nullable: true })
  accountId!: string | null;

  @Column({ name: 'resource_type', type: 'varchar', length: 128 })
  resourceType!: string;

  @Column({ name: 'resource_id', type: 'uuid' })
  resourceId!: string;

  @Column({ name: 'scope_type', type: 'varchar', length: 16 })
  scopeType!: AuthorizationScope['kind'];

  @Column({ name: 'organization_id', type: 'uuid', nullable: true })
  organizationId!: string | null;

  @Column({ name: 'workspace_id', type: 'uuid', nullable: true })
  workspaceId!: string | null;

  @Column({ type: 'varchar', length: 16 })
  status!: 'ACTIVE' | 'REVOKED';

  @Column({ name: 'valid_from', type: 'timestamptz', nullable: true })
  validFrom!: Date | null;

  @Column({ name: 'valid_until', type: 'timestamptz', nullable: true })
  validUntil!: Date | null;

  @Column({ type: 'integer', default: 1 })
  version!: number;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;
}

@Entity({
  name: 'authorization_scope_revision',
  schema: 'solvia_authorization',
})
export class AuthorizationScopeRevisionEntity {
  @PrimaryColumn({ name: 'scope_key', type: 'varchar', length: 160 })
  scopeKey!: string;

  @Column({ name: 'scope_type', type: 'varchar', length: 16 })
  scopeType!: AuthorizationScope['kind'];

  @Column({ name: 'organization_id', type: 'uuid', nullable: true })
  organizationId!: string | null;

  @Column({ name: 'workspace_id', type: 'uuid', nullable: true })
  workspaceId!: string | null;

  @Column({ type: 'integer', default: 1 })
  revision!: number;
}
