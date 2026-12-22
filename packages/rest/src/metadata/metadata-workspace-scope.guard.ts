import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';

import { Environment } from '@solvia/shared';

export const METADATA_ENVIRONMENT = Symbol('METADATA_ENVIRONMENT');

type WorkspacePrincipal = {
  workspaceId: string;
};

type MetadataRequest = {
  params: { workspaceId?: string };
  headers: Record<string, string | string[] | undefined>;
  ip?: string;
  socket?: { remoteAddress?: string };
  workspacePrincipal?: WorkspacePrincipal;
};

@Injectable()
export class MetadataWorkspaceScopeGuard implements CanActivate {
  constructor(
    @Inject(METADATA_ENVIRONMENT) private readonly environment: Environment,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<MetadataRequest>();
    const requestedWorkspaceId = request.params.workspaceId;
    const authenticatedWorkspaceId = request.workspacePrincipal?.workspaceId;

    if (authenticatedWorkspaceId) {
      if (authenticatedWorkspaceId !== requestedWorkspaceId) {
        throw new ForbiddenException(
          'Workspace scope does not match the principal',
        );
      }

      return true;
    }

    const developmentWorkspaceHeader =
      request.headers['x-solvia-dev-workspace'];
    const developmentWorkspaceId = Array.isArray(developmentWorkspaceHeader)
      ? developmentWorkspaceHeader[0]
      : developmentWorkspaceHeader;
    const hasForwardedClientAddress = [
      'forwarded',
      'x-forwarded-for',
      'x-real-ip',
    ].some((header) => request.headers[header] !== undefined);
    const clientAddress = request.socket?.remoteAddress;
    const isLocalRequest =
      clientAddress === '::1' ||
      clientAddress === '127.0.0.1' ||
      clientAddress === '::ffff:127.0.0.1';

    if (
      this.environment.NODE_ENV === 'development' &&
      !hasForwardedClientAddress &&
      isLocalRequest &&
      developmentWorkspaceId &&
      developmentWorkspaceId === requestedWorkspaceId
    ) {
      request.workspacePrincipal = { workspaceId: requestedWorkspaceId };
      return true;
    }

    throw new UnauthorizedException(
      'An authenticated workspace principal is required',
    );
  }
}
