import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import {
  AuthenticationService,
  AuthenticatedPrincipal,
} from '@solvia/identity-access';

type AuthenticationRequest = {
  headers: Record<string, string | string[] | undefined>;
  params?: Record<string, string | undefined>;
  authenticatedPrincipal?: AuthenticatedPrincipal;
  workspacePrincipal?: AuthenticatedPrincipal;
};

abstract class SessionAuthenticationGuard implements CanActivate {
  constructor(
    private readonly authentication: AuthenticationService | undefined,
    private readonly required: boolean,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticationRequest>();
    const authorization = request.headers.authorization;
    if (authorization === undefined) {
      if (!this.required) {
        return true;
      }
      throw new UnauthorizedException('A valid bearer session is required');
    }
    if (typeof authorization !== 'string') {
      throw new UnauthorizedException('A valid bearer session is required');
    }
    const match = /^Bearer ([^\s]+)$/i.exec(authorization);
    if (!match || !this.authentication) {
      throw new UnauthorizedException('A valid bearer session is required');
    }

    const principal = await this.authentication.authenticateAccessToken(
      match[1],
    );
    if (!principal) {
      throw new UnauthorizedException('A valid bearer session is required');
    }
    request.authenticatedPrincipal = principal;

    const workspaceId = request.params?.workspaceId;
    if (workspaceId) {
      const workspacePrincipal =
        await this.authentication.authenticateWorkspaceAccess(
          principal,
          workspaceId,
        );
      if (!workspacePrincipal) {
        throw new ForbiddenException('Workspace access denied');
      }
      request.workspacePrincipal = workspacePrincipal;
    }
    return true;
  }
}

@Injectable()
export class AuthenticationSessionGuard extends SessionAuthenticationGuard {
  constructor(
    @Optional()
    @Inject(AuthenticationService)
    authentication?: AuthenticationService,
  ) {
    super(authentication, true);
  }
}

@Injectable()
export class OptionalAuthenticationSessionGuard extends SessionAuthenticationGuard {
  constructor(
    @Optional()
    @Inject(AuthenticationService)
    authentication?: AuthenticationService,
  ) {
    super(authentication, false);
  }
}
