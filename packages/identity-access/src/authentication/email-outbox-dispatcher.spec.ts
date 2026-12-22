import { randomUUID } from 'node:crypto';

import {
  EmailDeliveryPort,
  EmailOutboxStore,
} from './account-lifecycle.ports';
import {
  AccountLifecycleOutboxMessage,
  ClaimedLifecycleEmail,
  LifecycleEmailMessage,
  LifecycleOutboxErrorCode,
} from './account-lifecycle.types';
import { AesGcmEmailOutboxCipher } from './aes-gcm-email-outbox.cipher';
import { EmailOutboxDispatcher } from './email-outbox-dispatcher';

class FakeOutboxStore implements EmailOutboxStore {
  readonly jobs = new Map<
    string,
    AccountLifecycleOutboxMessage & {
      status: 'PENDING' | 'PROCESSING' | 'RETRY' | 'SENT' | 'DEAD_LETTER';
      attempts: number;
      availableAt: Date;
      leaseOwner: string | null;
      leaseUntil: Date | null;
      errorCode: LifecycleOutboxErrorCode | null;
    }
  >();

  seed(message: AccountLifecycleOutboxMessage): void {
    this.jobs.set(message.id, {
      ...message,
      status: 'PENDING',
      attempts: 0,
      availableAt: message.createdAt,
      leaseOwner: null,
      leaseUntil: null,
      errorCode: null,
    });
  }

  async claimDue(
    now: Date,
    leaseUntil: Date,
    workerId: string,
    batchSize: number,
  ): Promise<ClaimedLifecycleEmail[]> {
    const claimed: ClaimedLifecycleEmail[] = [];
    for (const job of this.jobs.values()) {
      const isDue =
        ((job.status === 'PENDING' || job.status === 'RETRY') &&
          job.availableAt <= now) ||
        (job.status === 'PROCESSING' &&
          job.leaseUntil !== null &&
          job.leaseUntil <= now);
      if (!isDue || job.expiresAt <= now || claimed.length >= batchSize) {
        continue;
      }
      job.status = 'PROCESSING';
      job.leaseOwner = workerId;
      job.leaseUntil = leaseUntil;
      job.attempts += 1;
      claimed.push({
        id: job.id,
        kind: job.kind,
        tokenHash: job.tokenHash,
        expiresAt: job.expiresAt,
        payload: job.payload,
        attemptCount: job.attempts,
        workerId,
      });
    }
    return claimed;
  }

  async markAccepted(id: string, workerId: string): Promise<void> {
    const job = this.requireLease(id, workerId);
    job.status = 'SENT';
    job.leaseOwner = null;
    job.leaseUntil = null;
  }

  async scheduleRetry(
    id: string,
    workerId: string,
    _now: Date,
    availableAt: Date,
    errorCode: LifecycleOutboxErrorCode,
  ): Promise<void> {
    const job = this.requireLease(id, workerId);
    job.status = 'RETRY';
    job.availableAt = availableAt;
    job.errorCode = errorCode;
    job.leaseOwner = null;
    job.leaseUntil = null;
  }

  async deadLetter(
    id: string,
    workerId: string,
    _now: Date,
    errorCode: LifecycleOutboxErrorCode,
  ): Promise<void> {
    const job = this.requireLease(id, workerId);
    job.status = 'DEAD_LETTER';
    job.errorCode = errorCode;
    job.leaseOwner = null;
    job.leaseUntil = null;
  }

  private requireLease(id: string, workerId: string) {
    const job = this.jobs.get(id);
    if (!job || job.status !== 'PROCESSING' || job.leaseOwner !== workerId) {
      throw new Error('lease lost');
    }
    return job;
  }
}

describe('EmailOutboxDispatcher', () => {
  const now = new Date('2026-12-21T10:00:00.000Z');
  const cipher = new AesGcmEmailOutboxCipher(
    'unit-v1',
    new Map([['unit-v1', Buffer.alloc(32, 77)]]),
  );
  let store: FakeOutboxStore;
  let delivery: EmailDeliveryPort;
  let messages: LifecycleEmailMessage[];

  function queuedMessage(): AccountLifecycleOutboxMessage {
    const id = randomUUID();
    const message: LifecycleEmailMessage = {
      kind: 'EMAIL_VERIFICATION',
      recipient: 'person@example.test',
      token: `solvia.verify.v1.${Buffer.alloc(32, 11).toString('base64url')}`,
      expiresAt: new Date(now.getTime() + 60_000),
      idempotencyKey: id,
    };
    return {
      id,
      kind: message.kind,
      tokenHash: 'a'.repeat(64),
      createdAt: now,
      expiresAt: message.expiresAt,
      payload: cipher.seal(message),
    };
  }

  beforeEach(() => {
    store = new FakeOutboxStore();
    messages = [];
    delivery = {
      isAvailable: () => true,
      async send(message) {
        messages.push(message);
        return { status: 'ACCEPTED' };
      },
    };
  });

  it('does not claim or lose messages while the provider is unavailable', async () => {
    const job = queuedMessage();
    store.seed(job);
    const unavailable: EmailDeliveryPort = {
      isAvailable: () => false,
      async send() {
        return { status: 'UNAVAILABLE' };
      },
    };
    const dispatcher = new EmailOutboxDispatcher(store, cipher, unavailable);

    await expect(dispatcher.dispatchBatch(now)).resolves.toMatchObject({
      status: 'UNAVAILABLE',
      claimed: 0,
    });
    expect(store.jobs.get(job.id)?.status).toBe('PENDING');
  });

  it('acknowledges provider acceptance and uses one idempotent message', async () => {
    const job = queuedMessage();
    store.seed(job);
    const dispatcher = new EmailOutboxDispatcher(store, cipher, delivery);

    await expect(dispatcher.dispatchBatch(now)).resolves.toMatchObject({
      claimed: 1,
      accepted: 1,
    });
    expect(messages).toHaveLength(1);
    expect(messages[0]?.idempotencyKey).toBe(job.id);
    expect(store.jobs.get(job.id)?.status).toBe('SENT');
  });

  it('retries with bounded exponential backoff then dead-letters permanently', async () => {
    const job = queuedMessage();
    store.seed(job);
    delivery.send = async () => ({
      status: 'RETRYABLE_FAILURE',
      errorCode: 'PROVIDER_RETRYABLE',
    });
    const dispatcher = new EmailOutboxDispatcher(store, cipher, delivery);
    const first = await dispatcher.dispatchBatch(now);
    expect(first.retried).toBe(1);
    expect(store.jobs.get(job.id)?.availableAt.getTime()).toBe(
      now.getTime() + 1_000,
    );

    for (let attempt = 2; attempt <= 8; attempt += 1) {
      const next = store.jobs.get(job.id)!.availableAt;
      await dispatcher.dispatchBatch(next);
    }
    expect(store.jobs.get(job.id)?.status).toBe('DEAD_LETTER');
    expect(store.jobs.get(job.id)?.attempts).toBe(8);
  });

  it('prevents concurrent dispatchers from claiming the same active lease', async () => {
    const job = queuedMessage();
    store.seed(job);
    const first = new EmailOutboxDispatcher(store, cipher, delivery);
    const second = new EmailOutboxDispatcher(store, cipher, delivery);

    const results = await Promise.all([
      first.dispatchBatch(now),
      second.dispatchBatch(now),
    ]);
    expect(results.reduce((total, result) => total + result.claimed, 0)).toBe(1);
    expect(messages).toHaveLength(1);
  });

  it('recovers a processing job after its lease expires', async () => {
    const job = queuedMessage();
    store.seed(job);
    await store.claimDue(
      now,
      new Date(now.getTime() + 100),
      'crashed-worker',
      1,
    );
    const dispatcher = new EmailOutboxDispatcher(store, cipher, delivery);

    await expect(
      dispatcher.dispatchBatch(new Date(now.getTime() + 101)),
    ).resolves.toMatchObject({ claimed: 1, accepted: 1 });
    expect(messages).toHaveLength(1);
    expect(store.jobs.get(job.id)?.attempts).toBe(2);
  });
});
