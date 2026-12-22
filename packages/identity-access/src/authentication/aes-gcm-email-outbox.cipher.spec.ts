import { AesGcmEmailOutboxCipher } from './aes-gcm-email-outbox.cipher';

describe('AesGcmEmailOutboxCipher', () => {
  it('encrypts message contents and authenticates the job id and kind', () => {
    const cipher = new AesGcmEmailOutboxCipher(
      'current',
      new Map([['current', Buffer.alloc(32, 9)]]),
    );
    const message = {
      kind: 'PASSWORD_RESET' as const,
      recipient: 'person@example.test',
      token: `solvia.reset.v1.${Buffer.alloc(32, 18).toString('base64url')}`,
      expiresAt: new Date('2026-12-21T11:00:00.000Z'),
      idempotencyKey: 'outbox-1',
    };
    const sealed = cipher.seal(message);

    expect(sealed.ciphertext).not.toContain(message.token);
    expect(cipher.open('outbox-1', 'PASSWORD_RESET', sealed)).toEqual(message);
    expect(() => cipher.open('other-id', 'PASSWORD_RESET', sealed)).toThrow();
    expect(() => cipher.open('outbox-1', 'EMAIL_VERIFICATION', sealed)).toThrow();
    expect(() =>
      cipher.open('outbox-1', 'PASSWORD_RESET', {
        ...sealed,
        ciphertext: `${sealed.ciphertext.slice(0, -1)}A`,
      }),
    ).toThrow();
  });

  it('supports old key versions while sealing with the configured active key', () => {
    const oldCipher = new AesGcmEmailOutboxCipher(
      'old',
      new Map([['old', Buffer.alloc(32, 3)]]),
    );
    const message = {
      kind: 'EMAIL_VERIFICATION' as const,
      recipient: 'person@example.test',
      token: `solvia.verify.v1.${Buffer.alloc(32, 22).toString('base64url')}`,
      expiresAt: new Date('2026-12-21T11:00:00.000Z'),
      idempotencyKey: 'outbox-2',
    };
    const encryptedWithOldKey = oldCipher.seal(message);
    const rotatedCipher = new AesGcmEmailOutboxCipher(
      'current',
      new Map([
        ['old', Buffer.alloc(32, 3)],
        ['current', Buffer.alloc(32, 4)],
      ]),
    );

    expect(rotatedCipher.open('outbox-2', message.kind, encryptedWithOldKey)).toEqual(
      message,
    );
    expect(rotatedCipher.seal(message).keyId).toBe('current');
  });

  it('rejects malformed and non-256-bit key rings', () => {
    expect(() =>
      AesGcmEmailOutboxCipher.fromConfiguration('not-json', 'v1'),
    ).toThrow('key ring is invalid');
    expect(() =>
      AesGcmEmailOutboxCipher.fromConfiguration(
        '{"v1":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"}',
        'v1',
      ),
    ).toThrow('key ring is invalid');
  });
});
