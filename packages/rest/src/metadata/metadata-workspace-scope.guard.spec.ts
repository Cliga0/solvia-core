import {
  ExecutionContext,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';

import { MetadataWorkspaceScopeGuard } from './metadata-workspace-scope.guard';

const workspaceId = 'f3030f09-6e68-4c2c-b6d6-0a4d5f71d050';

function executionContext(request: object): ExecutionContext {
  return {
    switchToHttp: () => ({
      getRequest: () => request,
    }),
  } as ExecutionContext;
}

describe('MetadataWorkspaceScopeGuard', () => {
  it('fails closed in production without an authenticated principal', () => {
    const guard = new MetadataWorkspaceScopeGuard({
      NODE_ENV: 'production',
    } as ConstructorParameters<typeof MetadataWorkspaceScopeGuard>[0]);
    const context = executionContext({
      params: { workspaceId },
      headers: { 'x-solvia-dev-workspace': workspaceId },
      socket: { remoteAddress: '127.0.0.1' },
    });

    expect(() => guard.canActivate(context)).toThrow(UnauthorizedException);
  });

  it('accepts a matching trusted principal and rejects a mismatching one', () => {
    const guard = new MetadataWorkspaceScopeGuard({
      NODE_ENV: 'production',
    } as ConstructorParameters<typeof MetadataWorkspaceScopeGuard>[0]);
    const matching = executionContext({
      params: { workspaceId },
      headers: {},
      workspacePrincipal: { workspaceId },
    });
    const mismatching = executionContext({
      params: { workspaceId },
      headers: {},
      workspacePrincipal: {
        workspaceId: 'ca154d4a-9766-4c6a-bb42-a7b9020b9ed0',
      },
    });

    expect(guard.canActivate(matching)).toBe(true);
    expect(() => guard.canActivate(mismatching)).toThrow(ForbiddenException);
  });

  it('accepts the explicit loopback workspace selector only in development', () => {
    const guard = new MetadataWorkspaceScopeGuard({
      NODE_ENV: 'development',
    } as ConstructorParameters<typeof MetadataWorkspaceScopeGuard>[0]);
    const context = executionContext({
      params: { workspaceId },
      headers: { 'x-solvia-dev-workspace': workspaceId },
      socket: { remoteAddress: '::ffff:127.0.0.1' },
    });

    expect(guard.canActivate(context)).toBe(true);
  });
});
