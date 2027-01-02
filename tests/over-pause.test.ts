// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OVER_PAUSE_STEPS_MS, overPause } from '../apps/web/src/api/over-pause';
import { TeamApiError } from '../apps/web/src/api/team';
import { labelKey } from '../apps/web/src/studio/export/useMovieProgress';

const away = () => new TeamApiError('TEAM_TRANSPORT_UNAVAILABLE', true);

describe('overPause', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('reads again until the server is back', async () => {
    const read = vi.fn().mockRejectedValueOnce(away()).mockRejectedValueOnce(away());
    read.mockResolvedValue('here');
    const answer = overPause(read);
    await vi.advanceTimersByTimeAsync(3_000);
    await expect(answer).resolves.toBe('here');
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('tells the person after about forty seconds', async () => {
    const read = vi.fn().mockRejectedValue(away());
    const answer = expect(overPause(read)).rejects.toMatchObject({
      code: 'TEAM_TRANSPORT_UNAVAILABLE'
    });
    const whole = OVER_PAUSE_STEPS_MS.reduce((sum, ms) => sum + ms, 0);
    expect(whole).toBeGreaterThanOrEqual(35_000);
    expect(whole).toBeLessThanOrEqual(45_000);
    await vi.advanceTimersByTimeAsync(whole);
    await answer;
    expect(read).toHaveBeenCalledTimes(OVER_PAUSE_STEPS_MS.length + 1);
  });

  it('asks a refusal once', async () => {
    for (const code of ['PERMISSION_DENIED', 'STORAGE_UNAVAILABLE'] as const) {
      const read = vi.fn().mockRejectedValue(new TeamApiError(code, true));
      await expect(overPause(read)).rejects.toMatchObject({ code });
      expect(read).toHaveBeenCalledTimes(1);
    }
  });

  it('goes on through what its caller calls a pause', async () => {
    const read = vi.fn().mockRejectedValueOnce(new TeamApiError('IDEMPOTENCY_CONFLICT', true));
    read.mockResolvedValue('here');
    const answer = overPause(read, { pause: () => true });
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(answer).resolves.toBe('here');
  });

  it('stops waiting when the person stops', async () => {
    const stop = new AbortController();
    const read = vi.fn().mockRejectedValue(away());
    const answer = expect(overPause(read, { signal: stop.signal })).rejects.toThrow('stopped');
    await vi.advanceTimersByTimeAsync(500);
    stop.abort(new Error('stopped'));
    await answer;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(read).toHaveBeenCalledTimes(1);
  });
});

describe('the line of an export whose upload waits', () => {
  const line = (over: Partial<Parameters<typeof labelKey>[0]>) =>
    labelKey({
      stage: 'uploading',
      rendering: false,
      stopping: false,
      disconnected: false,
      ...over
    } as Parameters<typeof labelKey>[0]);
  it('says so while it uploads, and nowhere else', () => {
    expect(line({ waiting: true })).toBe('studioUploadWaits');
    expect(line({})).toBe('studioUpload');
    expect(line({ waiting: true, stage: 'finalizing' })).toBe('studioVerify');
    expect(line({ waiting: true, stopping: true })).toBe('studioStopping');
  });
});
