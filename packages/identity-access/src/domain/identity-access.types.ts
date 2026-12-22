import { IdentityAccessError } from './identity-access.error';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const EMAIL_PATTERN =
  /^[a-z0-9.!#$%&*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

export type AccountStatus =
  | 'PENDING_VERIFICATION'
  | 'ACTIVE'
  | 'SUSPENDED'
  | 'DISABLED';
export type OrganizationStatus = 'ACTIVE' | 'SUSPENDED' | 'ARCHIVED';
export type OrganizationType = 'STANDARD' | 'PERSONAL';
export type WorkspaceStatus = 'ACTIVE' | 'SUSPENDED' | 'ARCHIVED';
export type MembershipStatus = 'ACTIVE' | 'SUSPENDED' | 'REVOKED';

export function assertUuid(value: string, label: string): string {
  if (!UUID_PATTERN.test(value)) {
    throw new IdentityAccessError('INVALID_INPUT', `${label} must be a UUID`);
  }

  return value;
}

function assertVersion(value: number): number {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new IdentityAccessError(
      'PERSISTENCE_ERROR',
      'Entity version is invalid',
    );
  }

  return value;
}

function oneOf<T extends string>(
  value: string,
  allowed: readonly T[],
  label: string,
): T {
  if (!allowed.includes(value as T)) {
    throw new IdentityAccessError('PERSISTENCE_ERROR', `${label} is invalid`);
  }

  return value as T;
}

export function normalizeEmail(value: string): string {
  if (typeof value !== 'string') {
    throw new IdentityAccessError('INVALID_INPUT', 'Email must be a string');
  }

  const trimmed = value.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > 320 ||
    [...trimmed].some((character) => (character.codePointAt(0) ?? 0) > 0x7f)
  ) {
    throw new IdentityAccessError('INVALID_INPUT', 'Email address is invalid');
  }

  const normalized = trimmed.toLowerCase();
  const localPart = normalized.split('@')[0] ?? '';
  if (
    !EMAIL_PATTERN.test(normalized) ||
    localPart.startsWith('.') ||
    localPart.endsWith('.') ||
    localPart.includes('..')
  ) {
    throw new IdentityAccessError('INVALID_INPUT', 'Email address is invalid');
  }

  return normalized;
}

function normalizedName(value: string, label: string): string {
  if (typeof value !== 'string') {
    throw new IdentityAccessError('INVALID_INPUT', `${label} must be a string`);
  }

  const name = value.trim();
  if (
    name.length === 0 ||
    name.length > 120 ||
    [...name].some((character) => {
      const codePoint = character.codePointAt(0) ?? 0;
      return codePoint <= 0x1f || (codePoint >= 0x7f && codePoint <= 0x9f);
    })
  ) {
    throw new IdentityAccessError('INVALID_INPUT', `${label} is invalid`);
  }

  return name;
}

function validDate(value: Date, label: string): Date {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
    throw new IdentityAccessError('INVALID_INPUT', `${label} is invalid`);
  }

  return new Date(value.getTime());
}

export class AccountEmail {
  private constructor(
    readonly id: string,
    readonly accountId: string,
    readonly normalizedEmail: string,
    readonly verifiedAt: Date | null,
    readonly createdAt: Date,
    readonly updatedAt: Date,
    readonly version: number,
  ) {}

  static create(input: {
    id: string;
    accountId: string;
    email: string;
    now: Date;
  }): AccountEmail {
    const now = validDate(input.now, 'now');

    return new AccountEmail(
      assertUuid(input.id, 'email id'),
      assertUuid(input.accountId, 'accountId'),
      normalizeEmail(input.email),
      null,
      now,
      now,
      1,
    );
  }

  static rehydrate(input: {
    id: string;
    accountId: string;
    normalizedEmail: string;
    verifiedAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
    version: number;
  }): AccountEmail {
    return new AccountEmail(
      assertUuid(input.id, 'email id'),
      assertUuid(input.accountId, 'accountId'),
      normalizeEmail(input.normalizedEmail),
      input.verifiedAt ? validDate(input.verifiedAt, 'verifiedAt') : null,
      validDate(input.createdAt, 'createdAt'),
      validDate(input.updatedAt, 'updatedAt'),
      assertVersion(input.version),
    );
  }

  verify(now: Date): AccountEmail {
    if (this.verifiedAt) {
      return this;
    }

    const updatedAt = validDate(now, 'now');

    return new AccountEmail(
      this.id,
      this.accountId,
      this.normalizedEmail,
      updatedAt,
      this.createdAt,
      updatedAt,
      this.version + 1,
    );
  }
}

export class Account {
  private constructor(
    readonly id: string,
    readonly primaryEmailId: string,
    readonly status: AccountStatus,
    readonly deactivatedAt: Date | null,
    readonly createdAt: Date,
    readonly updatedAt: Date,
    readonly version: number,
  ) {}

  static create(input: {
    id: string;
    primaryEmailId: string;
    now: Date;
  }): Account {
    const now = validDate(input.now, 'now');

    return new Account(
      assertUuid(input.id, 'accountId'),
      assertUuid(input.primaryEmailId, 'primaryEmailId'),
      'PENDING_VERIFICATION',
      null,
      now,
      now,
      1,
    );
  }

  static rehydrate(input: {
    id: string;
    primaryEmailId: string;
    status: AccountStatus;
    deactivatedAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
    version: number;
  }): Account {
    const status = oneOf(
      input.status,
      ['PENDING_VERIFICATION', 'ACTIVE', 'SUSPENDED', 'DISABLED'],
      'Account status',
    );
    if (
      (status === 'SUSPENDED' || status === 'DISABLED') !==
      Boolean(input.deactivatedAt)
    ) {
      throw new IdentityAccessError(
        'PERSISTENCE_ERROR',
        'Account status and deactivation timestamp are inconsistent',
      );
    }

    return new Account(
      assertUuid(input.id, 'accountId'),
      assertUuid(input.primaryEmailId, 'primaryEmailId'),
      status,
      input.deactivatedAt
        ? validDate(input.deactivatedAt, 'deactivatedAt')
        : null,
      validDate(input.createdAt, 'createdAt'),
      validDate(input.updatedAt, 'updatedAt'),
      assertVersion(input.version),
    );
  }

  verifyEmail(emailId: string, emailVerifiedAt: Date): Account {
    if (this.primaryEmailId !== assertUuid(emailId, 'emailId')) {
      return this;
    }
    if (this.status !== 'PENDING_VERIFICATION') {
      return this;
    }

    const updatedAt = validDate(emailVerifiedAt, 'emailVerifiedAt');

    return new Account(
      this.id,
      this.primaryEmailId,
      'ACTIVE',
      null,
      this.createdAt,
      updatedAt,
      this.version + 1,
    );
  }

  suspend(now: Date): Account {
    if (this.status !== 'ACTIVE') {
      throw new IdentityAccessError(
        'INVALID_STATE',
        'Only an active account can be suspended',
      );
    }

    const updatedAt = validDate(now, 'now');

    return new Account(
      this.id,
      this.primaryEmailId,
      'SUSPENDED',
      updatedAt,
      this.createdAt,
      updatedAt,
      this.version + 1,
    );
  }

  reactivate(now: Date): Account {
    if (this.status !== 'SUSPENDED') {
      throw new IdentityAccessError(
        'INVALID_STATE',
        'Only a suspended account can be reactivated',
      );
    }

    const updatedAt = validDate(now, 'now');
    return new Account(
      this.id,
      this.primaryEmailId,
      'ACTIVE',
      null,
      this.createdAt,
      updatedAt,
      this.version + 1,
    );
  }

  disable(now: Date): Account {
    if (this.status === 'DISABLED') {
      return this;
    }

    const updatedAt = validDate(now, 'now');

    return new Account(
      this.id,
      this.primaryEmailId,
      'DISABLED',
      updatedAt,
      this.createdAt,
      updatedAt,
      this.version + 1,
    );
  }

  assertCanJoinTenancy(): void {
    if (this.status !== 'ACTIVE') {
      throw new IdentityAccessError(
        'INVALID_STATE',
        'Only an active account can join an organization or workspace',
      );
    }
  }

  assertCanAddEmail(): void {
    if (this.status === 'DISABLED') {
      throw new IdentityAccessError(
        'INVALID_STATE',
        'A disabled account cannot add an email address',
      );
    }
  }
}

export class Organization {
  private constructor(
    readonly id: string,
    readonly name: string,
    readonly type: OrganizationType,
    readonly status: OrganizationStatus,
    readonly createdAt: Date,
    readonly updatedAt: Date,
    readonly version: number,
  ) {}

  static create(input: {
    id: string;
    name: string;
    type: OrganizationType;
    now: Date;
  }): Organization {
    const now = validDate(input.now, 'now');
    const type = oneOf(
      input.type,
      ['STANDARD', 'PERSONAL'],
      'Organization type',
    );

    return new Organization(
      assertUuid(input.id, 'organizationId'),
      normalizedName(input.name, 'Organization name'),
      type,
      'ACTIVE',
      now,
      now,
      1,
    );
  }

  static rehydrate(input: {
    id: string;
    name: string;
    type: OrganizationType;
    status: OrganizationStatus;
    createdAt: Date;
    updatedAt: Date;
    version: number;
  }): Organization {
    const type = oneOf(
      input.type,
      ['STANDARD', 'PERSONAL'],
      'Organization type',
    );
    const status = oneOf(
      input.status,
      ['ACTIVE', 'SUSPENDED', 'ARCHIVED'],
      'Organization status',
    );
    return new Organization(
      assertUuid(input.id, 'organizationId'),
      normalizedName(input.name, 'Organization name'),
      type,
      status,
      validDate(input.createdAt, 'createdAt'),
      validDate(input.updatedAt, 'updatedAt'),
      assertVersion(input.version),
    );
  }

  transition(status: OrganizationStatus, now: Date): Organization {
    status = oneOf(
      status,
      ['ACTIVE', 'SUSPENDED', 'ARCHIVED'],
      'Organization status',
    );
    if (this.status === status) {
      return this;
    }
    if (
      this.status === 'ARCHIVED' ||
      (status === 'ACTIVE' && this.status !== 'SUSPENDED')
    ) {
      throw new IdentityAccessError(
        'INVALID_STATE',
        `Organization cannot transition from ${this.status} to ${status}`,
      );
    }

    const updatedAt = validDate(now, 'now');

    return new Organization(
      this.id,
      this.name,
      this.type,
      status,
      this.createdAt,
      updatedAt,
      this.version + 1,
    );
  }
}

export class Workspace {
  private constructor(
    readonly id: string,
    readonly organizationId: string,
    readonly name: string,
    readonly status: WorkspaceStatus,
    readonly createdAt: Date,
    readonly updatedAt: Date,
    readonly version: number,
  ) {}

  static create(input: {
    id: string;
    organizationId: string;
    name: string;
    now: Date;
  }): Workspace {
    const now = validDate(input.now, 'now');

    return new Workspace(
      assertUuid(input.id, 'workspaceId'),
      assertUuid(input.organizationId, 'organizationId'),
      normalizedName(input.name, 'Workspace name'),
      'ACTIVE',
      now,
      now,
      1,
    );
  }

  static rehydrate(input: {
    id: string;
    organizationId: string;
    name: string;
    status: WorkspaceStatus;
    createdAt: Date;
    updatedAt: Date;
    version: number;
  }): Workspace {
    const status = oneOf(
      input.status,
      ['ACTIVE', 'SUSPENDED', 'ARCHIVED'],
      'Workspace status',
    );
    return new Workspace(
      assertUuid(input.id, 'workspaceId'),
      assertUuid(input.organizationId, 'organizationId'),
      normalizedName(input.name, 'Workspace name'),
      status,
      validDate(input.createdAt, 'createdAt'),
      validDate(input.updatedAt, 'updatedAt'),
      assertVersion(input.version),
    );
  }

  transition(status: WorkspaceStatus, now: Date): Workspace {
    status = oneOf(
      status,
      ['ACTIVE', 'SUSPENDED', 'ARCHIVED'],
      'Workspace status',
    );
    if (this.status === status) {
      return this;
    }
    if (
      this.status === 'ARCHIVED' ||
      (status === 'ACTIVE' && this.status !== 'SUSPENDED')
    ) {
      throw new IdentityAccessError(
        'INVALID_STATE',
        `Workspace cannot transition from ${this.status} to ${status}`,
      );
    }

    const updatedAt = validDate(now, 'now');

    return new Workspace(
      this.id,
      this.organizationId,
      this.name,
      status,
      this.createdAt,
      updatedAt,
      this.version + 1,
    );
  }
}

export class OrganizationMembership {
  private constructor(
    readonly id: string,
    readonly accountId: string,
    readonly organizationId: string,
    readonly status: MembershipStatus,
    readonly createdAt: Date,
    readonly updatedAt: Date,
    readonly version: number,
  ) {}

  static create(input: {
    id: string;
    accountId: string;
    organizationId: string;
    now: Date;
  }): OrganizationMembership {
    const now = validDate(input.now, 'now');

    return new OrganizationMembership(
      assertUuid(input.id, 'membershipId'),
      assertUuid(input.accountId, 'accountId'),
      assertUuid(input.organizationId, 'organizationId'),
      'ACTIVE',
      now,
      now,
      1,
    );
  }

  static rehydrate(input: {
    id: string;
    accountId: string;
    organizationId: string;
    status: MembershipStatus;
    createdAt: Date;
    updatedAt: Date;
    version: number;
  }): OrganizationMembership {
    const status = oneOf(
      input.status,
      ['ACTIVE', 'SUSPENDED', 'REVOKED'],
      'Membership status',
    );
    return new OrganizationMembership(
      assertUuid(input.id, 'membershipId'),
      assertUuid(input.accountId, 'accountId'),
      assertUuid(input.organizationId, 'organizationId'),
      status,
      validDate(input.createdAt, 'createdAt'),
      validDate(input.updatedAt, 'updatedAt'),
      assertVersion(input.version),
    );
  }

  transition(status: MembershipStatus, now: Date): OrganizationMembership {
    if (this.status === status) {
      return this;
    }
    assertMembershipTransition(this.status, status);
    const updatedAt = validDate(now, 'now');

    return new OrganizationMembership(
      this.id,
      this.accountId,
      this.organizationId,
      status,
      this.createdAt,
      updatedAt,
      this.version + 1,
    );
  }
}

export class WorkspaceMembership {
  private constructor(
    readonly id: string,
    readonly accountId: string,
    readonly workspaceId: string,
    readonly status: MembershipStatus,
    readonly createdAt: Date,
    readonly updatedAt: Date,
    readonly version: number,
  ) {}

  static create(input: {
    id: string;
    accountId: string;
    workspaceId: string;
    now: Date;
  }): WorkspaceMembership {
    const now = validDate(input.now, 'now');

    return new WorkspaceMembership(
      assertUuid(input.id, 'membershipId'),
      assertUuid(input.accountId, 'accountId'),
      assertUuid(input.workspaceId, 'workspaceId'),
      'ACTIVE',
      now,
      now,
      1,
    );
  }

  static rehydrate(input: {
    id: string;
    accountId: string;
    workspaceId: string;
    status: MembershipStatus;
    createdAt: Date;
    updatedAt: Date;
    version: number;
  }): WorkspaceMembership {
    const status = oneOf(
      input.status,
      ['ACTIVE', 'SUSPENDED', 'REVOKED'],
      'Membership status',
    );
    return new WorkspaceMembership(
      assertUuid(input.id, 'membershipId'),
      assertUuid(input.accountId, 'accountId'),
      assertUuid(input.workspaceId, 'workspaceId'),
      status,
      validDate(input.createdAt, 'createdAt'),
      validDate(input.updatedAt, 'updatedAt'),
      assertVersion(input.version),
    );
  }

  transition(status: MembershipStatus, now: Date): WorkspaceMembership {
    if (this.status === status) {
      return this;
    }
    assertMembershipTransition(this.status, status);
    const updatedAt = validDate(now, 'now');

    return new WorkspaceMembership(
      this.id,
      this.accountId,
      this.workspaceId,
      status,
      this.createdAt,
      updatedAt,
      this.version + 1,
    );
  }
}

function assertMembershipTransition(
  current: MembershipStatus,
  next: MembershipStatus,
): void {
  const allowed =
    (current === 'ACTIVE' && (next === 'SUSPENDED' || next === 'REVOKED')) ||
    (current === 'SUSPENDED' && (next === 'ACTIVE' || next === 'REVOKED'));

  if (!allowed) {
    throw new IdentityAccessError(
      'INVALID_STATE',
      `Membership cannot transition from ${current} to ${next}`,
    );
  }
}
