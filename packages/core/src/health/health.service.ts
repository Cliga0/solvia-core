import { HealthStatus } from './health-status';

export class HealthService {
  check(): HealthStatus {
    return {
      status: 'ok',
      service: 'solvia-core',
      timestamp: new Date().toISOString(),
    };
  }
}
