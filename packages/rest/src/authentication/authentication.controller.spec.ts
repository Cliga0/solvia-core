import { BadRequestException } from '@nestjs/common';
import {
  AccountLifecycleRequestResult,
  AccountLifecycleService,
  AuthenticationService,
} from '@solvia/identity-access';

import { AuthenticationController } from './authentication.controller';

const source = { socket: { remoteAddress: '127.0.0.1' } };
const response = { setHeader: jest.fn() };

function lifecycleStub(
  result: AccountLifecycleRequestResult = {
    accepted: true,
    deliveryStatus: 'ACCEPTED',
  },
): jest.Mocked<
  Pick<
    AccountLifecycleService,
    | 'registerAccount'
    | 'resendEmailVerification'
    | 'verifyEmail'
    | 'requestPasswordReset'
    | 'completePasswordReset'
  >
> {
  return {
    registerAccount: jest.fn().mockResolvedValue(result),
    resendEmailVerification: jest.fn().mockResolvedValue(result),
    verifyEmail: jest.fn().mockResolvedValue(undefined),
    requestPasswordReset: jest.fn().mockResolvedValue(result),
    completePasswordReset: jest.fn().mockResolvedValue(undefined),
  };
}

describe('AuthenticationController account lifecycle routes', () => {
  it('returns the same non-delivery-confirming registration response for created and duplicate accounts', async () => {
    const lifecycle = lifecycleStub({
      accepted: true,
      deliveryStatus: 'ACCEPTED',
    });
    const controller = new AuthenticationController(
      {} as AuthenticationService,
      lifecycle as unknown as AccountLifecycleService,
    );
    const first = await controller.registerAccount(
      {
        email: 'person@example.test',
        password: 'correct horse battery staple',
      },
      source,
      response,
    );
    lifecycle.registerAccount.mockResolvedValueOnce({
      accepted: true,
      deliveryStatus: 'NOT_ATTEMPTED',
    });
    const second = await controller.registerAccount(
      {
        email: 'person@example.test',
        password: 'correct horse battery staple',
      },
      source,
      response,
    );

    expect(first).toEqual({ accepted: true, deliveryConfirmed: false });
    expect(second).toEqual(first);
    expect(lifecycle.registerAccount).toHaveBeenCalledWith({
      email: 'person@example.test',
      password: 'correct horse battery staple',
      remoteAddress: source.socket.remoteAddress,
    });
    expect(response.setHeader).toHaveBeenCalledWith(
      'Cache-Control',
      'no-store',
    );
  });

  it('keeps verification and reset tokens out of public responses', async () => {
    const lifecycle = lifecycleStub({
      accepted: true,
      deliveryStatus: 'UNAVAILABLE',
    });
    const controller = new AuthenticationController(
      {} as AuthenticationService,
      lifecycle as unknown as AccountLifecycleService,
    );
    const resetRequest = await controller.requestPasswordReset(
      { email: 'person@example.test' },
      source,
      response,
    );
    const verified = await controller.verifyEmail(
      { token: `solvia.verify.v1.${'a'.repeat(43)}` },
      source,
      response,
    );
    const completed = await controller.completePasswordReset(
      {
        token: `solvia.reset.v1.${'b'.repeat(43)}`,
        newPassword: 'a newer correct horse battery staple',
      },
      source,
      response,
    );

    expect(resetRequest).toEqual({ accepted: true, deliveryConfirmed: false });
    expect(verified).toEqual({ verified: true });
    expect(completed).toEqual({ reset: true, sessionsRevoked: true });
    expect(JSON.stringify([resetRequest, verified, completed])).not.toContain(
      'solvia.verify',
    );
    expect(JSON.stringify([resetRequest, verified, completed])).not.toContain(
      'solvia.reset',
    );
  });

  it('does not distinguish known and unknown email reset requests in its public response', async () => {
    const lifecycle = lifecycleStub({
      accepted: true,
      deliveryStatus: 'ACCEPTED',
    });
    const controller = new AuthenticationController(
      {} as AuthenticationService,
      lifecycle as unknown as AccountLifecycleService,
    );
    const known = await controller.requestPasswordReset(
      { email: 'known@example.test' },
      source,
      response,
    );
    lifecycle.requestPasswordReset.mockResolvedValueOnce({
      accepted: true,
      deliveryStatus: 'NOT_ATTEMPTED',
    });
    const unknown = await controller.requestPasswordReset(
      { email: 'unknown@example.test' },
      source,
      response,
    );

    expect(unknown).toEqual(known);
    expect(known).toEqual({ accepted: true, deliveryConfirmed: false });
  });

  it('strictly validates public lifecycle inputs before invoking application use cases', async () => {
    const lifecycle = lifecycleStub();
    const controller = new AuthenticationController(
      {} as AuthenticationService,
      lifecycle as unknown as AccountLifecycleService,
    );

    await expect(
      controller.registerAccount(
        {
          email: 'invalid',
          password: 'correct horse battery staple',
          accountId: 'forged',
        },
        source,
        response,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(lifecycle.registerAccount).not.toHaveBeenCalled();
  });
});
