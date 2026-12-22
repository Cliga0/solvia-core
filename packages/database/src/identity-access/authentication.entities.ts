import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';

import {
  PasswordCredentialStatus,
  SessionRevocationReason,
} from '@solvia/identity-access';

@Entity({ name: 'password_credential', schema: 'solvia_auth' })
@Index('uq_solvia_auth_password_credential_account', ['accountId'], {
  unique: true,
})
export class PasswordCredentialEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ type: 'uuid', name: 'account_id' })
  accountId!: string;

  @Column({ type: 'text', name: 'password_hash' })
  passwordHash!: string;

  @Column({ type: 'varchar', length: 16 })
  status!: PasswordCredentialStatus;

  @Column({ type: 'integer' })
  version!: number;

  @Column({ type: 'timestamptz', name: 'password_changed_at' })
  passwordChangedAt!: Date;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;
}

@Entity({ name: 'auth_session', schema: 'solvia_auth' })
@Index('uq_solvia_auth_session_access_hash', ['accessTokenHash'], {
  unique: true,
})
@Index('idx_solvia_auth_session_account', ['accountId', 'revokedAt'])
@Index('idx_solvia_auth_session_expiry', ['absoluteExpiresAt'])
export class AuthSessionEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ type: 'uuid', name: 'account_id' })
  accountId!: string;

  @Column({ type: 'integer', name: 'account_version' })
  accountVersion!: number;

  @Column({ type: 'integer', name: 'credential_version' })
  credentialVersion!: number;

  @Column({ type: 'char', length: 64, name: 'access_token_hash' })
  accessTokenHash!: string;

  @Column({ type: 'timestamptz', name: 'access_expires_at' })
  accessExpiresAt!: Date;

  @Column({ type: 'timestamptz', name: 'absolute_expires_at' })
  absoluteExpiresAt!: Date;

  @Column({ type: 'timestamptz', name: 'idle_expires_at' })
  idleExpiresAt!: Date;

  @Column({ type: 'timestamptz', name: 'last_active_at' })
  lastActiveAt!: Date;

  @Column({ type: 'timestamptz', nullable: true, name: 'revoked_at' })
  revokedAt!: Date | null;

  @Column({
    type: 'varchar',
    length: 32,
    nullable: true,
    name: 'revoked_reason',
  })
  revokedReason!: SessionRevocationReason | null;

  @Column({ type: 'integer' })
  version!: number;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;
}

@Entity({ name: 'refresh_token', schema: 'solvia_auth' })
@Index('uq_solvia_auth_refresh_token_hash', ['tokenHash'], { unique: true })
@Index('uq_solvia_auth_refresh_generation', ['sessionId', 'generation'], {
  unique: true,
})
@Index('idx_solvia_auth_refresh_session', ['sessionId'])
export class RefreshTokenEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ type: 'uuid', name: 'session_id' })
  sessionId!: string;

  @Column({ type: 'char', length: 64, name: 'token_hash' })
  tokenHash!: string;

  @Column({ type: 'integer' })
  generation!: number;

  @Column({ type: 'timestamptz', name: 'expires_at' })
  expiresAt!: Date;

  @Column({ type: 'timestamptz', nullable: true, name: 'consumed_at' })
  consumedAt!: Date | null;

  @Column({ type: 'timestamptz', nullable: true, name: 'revoked_at' })
  revokedAt!: Date | null;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;
}

@Entity({ name: 'authentication_rate_limit', schema: 'solvia_auth' })
@Index('idx_solvia_auth_rate_limit_updated', ['updatedAt'])
export class AuthenticationRateLimitEntity {
  @PrimaryColumn({ type: 'char', length: 64, name: 'key_hash' })
  keyHash!: string;

  @Column({ type: 'varchar', length: 16, name: 'bucket_kind' })
  bucketKind!: 'SOURCE' | 'IDENTIFIER' | 'LEGACY';

  @Column({ type: 'timestamptz', name: 'window_started_at' })
  windowStartedAt!: Date;

  @Column({ type: 'integer', name: 'attempt_count' })
  attemptCount!: number;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;
}

@Entity({ name: 'account_lifecycle_token', schema: 'solvia_auth' })
@Index('uq_solvia_auth_lifecycle_token_hash', ['tokenHash'], { unique: true })
@Index('uq_solvia_auth_lifecycle_account_kind', ['accountId', 'kind'], {
  unique: true,
})
export class AccountLifecycleTokenEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ type: 'uuid', name: 'account_id' })
  accountId!: string;

  @Column({ type: 'uuid', name: 'email_id' })
  emailId!: string;

  @Column({ type: 'varchar', length: 24 })
  kind!: 'EMAIL_VERIFICATION' | 'PASSWORD_RESET';

  @Column({ type: 'char', length: 64, name: 'token_hash' })
  tokenHash!: string;

  @Column({ type: 'integer', nullable: true, name: 'credential_version' })
  credentialVersion!: number | null;

  @Column({ type: 'timestamptz', name: 'expires_at' })
  expiresAt!: Date;

  @Column({ type: 'timestamptz', nullable: true, name: 'consumed_at' })
  consumedAt!: Date | null;

  @Column({ type: 'timestamptz', nullable: true, name: 'revoked_at' })
  revokedAt!: Date | null;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;
}

@Entity({ name: 'authentication_email_outbox', schema: 'solvia_auth' })
@Index('idx_solvia_auth_email_outbox_due', ['availableAt', 'createdAt'])
export class AuthenticationEmailOutboxEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ type: 'varchar', length: 24 })
  kind!: 'EMAIL_VERIFICATION' | 'PASSWORD_RESET';

  @Column({ type: 'char', length: 64, name: 'token_hash' })
  tokenHash!: string;

  @Column({ type: 'timestamptz', name: 'expires_at' })
  expiresAt!: Date;

  @Column({ type: 'varchar', length: 32, nullable: true, name: 'key_id' })
  keyId!: string | null;

  @Column({ type: 'bytea', nullable: true, name: 'payload_nonce' })
  payloadNonce!: Buffer | null;

  @Column({ type: 'bytea', nullable: true, name: 'payload_ciphertext' })
  payloadCiphertext!: Buffer | null;

  @Column({ type: 'bytea', nullable: true, name: 'payload_tag' })
  payloadTag!: Buffer | null;

  @Column({ type: 'varchar', length: 16 })
  status!: 'PENDING' | 'PROCESSING' | 'RETRY' | 'SENT' | 'DEAD_LETTER' | 'CANCELLED';

  @Column({ type: 'integer', name: 'attempt_count' })
  attemptCount!: number;

  @Column({ type: 'timestamptz', name: 'available_at' })
  availableAt!: Date;

  @Column({ type: 'uuid', nullable: true, name: 'lease_owner' })
  leaseOwner!: string | null;

  @Column({ type: 'timestamptz', nullable: true, name: 'lease_until' })
  leaseUntil!: Date | null;

  @Column({ type: 'timestamptz', nullable: true, name: 'accepted_at' })
  acceptedAt!: Date | null;

  @Column({ type: 'varchar', length: 32, nullable: true, name: 'last_error_code' })
  lastErrorCode!: string | null;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;
}
