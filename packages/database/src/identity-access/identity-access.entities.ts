import {
  CreateDateColumn,
  Entity,
  Index,
  PrimaryColumn,
  Unique,
  UpdateDateColumn,
  Column,
} from 'typeorm';

import {
  AccountStatus,
  MembershipStatus,
  OrganizationStatus,
  OrganizationType,
  WorkspaceStatus,
} from '@solvia/identity-access';

@Entity({ name: 'account', schema: 'solvia_identity' })
@Unique('uq_solvia_identity_account_id_primary_email', ['id', 'primaryEmailId'])
export class AccountEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ type: 'uuid', name: 'primary_email_id' })
  primaryEmailId!: string;

  @Column({ type: 'varchar', length: 24 })
  status!: AccountStatus;

  @Column({ type: 'timestamptz', nullable: true, name: 'deactivated_at' })
  deactivatedAt!: Date | null;

  @Column({ type: 'integer', default: 1 })
  version!: number;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;
}

@Entity({ name: 'account_email', schema: 'solvia_identity' })
@Unique('uq_solvia_identity_account_email_account_id_id', ['accountId', 'id'])
@Index('uq_solvia_identity_account_email_normalized', ['normalizedEmail'], {
  unique: true,
})
export class AccountEmailEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ type: 'uuid', name: 'account_id' })
  accountId!: string;

  @Column({ type: 'varchar', length: 320, name: 'normalized_email' })
  normalizedEmail!: string;

  @Column({ type: 'timestamptz', nullable: true, name: 'verified_at' })
  verifiedAt!: Date | null;

  @Column({ type: 'integer', default: 1 })
  version!: number;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;
}

@Entity({ name: 'organization', schema: 'solvia_identity' })
export class OrganizationEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ type: 'varchar', length: 120 })
  name!: string;

  @Column({ type: 'varchar', length: 16 })
  type!: OrganizationType;

  @Column({ type: 'varchar', length: 16 })
  status!: OrganizationStatus;

  @Column({ type: 'integer', default: 1 })
  version!: number;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;
}

@Entity({ name: 'workspace', schema: 'solvia_identity' })
@Unique('uq_solvia_identity_workspace_organization_id_id', [
  'organizationId',
  'id',
])
@Index('idx_solvia_identity_workspace_organization', ['organizationId'])
export class WorkspaceEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ type: 'uuid', name: 'organization_id' })
  organizationId!: string;

  @Column({ type: 'varchar', length: 120 })
  name!: string;

  @Column({ type: 'varchar', length: 16 })
  status!: WorkspaceStatus;

  @Column({ type: 'integer', default: 1 })
  version!: number;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;
}

@Entity({ name: 'organization_membership', schema: 'solvia_identity' })
@Unique('uq_solvia_identity_org_membership_account_organization', [
  'accountId',
  'organizationId',
])
@Index('idx_solvia_identity_org_membership_organization', ['organizationId'])
export class OrganizationMembershipEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ type: 'uuid', name: 'account_id' })
  accountId!: string;

  @Column({ type: 'uuid', name: 'organization_id' })
  organizationId!: string;

  @Column({ type: 'varchar', length: 16 })
  status!: MembershipStatus;

  @Column({ type: 'integer', default: 1 })
  version!: number;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;
}

@Entity({ name: 'workspace_membership', schema: 'solvia_identity' })
@Unique('uq_solvia_identity_workspace_membership_account_workspace', [
  'accountId',
  'workspaceId',
])
@Index('idx_solvia_identity_workspace_membership_workspace', ['workspaceId'])
export class WorkspaceMembershipEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ type: 'uuid', name: 'account_id' })
  accountId!: string;

  @Column({ type: 'uuid', name: 'workspace_id' })
  workspaceId!: string;

  @Column({ type: 'varchar', length: 16 })
  status!: MembershipStatus;

  @Column({ type: 'integer', default: 1 })
  version!: number;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;
}
