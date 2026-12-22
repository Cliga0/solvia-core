import { DynamicModule, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { Environment } from '@solvia/shared';

import { createDatabaseOptions } from './database-options';

@Module({})
export class DatabaseModule {
  static register(environment: Environment): DynamicModule {
    const options = createDatabaseOptions(environment);

    if (!options) {
      return {
        module: DatabaseModule,
      };
    }

    return {
      module: DatabaseModule,
      imports: [TypeOrmModule.forRoot(options)],
      exports: [TypeOrmModule],
    };
  }
}
