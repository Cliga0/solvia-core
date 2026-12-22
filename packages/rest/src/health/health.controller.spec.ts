import { HealthStatus } from '@solvia/core';

import { HealthController } from './health.controller';

describe('HealthController', () => {
  it('returns the result from the shared health service', () => {
    const expected: HealthStatus = {
      status: 'ok',
      service: 'solvia-core',
      timestamp: '2026-01-01T00:00:00.000Z',
    };
    const healthService = {
      check: jest.fn().mockReturnValue(expected),
    };
    const controller = new HealthController(healthService as never);

    expect(controller.health()).toBe(expected);
    expect(healthService.check).toHaveBeenCalledTimes(1);
  });
});
