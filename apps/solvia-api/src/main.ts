import 'reflect-metadata';

import {
  ConsoleLogger,
  INestApplication,
  VersioningType,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { config as loadDotEnv } from 'dotenv';

import { parseEnvironment, Environment } from '@solvia/shared';

import { AppModule } from './app.module';

export async function createApplication(
  environment: Environment = parseEnvironment(process.env),
): Promise<INestApplication> {
  const app = await NestFactory.create(AppModule.register(environment), {
    bufferLogs: true,
    logger: new ConsoleLogger({
      logLevels: [environment.LOG_LEVEL],
    }),
  });

  app.enableVersioning({
    type: VersioningType.URI,
    defaultVersion: '1',
  });
  app.enableShutdownHooks();

  return app;
}

export async function bootstrap(): Promise<INestApplication> {
  loadDotEnv();

  const environment = parseEnvironment(process.env);
  const app = await createApplication(environment);

  await app.listen(environment.PORT);

  return app;
}

if (require.main === module) {
  void bootstrap().catch((error: unknown) => {
    const logger = new ConsoleLogger('Bootstrap');
    const message = error instanceof Error ? error.message : String(error);

    logger.error(message);
    process.exitCode = 1;
  });
}
