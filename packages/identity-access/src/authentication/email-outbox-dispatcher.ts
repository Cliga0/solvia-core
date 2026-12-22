import { randomUUID } from 'node:crypto';

import {
  EmailDeliveryPort,
  EmailOutboxCipher,
  EmailOutboxStore,
} from './account-lifecycle.ports';
import { LifecycleOutboxErrorCode } from './account-lifecycle.types';

const MAX_ATTEMPTS = 8;
const BASE_RETRY_DELAY_MS = 1_000;
const MAX_RETRY_DELAY_MS = 30 * 60 * 1_000;
const LEASE_MS = 2 * 60 * 1_000;
const BATCH_SIZE = 4;

export type EmailOutboxBatchResult = {
  readonly status: 'PROCESSED' | 'UNAVAILABLE';
  readonly claimed: number;
  readonly accepted: number;
  readonly retried: number;
  readonly deadLettered: number;
};

export class EmailOutboxDispatcher {
  constructor(
    private readonly store: EmailOutboxStore,
    private readonly cipher: EmailOutboxCipher,
    private readonly delivery: EmailDeliveryPort,
  ) {}

  async dispatchBatch(now = new Date()): Promise<EmailOutboxBatchResult> {
    if (!this.delivery.isAvailable()) {
      return {
        status: 'UNAVAILABLE',
        claimed: 0,
        accepted: 0,
        retried: 0,
        deadLettered: 0,
      };
    }

    const workerId = randomUUID();
    const jobs = await this.store.claimDue(
      now,
      new Date(now.getTime() + LEASE_MS),
      workerId,
      BATCH_SIZE,
    );
    let accepted = 0;
    let retried = 0;
    let deadLettered = 0;
    for (const job of jobs) {
      const result = await this.process(job, now);
      if (result === 'ACCEPTED') accepted += 1;
      else if (result === 'RETRIED') retried += 1;
      else deadLettered += 1;
    }
    return {
      status: 'PROCESSED',
      claimed: jobs.length,
      accepted,
      retried,
      deadLettered,
    };
  }

  private async process(
    job: Awaited<ReturnType<EmailOutboxStore['claimDue']>>[number],
    now: Date,
  ): Promise<'ACCEPTED' | 'RETRIED' | 'DEAD_LETTERED'> {
    let message;
    try {
      message = this.cipher.open(job.id, job.kind, job.payload);
      if (message.expiresAt.getTime() <= now.getTime()) {
        await this.store.deadLetter(
          job.id,
          job.workerId,
          now,
          'PAYLOAD_INVALID',
        );
        return 'DEAD_LETTERED';
      }
    } catch {
      await this.store.deadLetter(
        job.id,
        job.workerId,
        now,
        'PAYLOAD_INVALID',
      );
      return 'DEAD_LETTERED';
    }

    try {
      const delivery = await this.delivery.send(message);
      if (delivery.status === 'ACCEPTED') {
        await this.store.markAccepted(job.id, job.workerId, now);
        return 'ACCEPTED';
      }
      if (delivery.status === 'PERMANENT_FAILURE') {
        await this.store.deadLetter(
          job.id,
          job.workerId,
          now,
          delivery.errorCode,
        );
        return 'DEAD_LETTERED';
      }
      const errorCode: LifecycleOutboxErrorCode =
        delivery.status === 'UNAVAILABLE'
          ? 'PROVIDER_UNAVAILABLE'
          : delivery.errorCode;
      return await this.retryOrDeadLetter(job, now, errorCode);
    } catch {
      return await this.retryOrDeadLetter(job, now, 'PROVIDER_RETRYABLE');
    }
  }

  private async retryOrDeadLetter(
    job: Awaited<ReturnType<EmailOutboxStore['claimDue']>>[number],
    now: Date,
    errorCode: LifecycleOutboxErrorCode,
  ): Promise<'RETRIED' | 'DEAD_LETTERED'> {
    if (job.attemptCount >= MAX_ATTEMPTS) {
      await this.store.deadLetter(
        job.id,
        job.workerId,
        now,
        errorCode === 'PROVIDER_UNAVAILABLE' ? 'ATTEMPT_LIMIT' : errorCode,
      );
      return 'DEAD_LETTERED';
    }
    const delay = Math.min(
      BASE_RETRY_DELAY_MS * 2 ** (job.attemptCount - 1),
      MAX_RETRY_DELAY_MS,
    );
    await this.store.scheduleRetry(
      job.id,
      job.workerId,
      now,
      new Date(now.getTime() + delay),
      errorCode,
    );
    return 'RETRIED';
  }
}
