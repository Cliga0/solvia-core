import { Injectable } from '@nestjs/common';
import {
  type AuthorizationAttributeProvider,
  type AuthorizationAttributeSnapshot,
  type AuthorizationRequest,
} from '@solvia/authorization';

@Injectable()
export class ApiAuthorizationAttributesProvider implements AuthorizationAttributeProvider {
  async resolve(
    request: AuthorizationRequest,
  ): Promise<AuthorizationAttributeSnapshot> {
    const { principal, resource, scope, subject } = request;
    return {
      principal: {
        provenance: 'AUTHENTICATED_PRINCIPAL',
        values: {
          actorType: principal.actor.type,
          accountId: principal.actor.id,
          authenticationMethod: principal.authenticationMethod,
          authenticatedAt: principal.authenticatedAt.toISOString(),
          sessionVersion: principal.sessionVersion,
          ...(principal.scope.kind === 'WORKSPACE'
            ? { workspaceId: principal.scope.workspaceId }
            : {}),
        },
      },
      subject: {
        provenance: 'SERVER_DERIVED_SUBJECT',
        values: {
          type: subject.type,
          id: subject.id,
        },
      },
      resource: {
        provenance: 'VALIDATED_REQUEST_RESOURCE',
        values: {
          type: resource.type,
          ...(resource.id ? { id: resource.id } : {}),
          scopeKind: scope.kind,
          ...(scope.kind === 'WORKSPACE'
            ? {
                workspaceId: scope.workspaceId,
                ...(scope.organizationId
                  ? { organizationId: scope.organizationId }
                  : {}),
              }
            : scope.kind === 'ORGANIZATION'
              ? { organizationId: scope.organizationId }
              : {}),
        },
      },
      execution: {
        provenance: 'SERVER_DERIVED_EXECUTION_CONTEXT',
        values: { origin: 'API' },
      },
    };
  }
}
