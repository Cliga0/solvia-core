import { Account, AccountEmail } from '../domain/identity-access.types';

export type AccountLifecycleTokenKind = 'EMAIL_VERIFICATION' | 'PASSWORD_RESET';

export type AccountLifecycleTokenMaterial = {
  id: string;
  kind: AccountLifecycleTokenKind;
  tokenHash: string;
  expiresAt: Date;
  createdAt: Date;
};

export type PersistedAccountLifecycleToken = AccountLifecycleTokenMaterial & {
  accountId: string;
  emailId: string;
  credentialVersion: number | null;
  consumedAt?: Date | null;
  revokedAt?: Date | null;
};

export type EncryptedLifecycleEmailPayload = {
  readonly keyId: string;
  readonly nonce: string;
  readonly ciphertext: string;
  readonly authenticationTag: string;
};

export type AccountLifecycleOutboxMessage = {
  readonly id: string;
  readonly kind: AccountLifecycleTokenKind;
  readonly tokenHash: string;
  readonly createdAt: Date;
  readonly expiresAt: Date;
  readonly payload: EncryptedLifecycleEmailPayload;
};

export type ClaimedLifecycleEmail = AccountLifecycleOutboxMessage & {
  readonly attemptCount: number;
  readonly workerId: string;
};

export type LifecycleOutboxErrorCode =
  | 'PROVIDER_RETRYABLE'
  | 'PROVIDER_PERMANENT'
  | 'PROVIDER_UNAVAILABLE'
  | 'DELIVERY_TIMEOUT'
  | 'PAYLOAD_INVALID'
  | 'ATTEMPT_LIMIT';

export type LifecycleEmailMessage =
  | {
      kind: 'EMAIL_VERIFICATION';
      recipient: string;
      token: string;
      expiresAt: Date;
      idempotencyKey: string;
    }
  | {
      kind: 'PASSWORD_RESET';
      recipient: string;
      token: string;
      expiresAt: Date;
      idempotencyKey: string;
    };

export type EmailDeliveryStatus = 'QUEUED' | 'NOT_ATTEMPTED';

export type AccountLifecycleRequestResult = {
  readonly accepted: true;
  readonly deliveryStatus: EmailDeliveryStatus | 'NOT_ATTEMPTED';
};

export type PendingAccountRegistration = {
  account: Account;
  email: AccountEmail;
  passwordHash: string;
  verificationToken: PersistedAccountLifecycleToken;
  outboxMessage: AccountLifecycleOutboxMessage;
};
