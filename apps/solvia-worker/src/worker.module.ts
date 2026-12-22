import {
  DynamicModule,
  Inject,
  Injectable,
  Module,
  OnApplicationShutdown,
  OnApplicationBootstrap,
  Provider,
} from '@nestjs/common';

import { createRedisConnection, RedisConnection } from '@solvia/infrastructure';
import {
  AuthenticationPersistenceModule,
  DatabaseModule,
  EMAIL_OUTBOX_STORE,
} from '@solvia/database';
import {
  AesGcmEmailOutboxCipher,
  EMAIL_DELIVERY_PORT,
  EMAIL_OUTBOX_CIPHER,
  EmailDeliveryPort,
  EmailOutboxCipher,
  EmailOutboxDispatcher,
  EmailOutboxStore,
} from '@solvia/identity-access';
import { Environment } from '@solvia/shared';

import { HttpEmailDeliveryAdapter } from './email/http-email-delivery.adapter';

const REDIS_CONNECTION = 'SOLVIA_REDIS_CONNECTION';

@Injectable()
class LifecycleEmailOutboxWorker
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private timer: NodeJS.Timeout | undefined;
  private running = false;
  private stopping = false;
  private unavailableReported = false;
  private readonly logger = new ConsoleLogger('EmailOutboxWorker');

  constructor(private readonly dispatcher: EmailOutboxDispatcher) {}

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => void this.tick(), 1_000);
    void this.tick();
  }

  async onApplicationShutdown(): Promise<void> {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    while (this.running) {
      await new Promise<void>((resolve) => setTimeout(resolve, 25));
    }
  }

  private async tick(): Promise<void> {
    if (this.running || this.stopping) return;
    this.running = true;
    try {
      const result = await this.dispatcher.dispatchBatch();
      if (result.status === 'UNAVAILABLE') {
        if (!this.unavailableReported) {
          this.logger.warn(
            'Email provider is unavailable; durable messages remain queued',
          );
          this.unavailableReported = true;
        }
        return;
      }
      this.unavailableReported = false;
      if (result.claimed > 0) {
        this.logger.log(
          `Email outbox batch: claimed=${result.claimed}, accepted=${result.accepted}, retried=${result.retried}, deadLettered=${result.deadLettered}`,
        );
      }
    } catch {
      this.logger.error('Email outbox batch failed; the lease will recover it');
    } finally {
      this.running = false;
    }
  }
}

@Injectable()
class RedisConnectionLifecycle implements OnApplicationShutdown {
  constructor(
    @Inject(REDIS_CONNECTION)
    private readonly connection: RedisConnection,
  ) {}

  async onApplicationShutdown(): Promise<void> {
    if (this.connection.status !== 'end') {
      await this.connection.quit();
    }
  }
}

@Module({})
export class WorkerModule {
  static register(environment: Environment): DynamicModule {
    const providers: Provider[] = [];
    const imports: DynamicModule['imports'] = [];

    if (environment.AUTHENTICATION_ENABLED) {
      imports.push(
        DatabaseModule.register(environment),
        AuthenticationPersistenceModule,
      );
      providers.push(
        {
          provide: EMAIL_OUTBOX_CIPHER,
          useFactory: () => {
            const keyRing = environment.AUTHENTICATION_OUTBOX_ENCRYPTION_KEYS;
            const activeKeyId = environment.AUTHENTICATION_OUTBOX_ACTIVE_KEY_ID;
            if (!keyRing || !activeKeyId) {
              throw new Error('Email outbox encryption configuration is required');
            }
            return AesGcmEmailOutboxCipher.fromConfiguration(keyRing, activeKeyId);
          },
        },
        {
          provide: EMAIL_DELIVERY_PORT,
          useFactory: (): EmailDeliveryPort => {
            const endpoint = environment.AUTHENTICATION_EMAIL_PROVIDER_ENDPOINT;
            const apiKey = environment.AUTHENTICATION_EMAIL_PROVIDER_API_KEY;
            const fromAddress = environment.AUTHENTICATION_EMAIL_FROM_ADDRESS;
            const publicAppUrl = environment.AUTHENTICATION_PUBLIC_APP_URL;
            if (!endpoint && !apiKey && !fromAddress && !publicAppUrl) {
              return new HttpEmailDeliveryAdapter();
            }
            if (!endpoint || !apiKey || !fromAddress || !publicAppUrl) {
              throw new Error('Email provider configuration is incomplete');
            }
            return new HttpEmailDeliveryAdapter({
              endpoint,
              apiKey,
              fromAddress,
              publicAppUrl,
            });
          },
        },
        {
          provide: EmailOutboxDispatcher,
          useFactory: (
            store: EmailOutboxStore,
            cipher: EmailOutboxCipher,
            delivery: EmailDeliveryPort,
          ) => new EmailOutboxDispatcher(store, cipher, delivery),
          inject: [EMAIL_OUTBOX_STORE, EMAIL_OUTBOX_CIPHER, EMAIL_DELIVERY_PORT],
        },
        LifecycleEmailOutboxWorker,
      );
    }

    if (environment.REDIS_ENABLED) {
      providers.push(
        {
          provide: REDIS_CONNECTION,
          useFactory: async () => {
            const connection = createRedisConnection(environment);

            await connection.connect();

            return connection;
          },
        },
        RedisConnectionLifecycle,
      );
    }

    return {
      module: WorkerModule,
      imports,
      providers,
    };
  }
}
