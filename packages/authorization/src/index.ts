export {
  AuthorizationEngine,
  evaluateAuthorizationSnapshot,
} from './application/authorization-engine';
export {
  AUTHORIZATION_REPOSITORY,
  AUTHORIZATION_ATTRIBUTE_PROVIDER,
  AUTHORIZATION_SCOPE_ACCESS,
  AUTHORIZATION_TRANSACTION_BRAND,
  AUTHORIZATION_TRANSACTION_MANAGER,
  AUTHORIZATION_VOCABULARY,
} from './application/authorization.ports';
export type {
  AuthorizationTransaction,
  AuthorizationTransactionManager,
  AuthorizationRepository,
  AuthorizationAttributeProvider,
  AuthorizationScopeAccess,
  AuthorizationSnapshot,
  AuthorizationVocabulary,
} from './application/authorization.ports';
export {
  AuthorizationError,
  type AuthorizationErrorCode,
} from './domain/authorization.error';
export {
  createHumanAuthorizationPrincipal,
  isTrustedAuthorizationPrincipal,
  type AuthorizationPrincipal,
} from './domain/authorization-principal';
export {
  authorizationRequestSchema,
  authorizationRelationshipSchema,
  authorizationAttributeSnapshotSchema,
  authorizationScopeSchema,
  conditionExpressionSchema,
  isValidAction,
  permissionGrantSchema,
  policySchema,
  roleAssignmentSchema,
  roleSchema,
  scopeKey,
  scopesEqual,
} from './domain/authorization.types';
export type {
  ActorType,
  AuthorizationConstraint,
  AuthorizationAttributeMap,
  AuthorizationAttributeSource,
  AuthorizationAttributeSnapshot,
  AuthorizationDecision,
  AuthorizationDecisionEffect,
  AuthorizationObligation,
  AuthorizationReasonCode,
  AuthorizationRelationship,
  AuthorizationRequest,
  AuthorizationScope,
  AuthorizationValue,
  ConditionExpression,
  PermissionEffect,
  PermissionGrant,
  Policy,
  PolicyRule,
  RelationshipType,
  Resource,
  Role,
  RoleAssignment,
  Subject,
} from './domain/authorization.types';
export { evaluateCondition } from './domain/condition-evaluator';
export type { ConditionResult } from './domain/condition-evaluator';
