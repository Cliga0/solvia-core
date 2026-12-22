import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
} from 'node:crypto';

import {
  EmailOutboxCipher,
} from './account-lifecycle.ports';
import {
  EncryptedLifecycleEmailPayload,
  LifecycleEmailMessage,
} from './account-lifecycle.types';

const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

export class AesGcmEmailOutboxCipher implements EmailOutboxCipher {
  private readonly keys: ReadonlyMap<string, Buffer>;

  constructor(
    private readonly activeKeyId: string,
    keys: ReadonlyMap<string, Buffer>,
  ) {
    if (!keys.has(activeKeyId)) {
      throw new Error('Active email outbox encryption key is unavailable');
    }
    for (const key of keys.values()) {
      if (key.length !== KEY_BYTES) {
        throw new Error('Email outbox encryption keys must contain 32 bytes');
      }
    }
    this.keys = new Map(
      [...keys.entries()].map(([keyId, key]) => [keyId, Buffer.from(key)]),
    );
  }

  static fromConfiguration(
    keyRingJson: string,
    activeKeyId: string,
  ): AesGcmEmailOutboxCipher {
    let parsed: unknown;
    try {
      parsed = JSON.parse(keyRingJson);
    } catch {
      throw new Error('Email outbox encryption key ring is invalid');
    }
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      throw new Error('Email outbox encryption key ring is invalid');
    }

    const keys = new Map<string, Buffer>();
    for (const [keyId, encodedKey] of Object.entries(parsed)) {
      if (
        !/^[A-Za-z0-9_-]{1,32}$/.test(keyId) ||
        typeof encodedKey !== 'string' ||
        !/^[A-Za-z0-9_-]{43}$/.test(encodedKey)
      ) {
        throw new Error('Email outbox encryption key ring is invalid');
      }
      const key = Buffer.from(encodedKey, 'base64url');
      if (key.length !== KEY_BYTES) {
        throw new Error('Email outbox encryption key ring is invalid');
      }
      keys.set(keyId, key);
    }
    if (keys.size === 0 || !keys.has(activeKeyId)) {
      throw new Error('Active email outbox encryption key is unavailable');
    }
    return new AesGcmEmailOutboxCipher(activeKeyId, keys);
  }

  seal(message: LifecycleEmailMessage): EncryptedLifecycleEmailPayload {
    const key = this.keys.get(this.activeKeyId);
    if (!key) {
      throw new Error('Active email outbox encryption key is unavailable');
    }
    const nonce = randomBytes(NONCE_BYTES);
    const cipher = createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(associatedData(message.idempotencyKey, message.kind));
    const ciphertext = Buffer.concat([
      cipher.update(JSON.stringify(message), 'utf8'),
      cipher.final(),
    ]);
    return {
      keyId: this.activeKeyId,
      nonce: nonce.toString('base64url'),
      ciphertext: ciphertext.toString('base64url'),
      authenticationTag: cipher.getAuthTag().toString('base64url'),
    };
  }

  open(
    id: string,
    kind: LifecycleEmailMessage['kind'],
    payload: EncryptedLifecycleEmailPayload,
  ): LifecycleEmailMessage {
    const key = this.keys.get(payload.keyId);
    if (!key) {
      throw new Error('Email outbox encryption key version is unavailable');
    }
    const nonce = decodeCanonicalBase64Url(payload.nonce);
    const ciphertext = decodeCanonicalBase64Url(payload.ciphertext);
    const tag = decodeCanonicalBase64Url(payload.authenticationTag);
    if (nonce.length !== NONCE_BYTES || tag.length !== TAG_BYTES) {
      throw new Error('Email outbox encrypted payload is invalid');
    }

    const decipher = createDecipheriv('aes-256-gcm', key, nonce);
    decipher.setAAD(associatedData(id, kind));
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]).toString('utf8');
    const parsed: unknown = JSON.parse(plaintext);
    if (!isLifecycleEmailMessage(parsed, id, kind)) {
      throw new Error('Email outbox encrypted payload is invalid');
    }
    return {
      ...parsed,
      expiresAt: new Date(String(parsed.expiresAt)),
    };
  }
}

function associatedData(id: string, kind: LifecycleEmailMessage['kind']): Buffer {
  return Buffer.from(`solvia-email-outbox:v1\0${id}\0${kind}`, 'utf8');
}

function decodeCanonicalBase64Url(value: string): Buffer {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new Error('Email outbox encrypted payload is invalid');
  }
  const decoded = Buffer.from(value, 'base64url');
  if (decoded.toString('base64url') !== value) {
    throw new Error('Email outbox encrypted payload is invalid');
  }
  return decoded;
}

function isLifecycleEmailMessage(
  value: unknown,
  id: string,
  kind: LifecycleEmailMessage['kind'],
): value is LifecycleEmailMessage {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const message = value as Record<string, unknown>;
  return (
    message.kind === kind &&
    typeof message.recipient === 'string' &&
    message.recipient.length > 0 &&
    typeof message.token === 'string' &&
    message.token.length > 0 &&
    typeof message.expiresAt === 'string' &&
    Number.isFinite(Date.parse(message.expiresAt)) &&
    message.idempotencyKey === id
  );
}
