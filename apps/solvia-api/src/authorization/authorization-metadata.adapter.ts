import { Injectable } from '@nestjs/common';
import {
  AuthorizationEngine,
  AuthorizationTransactionManager,
  createHumanAuthorizationPrincipal,
  AuthorizationScope,
} from '@solvia/authorization';
import {
  MetadataAuthorizationPort,
  MetadataAuthorizationRequest,
  MetadataEngineError,
  MetadataTransaction,
} from '@solvia/metadata-engine';
import { isTrustedAuthenticatedPrincipal } from '@solvia/identity-access';
import {
  createPostgresMetadataTransaction,
  getPostgresAuthorizationManager,
} from '@solvia/database';

@Injectable()
export class AuthorizationMetadataAdapter implements MetadataAuthorizationPort {
  constructor(
    private readonly authorization: AuthorizationEngine,
    private readonly transactions: AuthorizationTransactionManager,
  ) {}

  async execute<T>(
    requests: readonly MetadataAuthorizationRequest[],
    work: (transaction: MetadataTransaction) => Promise<T>,
  ): Promise<T> {
    const first = requests[0];
    if (!first || requests.length === 0) {
      throw new MetadataEngineError(
        'AUTHORIZATION_UNAVAILABLE',
        'Metadata authorization context is incomplete',
      );
    }
    if (
      !isTrustedAuthenticatedPrincipal(first.principal) ||
      first.principal.workspaceId !== first.scope.workspaceId ||
      requests.some(
        (request) =>
          request.principal !== first.principal ||
          request.scope.workspaceId !== first.scope.workspaceId,
      )
    ) {
      throw new MetadataEngineError(
        'FORBIDDEN',
        'A verified workspace principal is required',
      );
    }

    const principal = createHumanAuthorizationPrincipal(first.principal);
    const scope: AuthorizationScope = {
      kind: 'WORKSPACE',
      workspaceId: first.scope.workspaceId,
    };
    return await this.transactions.transaction(
      scope,
      async (authorizationTransaction) => {
        for (const request of requests) {
          const decision = await this.authorization.authorizeInTransaction(
            {
              principal,
              actor: principal.actor,
              subject: principal.subject,
              action: request.action,
              resource: {
                type: request.resource.type,
                ...(request.resource.id ? { id: request.resource.id } : {}),
                scope,
              },
              scope,
              now: new Date(),
            },
            authorizationTransaction,
          );
          if (decision.effect !== 'PERMIT' || decision.constraints.length > 0) {
            throw new MetadataEngineError(
              decision.effect === 'INDETERMINATE'
                ? 'AUTHORIZATION_UNAVAILABLE'
                : 'FORBIDDEN',
              'The authorization decision does not permit this metadata operation',
            );
          }
        }
        const transaction = createPostgresMetadataTransaction(
          getPostgresAuthorizationManager(authorizationTransaction),
        );
        return await work(transaction);
      },
    );
  }
}
