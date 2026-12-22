import { GUARDS_METADATA, PATH_METADATA } from '@nestjs/common/constants';

import { AuthenticationController } from './authentication.controller';
import {
  AuthenticationSessionGuard,
  OptionalAuthenticationSessionGuard,
} from './authentication-session.guard';
import { AuthorizationController } from '../authorization/authorization.controller';
import { HealthController } from '../health/health.controller';
import { MetadataController } from '../metadata/metadata.controller';
import { MetadataWorkspaceScopeGuard } from '../metadata/metadata-workspace-scope.guard';
import { RecordController } from '../records/record.controller';

function guardsForMethod(controller: object, methodName: string): unknown[] {
  const method = (controller as Record<string, unknown>)[methodName];
  if (typeof method !== 'function') {
    throw new Error(`Controller method ${methodName} does not exist`);
  }
  return Reflect.getMetadata(GUARDS_METADATA, method) ?? [];
}

function guardsForController(controller: object): unknown[] {
  return Reflect.getMetadata(GUARDS_METADATA, controller) ?? [];
}

describe('authentication route security contract', () => {
  it('keeps login and refresh public while protecting session operations', () => {
    const prototype = AuthenticationController.prototype;

    expect(guardsForMethod(prototype, 'login')).toEqual([]);
    expect(guardsForMethod(prototype, 'refresh')).toEqual([]);
    for (const method of [
      'logout',
      'current',
      'sessions',
      'revokeAll',
      'revokeOne',
      'changePassword',
    ]) {
      expect(guardsForMethod(prototype, method)).toContain(
        AuthenticationSessionGuard,
      );
    }
  });

  it('classifies account lifecycle routes as explicit public proof endpoints', () => {
    const prototype = AuthenticationController.prototype;
    for (const method of [
      'registerAccount',
      'verifyEmail',
      'resendEmailVerification',
      'requestPasswordReset',
      'completePasswordReset',
    ]) {
      expect(guardsForMethod(prototype, method)).toEqual([]);
    }
  });

  it('requires a verified session before authorization administration', () => {
    expect(guardsForController(AuthorizationController)).toContain(
      AuthenticationSessionGuard,
    );
  });

  it('keeps metadata and record local-development access behind workspace scope', () => {
    for (const controller of [MetadataController, RecordController]) {
      expect(guardsForController(controller)).toEqual(
        expect.arrayContaining([
          OptionalAuthenticationSessionGuard,
          MetadataWorkspaceScopeGuard,
        ]),
      );
    }
  });

  it('requires every REST route to have an explicit guard or public classification', () => {
    const controllers = [
      HealthController,
      AuthenticationController,
      AuthorizationController,
      MetadataController,
      RecordController,
    ];
    const explicitlyPublic = new Set([
      'HealthController.health',
      'AuthenticationController.login',
      'AuthenticationController.refresh',
      'AuthenticationController.registerAccount',
      'AuthenticationController.verifyEmail',
      'AuthenticationController.resendEmailVerification',
      'AuthenticationController.requestPasswordReset',
      'AuthenticationController.completePasswordReset',
    ]);

    for (const controller of controllers) {
      const prototype = controller.prototype as unknown as Record<
        string,
        unknown
      >;
      for (const methodName of Object.getOwnPropertyNames(prototype)) {
        if (methodName === 'constructor') {
          continue;
        }
        const method = prototype[methodName];
        if (
          typeof method !== 'function' ||
          Reflect.getMetadata(PATH_METADATA, method) === undefined
        ) {
          continue;
        }

        const routeKey = `${controller.name}.${methodName}`;
        const hasExplicitGuard =
          guardsForController(controller).length > 0 ||
          guardsForMethod(prototype, methodName).length > 0;
        if (!hasExplicitGuard && !explicitlyPublic.has(routeKey)) {
          throw new Error(
            `${routeKey} must be guarded or explicitly listed as public`,
          );
        }
      }
    }
  });
});
