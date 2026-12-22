import { Queue } from 'bullmq';
import Redis from 'ioredis';

import { Environment } from '@solvia/shared';

export type RedisConnection = Redis;

export function createRedisConnection(
  environment: Environment,
  onError: (error: Error) => void = (error) => {
    process.stderr.write('Redis connection error: ' + error.message + '\n');
  },
): RedisConnection {
  if (!environment.REDIS_ENABLED || !environment.REDIS_URL) {
    throw new Error(
      'Redis is disabled; set REDIS_ENABLED=true and REDIS_URL to enable it.',
    );
  }

  const connection = new Redis(environment.REDIS_URL, {
    lazyConnect: true,
    maxRetriesPerRequest: null,
  });

  connection.on('error', onError);

  return connection;
}

export function createQueue(name: string, environment: Environment): Queue {
  const connection = createRedisConnection(environment);
  const queue = new Queue(name, { connection });

  queue.on('error', (error) => {
    process.stderr.write('BullMQ queue error: ' + error.message + '\n');
  });

  return queue;
}
