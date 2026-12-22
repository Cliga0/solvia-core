import {
  EmailDeliveryPort,
  LifecycleEmailMessage,
} from '@solvia/identity-access';

/** Explicit composition fallback; requests are never reported as delivered. */
export class UnavailableEmailDeliveryAdapter implements EmailDeliveryPort {
  isAvailable(): boolean {
    return false;
  }

  async send(_message: LifecycleEmailMessage) {
    return { status: 'UNAVAILABLE' as const };
  }
}
