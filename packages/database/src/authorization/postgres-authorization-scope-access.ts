import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

import {
  type AuthorizationPrincipal,
  type AuthorizationScope,
  type AuthorizationScopeAccess,
  type AuthorizationTransaction,
  type Subject,
  scopesEqual,
} from '@solvia/authorization';

import { getPostgresAuthorizationManager } from './postgres-authorization.transaction';

@Injectable()
export class PostgresAuthorizationScopeAccess implements AuthorizationScopeAccess {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async canAccessScope(
    principal: AuthorizationPrincipal,
    scope: AuthorizationScope,
    transaction?: AuthorizationTransaction,
  ): Promise<boolean> {
    if (
      !scopesEqual(principal.scope, scope) ||
      principal.actor.type !== 'HUMAN' ||
      principal.subject.type !== 'HUMAN' ||
      principal.actor.id !== principal.subject.id
    ) {
      return false;
    }

    const query = this.queryFor(transaction);
    const accounts = (await query(
      `SELECT "status", "version"
       FROM "solvia_identity"."account"
       WHERE "id" = $1
       FOR SHARE`,
      [principal.subject.id],
    )) as Array<{ status: string; version: number }>;
    const account = accounts[0];
    if (!account || account.status !== 'ACTIVE') {
      return false;
    }

    const sessions = (await query(
      `SELECT "version", "account_version", "credential_version", "revoked_at",
              ("access_expires_at" > now()) AS "access_valid",
              ("absolute_expires_at" > now()) AS "absolute_valid",
              ("idle_expires_at" > now()) AS "idle_valid"
       FROM "solvia_auth"."auth_session"
       WHERE "id" = $1 AND "account_id" = $2
       FOR SHARE`,
      [principal.sessionId, principal.subject.id],
    )) as Array<{
      version: number;
      account_version: number;
      credential_version: number;
      revoked_at: Date | null;
      access_valid: boolean;
      absolute_valid: boolean;
      idle_valid: boolean;
    }>;
    const session = sessions[0];
    if (
      !session ||
      session.version !== principal.sessionVersion ||
      session.account_version !== account.version ||
      session.revoked_at !== null ||
      !session.access_valid ||
      !session.absolute_valid ||
      !session.idle_valid
    ) {
      return false;
    }

    const credentials = (await query(
      `SELECT "status", "version"
       FROM "solvia_auth"."password_credential"
       WHERE "account_id" = $1
       FOR SHARE`,
      [principal.subject.id],
    )) as Array<{ status: string; version: number }>;
    const credential = credentials[0];
    if (
      !credential ||
      credential.status !== 'ACTIVE' ||
      credential.version !== session.credential_version
    ) {
      return false;
    }

    return this.subjectCanAccessScope(principal.subject, scope, transaction);
  }

  async subjectCanAccessScope(
    subject: Subject,
    scope: AuthorizationScope,
    transaction?: AuthorizationTransaction,
  ): Promise<boolean> {
    if (subject.type !== 'HUMAN' || scope.kind === 'PLATFORM') {
      return false;
    }
    const query = this.queryFor(transaction);
    const accounts = (await query(
      `SELECT "status" FROM "solvia_identity"."account"
       WHERE "id" = $1 FOR SHARE`,
      [subject.id],
    )) as Array<{ status: string }>;
    if (accounts[0]?.status !== 'ACTIVE') {
      return false;
    }

    if (scope.kind === 'WORKSPACE') {
      const workspaces = (await query(
        `SELECT "organization_id", "status" FROM "solvia_identity"."workspace"
         WHERE "id" = $1 FOR SHARE`,
        [scope.workspaceId],
      )) as Array<{ organization_id: string; status: string }>;
      const workspace = workspaces[0];
      if (
        !workspace ||
        workspace.status !== 'ACTIVE' ||
        (scope.organizationId !== undefined &&
          scope.organizationId !== workspace.organization_id)
      ) {
        return false;
      }

      const organizations = (await query(
        `SELECT "status" FROM "solvia_identity"."organization"
         WHERE "id" = $1 FOR SHARE`,
        [workspace.organization_id],
      )) as Array<{ status: string }>;
      if (organizations[0]?.status !== 'ACTIVE') {
        return false;
      }

      const memberships = (await query(
        `SELECT "status" FROM "solvia_identity"."workspace_membership"
         WHERE "account_id" = $1 AND "workspace_id" = $2 FOR SHARE`,
        [subject.id, scope.workspaceId],
      )) as Array<{ status: string }>;
      return memberships[0]?.status === 'ACTIVE';
    }

    if (scope.kind !== 'ORGANIZATION') {
      return false;
    }
    const organizations = (await query(
      `SELECT "status" FROM "solvia_identity"."organization"
       WHERE "id" = $1 FOR SHARE`,
      [scope.organizationId],
    )) as Array<{ status: string }>;
    if (organizations[0]?.status !== 'ACTIVE') {
      return false;
    }
    const memberships = (await query(
      `SELECT "status" FROM "solvia_identity"."organization_membership"
       WHERE "account_id" = $1 AND "organization_id" = $2 FOR SHARE`,
      [subject.id, scope.organizationId],
    )) as Array<{ status: string }>;
    return memberships[0]?.status === 'ACTIVE';
  }

  private queryFor(
    transaction?: AuthorizationTransaction,
  ): (sql: string, parameters?: unknown[]) => Promise<unknown> {
    if (!transaction) {
      return this.dataSource.query.bind(this.dataSource);
    }
    const manager = getPostgresAuthorizationManager(transaction);
    return manager.query.bind(manager);
  }
}
