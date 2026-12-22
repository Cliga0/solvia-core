import { Query, Resolver } from '@nestjs/graphql';

import { HealthService } from '@solvia/core';

import { HealthResult } from './health-result.object';

@Resolver(() => HealthResult)
export class HealthResolver {
  constructor(private readonly healthService: HealthService) {}

  @Query(() => HealthResult, { name: 'health' })
  health(): HealthResult {
    return this.healthService.check();
  }
}
