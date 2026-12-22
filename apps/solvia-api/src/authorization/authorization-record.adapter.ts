import { Injectable } from '@nestjs/common';
import {
  AuthorizationEngine,
  AuthorizationTransactionManager,
  createHumanAuthorizationPrincipal,
  type AuthorizationDecision,
} from '@solvia/authorization';
import { isTrustedAuthenticatedPrincipal } from '@solvia/identity-access';
import {
  getPostgresAuthorizationManager,
  PostgresRecordTransaction,
} from '@solvia/database';
import {
  RecordAuthorizationPort,
  RecordEngineError,
  RecordExecutionContext,
  RecordAuthorizationConstraints,
  RecordAuthorizationContext,
  RecordAuthorizationPredicate,
  RecordTransaction,
} from '@solvia/record-engine';

@Injectable()
export class AuthorizationRecordAdapter implements RecordAuthorizationPort {
  constructor(
    private readonly authorization: AuthorizationEngine,
    private readonly transactions: AuthorizationTransactionManager,
  ) {}

  async execute<T>(
    context: RecordExecutionContext,
    objectId: string,
    operation: 'create' | 'read' | 'aggregate' | 'update' | 'delete',
    work: (
      transaction: RecordTransaction,
      authorizationContext: RecordAuthorizationContext,
    ) => Promise<T>,
  ): Promise<T> {
    if (
      !isTrustedAuthenticatedPrincipal(context.principal) ||
      context.principal.workspaceId !== context.workspaceId ||
      (context.actorId !== undefined &&
        context.actorId !== context.principal.accountId)
    ) {
      throw new RecordEngineError(
        'FORBIDDEN',
        'A verified authenticated workspace principal is required',
      );
    }

    const principal = createHumanAuthorizationPrincipal(context.principal);
    return await this.transactions.transaction(
      principal.scope,
      async (authorizationTransaction) => {
        const decision = await this.authorization.authorizeInTransaction(
          {
            principal,
            actor: principal.actor,
            subject: principal.subject,
            action: `record.${operation}`,
            resource: { type: 'object', id: objectId, scope: principal.scope },
            scope: principal.scope,
            now: new Date(),
          },
          authorizationTransaction,
        );
        if (decision.effect !== 'PERMIT') {
          throw new RecordEngineError(
            'FORBIDDEN',
            'The authorization decision does not permit this record operation',
          );
        }
        const authorizationContext: RecordAuthorizationContext = {
          constraints: constraintsFromDecision(decision.constraints),
          authorizeRelatedObject: async (relatedObjectId, relatedOperation) => {
            const relatedDecision =
              await this.authorization.authorizeInTransaction(
                {
                  principal,
                  actor: principal.actor,
                  subject: principal.subject,
                  action: `record.${relatedOperation}`,
                  resource: {
                    type: 'object',
                    id: relatedObjectId,
                    scope: principal.scope,
                  },
                  scope: principal.scope,
                  now: new Date(),
                },
                authorizationTransaction,
              );
            if (relatedDecision.effect !== 'PERMIT') {
              throw new RecordEngineError(
                'FORBIDDEN',
                'The related record operation is not authorized',
              );
            }
            return constraintsFromDecision(relatedDecision.constraints);
          },
        };
        return await work(
          new PostgresRecordTransaction(
            getPostgresAuthorizationManager(authorizationTransaction),
          ),
          authorizationContext,
        );
      },
    );
  }
}

function constraintsFromDecision(
  decisionConstraints: AuthorizationDecision['constraints'],
): RecordAuthorizationConstraints {
  const constraints: RecordAuthorizationConstraints = {};
  for (const constraint of decisionConstraints) {
    switch (constraint.kind) {
      case 'RECORD_FILTER':
        if (constraints.recordFilter !== undefined) {
          throw duplicateConstraint();
        }
        constraints.recordFilter =
          constraint.expression as RecordAuthorizationPredicate;
        break;
      case 'FIELD_READ_ALLOWLIST':
        if (constraints.readableFieldIds !== undefined) {
          throw duplicateConstraint();
        }
        constraints.readableFieldIds = [...constraint.fieldIds];
        break;
      case 'FIELD_WRITE_ALLOWLIST':
        if (constraints.writableFieldIds !== undefined) {
          throw duplicateConstraint();
        }
        constraints.writableFieldIds = [...constraint.fieldIds];
        break;
      case 'FIELD_FILTER_ALLOWLIST':
        if (constraints.filterableFieldIds !== undefined) {
          throw duplicateConstraint();
        }
        constraints.filterableFieldIds = [...constraint.fieldIds];
        break;
      case 'FIELD_SORT_ALLOWLIST':
        if (constraints.sortableFieldIds !== undefined) {
          throw duplicateConstraint();
        }
        constraints.sortableFieldIds = [...constraint.fieldIds];
        break;
      case 'RELATION_ALLOWLIST':
        if (constraints.relationIds !== undefined) {
          throw duplicateConstraint();
        }
        constraints.relationIds = [...constraint.relationIds];
        break;
      case 'FIELD_AGGREGATE_ALLOWLIST':
        if (constraints.aggregatableFieldIds !== undefined) {
          throw duplicateConstraint();
        }
        constraints.aggregatableFieldIds = [...constraint.fieldIds];
        break;
      case 'FIELD_GROUP_ALLOWLIST':
        if (constraints.groupableFieldIds !== undefined) {
          throw duplicateConstraint();
        }
        constraints.groupableFieldIds = [...constraint.fieldIds];
        break;
      default: {
        const exhaustive: never = constraint;
        void exhaustive;
        throw new RecordEngineError(
          'FORBIDDEN',
          'The authorization decision contains an unsupported constraint',
        );
      }
    }
  }
  return constraints;
}

function duplicateConstraint(): RecordEngineError {
  return new RecordEngineError(
    'FORBIDDEN',
    'The authorization decision contains duplicate constraints',
  );
}
