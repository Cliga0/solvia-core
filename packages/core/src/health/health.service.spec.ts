import { HealthService } from './health.service';

describe('HealthService', () => {
  it('returns a healthy status and an ISO timestamp', () => {
    const result = new HealthService().check();

    expect(result.status).toBe('ok');
    expect(result.service).toBe('solvia-core');
    expect(Number.isNaN(Date.parse(result.timestamp))).toBe(false);
  });
});
