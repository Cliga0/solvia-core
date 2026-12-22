import {
  type AuthorizationAttributeSnapshot,
  type AuthorizationRelationship,
  type AuthorizationRequest,
  type AuthorizationScope,
  type PermissionGrant,
  type Policy,
  type Role,
  type RoleAssignment,
  type Subject,
} from '../domain/authorization.types';
import { type AuthorizationPrincipal } from '../domain/authorization-principal';

export const AUTHORIZATION_REPOSITORY = Symbol('AUTHORIZATION_REPOSITORY');
export const AUTHORIZATION_SCOPE_ACCESS = Symbol('AUTHORIZATION_SCOPE_ACCESS');
export const AUTHORIZATION_VOCABULARY = Symbol('AUTHORIZATION_VOCABULARY');
export const AUTHORIZATION_TRANSACTION_MANAGER = Symbol(
  'AUTHORIZATION_TRANSACTION_MANAGER',
);
export const AUTHORIZATION_ATTRIBUTE_PROVIDER = Symbol(
  'AUTHORIZATION_ATTRIBUTE_PROVIDER',
);

export const AUTHORIZATION_TRANSACTION_BRAND: unique symbol = Symbol(
  'AUTHORIZATION_TRANSACTION_BRAND',
);

export interface AuthorizationTransaction {
  readonly [AUTHORIZATION_TRANSACTION_BRAND]: true;
}

export interface AuthorizationTransactionManager {
  transaction<T>(
    scope: AuthorizationScope,
    work: (transaction: AuthorizationTransaction) => Promise<T>,
  ): Promise<T>;
}

export interface AuthorizationAttributeProvider {
  resolve(
    request: AuthorizationRequest,
    transaction?: AuthorizationTransaction,
  ): Promise<AuthorizationAttributeSnapshot>;
}

export type AuthorizationSnapshot = {
  revision: number;
  roles: readonly Role[];
  assignments: readonly RoleAssignment[];
  policies: readonly Policy[];
  relationships: readonly AuthorizationRelationship[];
};

export interface AuthorizationRepository {
  loadSnapshot(
    scope: AuthorizationScope,
    subject: Subject,
    transaction?: AuthorizationTransaction,
  ): Promise<AuthorizationSnapshot>;
  findRole(
    roleId: string,
    scope: AuthorizationScope,
    transaction?: AuthorizationTransaction,
  ): Promise<Role | null>;
  createRole(role: Role, transaction?: AuthorizationTransaction): Promise<void>;
  saveRole(
    role: Role,
    expectedVersion: number,
    transaction?: AuthorizationTransaction,
  ): Promise<void>;
  createRoleAssignment(
    assignment: RoleAssignment,
    transaction?: AuthorizationTransaction,
  ): Promise<void>;
  revokeRoleAssignment(
    assignmentId: string,
    scope: AuthorizationScope,
    expectedVersion: number,
    transaction?: AuthorizationTransaction,
  ): Promise<void>;
  createPolicy(
    policy: Policy,
    transaction?: AuthorizationTransaction,
  ): Promise<void>;
  activatePolicy(
    policyId: string,
    scope: AuthorizationScope,
    expectedRevision: number,
    transaction?: AuthorizationTransaction,
  ): Promise<number>;
  disablePolicy(
    policyId: string,
    scope: AuthorizationScope,
    expectedRevision: number,
    transaction?: AuthorizationTransaction,
  ): Promise<number>;
  revokeRelationship(
    relationshipId: string,
    scope: AuthorizationScope,
    expectedVersion: number,
    transaction?: AuthorizationTransaction,
  ): Promise<void>;
  createRelationship(
    relationship: AuthorizationRelationship,
    transaction?: AuthorizationTransaction,
  ): Promise<void>;
}

export interface AuthorizationScopeAccess {
  canAccessScope(
    principal: AuthorizationPrincipal,
    scope: AuthorizationScope,
    transaction?: AuthorizationTransaction,
  ): Promise<boolean>;
  subjectCanAccessScope(
    subject: Subject,
    scope: AuthorizationScope,
    transaction?: AuthorizationTransaction,
  ): Promise<boolean>;
}

export interface AuthorizationVocabulary {
  isRegistered(action: string, resourceType: string): boolean;
}

export type NewRole = Omit<Role, 'version'> & { version?: number };
export type NewRoleAssignment = Omit<RoleAssignment, 'version'> & {
  version?: number;
};
export type NewPolicy = Omit<Policy, 'revision'> & { revision?: number };
export type NewPermission = PermissionGrant;
