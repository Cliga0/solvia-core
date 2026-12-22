import {
  isTrustedAuthenticatedPrincipal,
  type AuthenticatedPrincipal,
} from '@solvia/identity-access';

import { AuthorizationError } from './authorization.error';
import { type AuthorizationScope, type Subject } from './authorization.types';

declare const AUTHORIZATION_PRINCIPAL_BRAND: unique symbol;

export type AuthorizationPrincipal = {
  readonly [AUTHORIZATION_PRINCIPAL_BRAND]: true;
  readonly actor: Subject;
  readonly subject: Subject;
  readonly scope: AuthorizationScope;
  readonly authenticationMethod: string;
  readonly authenticatedAt: Date;
  readonly sessionId: string;
  readonly sessionVersion: number;
};

const trustedPrincipals = new WeakSet<object>();

export function createHumanAuthorizationPrincipal(
  principal: AuthenticatedPrincipal,
): AuthorizationPrincipal {
  if (!isTrustedAuthenticatedPrincipal(principal) || !principal.workspaceId) {
    throw new AuthorizationError(
      'UNTRUSTED_PRINCIPAL',
      'A workspace-scoped authenticated principal is required',
    );
  }

  const actor: Subject = Object.freeze({
    type: 'HUMAN',
    id: principal.accountId,
  });
  const subject: Subject = Object.freeze({
    type: 'HUMAN',
    id: principal.accountId,
  });
  const scope = Object.freeze({
    kind: 'WORKSPACE' as const,
    workspaceId: principal.workspaceId,
  });
  const authenticatedAt = principal.authenticatedAt.getTime();
  const authorizationPrincipal = Object.freeze(
    Object.defineProperties(
      {
        actor,
        subject,
        scope,
        authenticationMethod: principal.authenticationMethod,
        sessionId: principal.sessionId,
        sessionVersion: principal.sessionVersion,
      },
      {
        authenticatedAt: {
          enumerable: true,
          get: () => new Date(authenticatedAt),
        },
      },
    ),
  ) as AuthorizationPrincipal;

  trustedPrincipals.add(authorizationPrincipal);

  return authorizationPrincipal;
}

export function isTrustedAuthorizationPrincipal(
  value: unknown,
): value is AuthorizationPrincipal {
  return (
    value !== null && typeof value === 'object' && trustedPrincipals.has(value)
  );
}
