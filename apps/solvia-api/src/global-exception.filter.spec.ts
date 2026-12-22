import { ArgumentsHost, Logger } from '@nestjs/common';
import { AuthorizationError } from '@solvia/authorization';

import { GlobalExceptionFilter } from './global-exception.filter';

describe('GlobalExceptionFilter', () => {
  it('maps authorization failures without exposing infrastructure details', () => {
    const json = jest.fn();
    const status = jest.fn().mockReturnValue({ json });
    const host = {
      getType: () => 'http',
      switchToHttp: () => ({
        getRequest: () => ({
          method: 'POST',
          route: { path: '/authorization' },
        }),
        getResponse: () => ({ status }),
      }),
    } as unknown as ArgumentsHost;

    new GlobalExceptionFilter().catch(
      new AuthorizationError('POLICY_CONFLICT', 'Authorization denied'),
      host,
    );

    expect(status).toHaveBeenCalledWith(403);
    expect(json).toHaveBeenCalledWith({
      statusCode: 403,
      message: 'Authorization denied',
      code: 'POLICY_CONFLICT',
    });
  });

  it('does not log query parameters or exception messages', () => {
    const json = jest.fn();
    const status = jest.fn().mockReturnValue({ json });
    const request = {
      method: 'GET',
      url: '/records?filter=private-record-value',
      route: { path: '/records/:id' },
    };
    const host = {
      getType: () => 'http',
      switchToHttp: () => ({
        getRequest: () => request,
        getResponse: () => ({ status }),
      }),
    } as unknown as ArgumentsHost;
    const logger = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);

    try {
      new GlobalExceptionFilter().catch(
        new Error('driver reported private-record-value'),
        host,
      );

      expect(status).toHaveBeenCalledWith(500);
      expect(json).toHaveBeenCalledWith({
        statusCode: 500,
        message: 'Internal server error',
      });
      const logged = logger.mock.calls.flat().join(' ');
      expect(logged).toContain('GET /records/:id');
      expect(logged).not.toContain('private-record-value');
    } finally {
      logger.mockRestore();
    }
  });
});
