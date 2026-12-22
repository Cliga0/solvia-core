import { TypeOrmModuleOptions } from '@nestjs/typeorm';

import { Environment } from '@solvia/shared';

export function createDatabaseOptions(
  environment: Environment,
): TypeOrmModuleOptions | undefined {
  if (!environment.DATABASE_ENABLED) {
    return undefined;
  }

  return {
    type: 'postgres',
    url: environment.DATABASE_URL,
    autoLoadEntities: true,
    synchronize: false,
    migrationsRun: false,
    migrationsTableName: 'solvia_migrations',
    migrations: [__dirname + '/migrations/*{.js,.ts}'],
  };
}
