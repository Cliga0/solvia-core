import {
  AccountLifecycleOutboxMessage,
  ClaimedLifecycleEmail,
  EncryptedLifecycleEmailPayload,
  LifecycleEmailMessage,
  LifecycleOutboxErrorCode,
  AccountLifecycleTokenMaterial,
  PendingAccountRegistration,
} from './account-lifecycle.types';

export const ACCOUNT_LIFECYCLE_STORE = Symbol('ACCOUNT_LIFECYCLE_STORE');
export const EMAIL_DELIVERY_PORT = Symbol('EMAIL_DELIVERY_PORT');
export const EMAIL_OUTBOX_STORE = Symbol('EMAIL_OUTBOX_STORE');
export const EMAIL_OUTBOX_CIPHER = Symbol('EMAIL_OUTBOX_CIPHER');

export interface AccountLifecycleStore {
  registerPendingAccount(
    registration: PendingAccountRegistration,
  ): Promise<boolean>;
  issueEmailVerificationToken(
    normalizedEmail: string,
    token: AccountLifecycleTokenMaterial,
    outboxMessage: AccountLifecycleOutboxMessage,
  ): Promise<boolean>;
  issuePasswordResetToken(
    normalizedEmail: string,
    token: AccountLifecycleTokenMaterial,
    outboxMessage: AccountLifecycleOutboxMessage,
  ): Promise<boolean>;
  consumeEmailVerificationToken(tokenHash: string, now: Date): Promise<boolean>;
  completePasswordReset(
    tokenHash: string,
    passwordHash: string,
    now: Date,
  ): Promise<boolean>;
}

export interface EmailOutboxStore {
  claimDue(
    now: Date,
    leaseUntil: Date,
    workerId: string,
    batchSize: number,
  ): Promise<ClaimedLifecycleEmail[]>;
  markAccepted(id: string, workerId: string, now: Date): Promise<void>;
  scheduleRetry(
    id: string,
    workerId: string,
    now: Date,
    availableAt: Date,
    errorCode: LifecycleOutboxErrorCode,
  ): Promise<void>;
  deadLetter(
    id: string,
    workerId: string,
    now: Date,
    errorCode: LifecycleOutboxErrorCode,
  ): Promise<void>;
}

export interface EmailOutboxCipher {
  seal(
    message: LifecycleEmailMessage,
  ): EncryptedLifecycleEmailPayload;
  open(
    id: string,
    kind: LifecycleEmailMessage['kind'],
    payload: EncryptedLifecycleEmailPayload,
  ): LifecycleEmailMessage;
}

export type EmailDeliveryResult =
  | { readonly status: 'ACCEPTED' }
  | { readonly status: 'UNAVAILABLE' }
  | { readonly status: 'RETRYABLE_FAILURE'; readonly errorCode: LifecycleOutboxErrorCode }
  | { readonly status: 'PERMANENT_FAILURE'; readonly errorCode: LifecycleOutboxErrorCode };

export interface EmailDeliveryPort {
  /**
   * The adapter must use idempotencyKey for safe retries and must never log the
   * token or recipient. ACCEPTED means accepted by the provider, not delivered
   * to the recipient.
   */
  isAvailable(): boolean;
  send(message: LifecycleEmailMessage): Promise<EmailDeliveryResult>;
}
