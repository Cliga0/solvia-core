import { Controller, Get, VERSION_NEUTRAL } from '@nestjs/common';

import { HealthService } from '@solvia/core';

@Controller({
  path: 'health',
  version: [VERSION_NEUTRAL, '1'],
})
export class HealthController {
  constructor(private readonly healthService: HealthService) {}

  @Get()
  health() {
    return this.healthService.check();
  }
}
