import {
  LifecycleEmailMessage,
} from '@solvia/identity-access';

import { HttpEmailDeliveryAdapter } from './http-email-delivery.adapter';

const configuration = {
  endpoint: 'https://mailer.example.test/v1/messages',
  apiKey: 'unit-test-provider-secret',
  fromAddress: 'accounts@example.test',
  publicAppUrl: 'https://app.example.test/account/',
};

const message: LifecycleEmailMessage = {
  kind: 'EMAIL_VERIFICATION',
  recipient: 'person@example.test',
  token: 'solvia.verify.v1.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  expiresAt: new Date('2026-12-21T12:00:00.000Z'),
  idempotencyKey: 'email-outbox-job-1',
};

describe('HttpEmailDeliveryAdapter', () => {
  afterEach(() => jest.restoreAllMocks());

  it('reports unavailable when no provider is configured', async () => {
    const adapter = new HttpEmailDeliveryAdapter();
    expect(adapter.isAvailable()).toBe(false);
    await expect(adapter.send(message)).resolves.toEqual({
      status: 'UNAVAILABLE',
    });
  });

  it('sends explicit lifecycle templates with an idempotency key', async () => {
    const fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(null, { status: 202 }));
    const adapter = new HttpEmailDeliveryAdapter(configuration);

    await expect(adapter.send(message)).resolves.toEqual({
      status: 'ACCEPTED',
    });
    const [, request] = fetchSpy.mock.calls[0]!;
    expect(request?.headers).toMatchObject({
      Authorization: `Bearer ${configuration.apiKey}`,
      'Idempotency-Key': message.idempotencyKey,
    });
    const body = JSON.parse(String(request?.body)) as {
      subject: string;
      text: string;
      html: string;
    };
    expect(body.subject).toContain('Verify');
    expect(body.text).toContain('verify-email#token=');
    expect(body.html).toContain('verify-email#token=');
    expect(body.text).not.toContain('?token=');
  });

  it('classifies retryable and permanent provider responses without exposing response bodies', async () => {
    const adapter = new HttpEmailDeliveryAdapter(configuration);
    jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('sensitive provider detail', { status: 429 }))
      .mockResolvedValueOnce(new Response('sensitive provider detail', { status: 400 }));

    await expect(adapter.send(message)).resolves.toEqual({
      status: 'RETRYABLE_FAILURE',
      errorCode: 'PROVIDER_RETRYABLE',
    });
    await expect(adapter.send(message)).resolves.toEqual({
      status: 'PERMANENT_FAILURE',
      errorCode: 'PROVIDER_PERMANENT',
    });
  });

  it('classifies provider timeout as retryable', async () => {
    jest
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new DOMException('timeout', 'TimeoutError'));
    const adapter = new HttpEmailDeliveryAdapter({
      ...configuration,
      timeoutMilliseconds: 200,
    });

    await expect(adapter.send(message)).resolves.toEqual({
      status: 'RETRYABLE_FAILURE',
      errorCode: 'DELIVERY_TIMEOUT',
    });
  });

  it('rejects insecure provider and application URLs', () => {
    expect(
      () =>
        new HttpEmailDeliveryAdapter({
          ...configuration,
          endpoint: 'http://mailer.example.test/send',
        }),
    ).toThrow('HTTPS');
    expect(
      () =>
        new HttpEmailDeliveryAdapter({
          ...configuration,
          publicAppUrl: 'https://user:password@app.example.test/',
        }),
    ).toThrow('HTTPS');
  });
});
