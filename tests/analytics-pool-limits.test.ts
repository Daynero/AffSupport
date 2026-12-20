import { describe, expect, it } from 'vitest';
import { ANALYTICS_POOL_LIMITS } from '../scripts/analytics/db';

describe('analytics CLI connection pool', () => {
  it('holds one connection and lets it go quickly', () => {
    expect(ANALYTICS_POOL_LIMITS.max).toBe(1);
    expect(ANALYTICS_POOL_LIMITS.idleTimeoutMillis).toBeLessThanOrEqual(5000);
    // Parallel queries now wait for the one connection; the wait must outlast a few of them.
    expect(ANALYTICS_POOL_LIMITS.connectionTimeoutMillis).toBeGreaterThanOrEqual(60000);
  });
});
