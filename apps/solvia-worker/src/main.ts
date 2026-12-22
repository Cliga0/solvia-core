import 'reflect-metadata';

import { ConsoleLogger, INestApplicationContext } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { config as loadDotEnv } from 'dotenv';

import { parseEnvironment } from '@solvia/shared';

import { WorkerModule } from './worker.module';

export async function bootstrapWorker(): Promise<INestApplicationContext> {
  loadDotEnv();

  const environment = parseEnvironment(process.env);
  const app = await NestFactory.createApplicationContext(
    WorkerModule.register(environment),
    {
      logger: new ConsoleLogger({
        logLevels: [environment.LOG_LEVEL],
      }),
    },
  );

  app.enableShutdownHooks();

  new ConsoleLogger('Worker').log('Worker started.');

  return app;
}

if (require.main === module) {
  void bootstrapWorker().catch((error: unknown) => {
    const logger = new ConsoleLogger('WorkerBootstrap');
    const message = error instanceof Error ? error.message : String(error);

    logger.error(message);
    process.exitCode = 1;
  });
}
