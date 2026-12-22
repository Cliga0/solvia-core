import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  Logger,
} from '@nestjs/common';
import { AuthorizationError } from '@solvia/authorization';
import { IdentityAccessError } from '@solvia/identity-access';

@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(GlobalExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    if (host.getType() !== 'http') {
      throw exception;
    }

    const context = host.switchToHttp();
    const response = context.getResponse<{
      status: (code: number) => {
        json: (body: Record<string, unknown>) => void;
      };
    }>();
    const request = context.getRequest<{
      method: string;
      route?: { path?: string };
    }>();
    const statusCode =
      exception instanceof HttpException
        ? exception.getStatus()
        : exception instanceof AuthorizationError
          ? authorizationStatus(exception.code)
          : exception instanceof IdentityAccessError
            ? identityAccessStatus(exception.code)
            : 500;
    const exceptionResponse =
      exception instanceof HttpException ? exception.getResponse() : undefined;
    const responseMessage =
      typeof exceptionResponse === 'string'
        ? exceptionResponse
        : typeof exceptionResponse === 'object' &&
            exceptionResponse !== null &&
            'message' in exceptionResponse
          ? exceptionResponse.message
          : exception instanceof IdentityAccessError
            ? exception.message
            : exception instanceof AuthorizationError && statusCode < 500
              ? exception.message
              : exception instanceof Error
                ? exception.message
                : 'Internal server error';
    const message =
      typeof responseMessage === 'string'
        ? responseMessage
        : String(responseMessage);

    if (statusCode >= 500) {
      const safeStack =
        exception instanceof Error
          ? exception.stack?.split('\n').slice(1).join('\n')
          : undefined;
      this.logger.error(
        `${request.method} ${request.route?.path ?? '<unmatched route>'} failed (${exception instanceof Error ? exception.name : 'unknown error'})`,
        safeStack,
      );
    }

    const payload: Record<string, unknown> = {
      statusCode,
      message: statusCode >= 500 ? 'Internal server error' : message,
    };
    if (
      typeof exceptionResponse === 'object' &&
      exceptionResponse !== null &&
      'code' in exceptionResponse &&
      typeof exceptionResponse.code === 'string'
    ) {
      payload.code = exceptionResponse.code;
    } else if (exception instanceof IdentityAccessError) {
      payload.code = exception.code;
    } else if (exception instanceof AuthorizationError) {
      payload.code = exception.code;
    }
    response.status(statusCode).json(payload);
  }
}

function authorizationStatus(code: AuthorizationError['code']): number {
  switch (code) {
    case 'INVALID_REQUEST':
    case 'INVALID_POLICY':
    case 'INVALID_SCOPE':
      return 400;
    case 'UNTRUSTED_PRINCIPAL':
      return 401;
    case 'POLICY_CONFLICT':
      return 403;
    case 'PERSISTENCE_ERROR':
      return 503;
  }
}

function identityAccessStatus(code: IdentityAccessError['code']): number {
  switch (code) {
    case 'INVALID_INPUT':
      return 400;
    case 'NOT_FOUND':
      return 404;
    case 'UNAUTHENTICATED':
      return 401;
    case 'FORBIDDEN':
      return 403;
    case 'RATE_LIMITED':
      return 429;
    case 'CONFLICT':
    case 'INVALID_STATE':
    case 'VERSION_CONFLICT':
      return 409;
    case 'PERSISTENCE_ERROR':
      return 500;
  }
}
