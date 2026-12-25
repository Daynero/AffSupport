// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { cancelUntilHeard } from '../apps/web/src/team/explorer/cancel-until-heard';
import { TeamApiError } from '../apps/web/src/api/team';

describe('telling the space a failed run is over (production 2026-11-26)', () => {
  it('keeps sending while the network is down, then stops', async () => {
    const send = vi
      .fn()
      .mockRejectedValueOnce(new TeamApiError('TEAM_TRANSPORT_UNAVAILABLE', true))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce({});
    const wait = vi.fn(() => Promise.resolve());
    await cancelUntilHeard(send, [1, 1, 1, 1], wait);
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(3));
    // Heard on the third send: the fourth delay is never taken.
    expect(wait).toHaveBeenCalledTimes(2);
  });

  it('takes a final refusal as heard', async () => {
    const send = vi.fn().mockRejectedValue(new TeamApiError('PERMISSION_DENIED', false));
    const wait = vi.fn(() => Promise.resolve());
    await cancelUntilHeard(send, [1, 1], wait);
    expect(send).toHaveBeenCalledTimes(1);
    expect(wait).not.toHaveBeenCalled();
  });

  it('gives up after its budget', async () => {
    const send = vi.fn().mockRejectedValue(new TeamApiError('TEAM_TRANSPORT_UNAVAILABLE', true));
    const wait = vi.fn(() => Promise.resolve());
    await cancelUntilHeard(send, [1, 1], wait);
    await vi.waitFor(() => expect(wait).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(3));
  });
});
