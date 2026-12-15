// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  GRANT_RENEW_MARGIN_MS,
  GRANT_RENEW_RETRY_MS,
  grantOf,
  renewDelay,
  withGrant
} from '../apps/web/src/inserts/grant';
import { useRenewedGrant } from '../apps/web/src/inserts/useRenewedGrant';
import { InsertsPreview } from '../apps/web/src/inserts/InsertsPreview';

/*
 * A montage left open past the ten minutes of a read grant (owner, 2026-12-15, after trips to
 * «Налаштування» and back): the preview went black and the thumbnails stayed empty, because
 * every address read at the opening carried a grant that had run out, and nothing renewed it.
 */

const URL_A = 'http://127.0.0.1:54321/functions/v1/space-storage/files/t/space/o/abc?g=OLD&dl=x';

describe('grant in an address', () => {
  it('reads and replaces only the grant', () => {
    expect(grantOf(URL_A)).toBe('OLD');
    const renewed = withGrant(URL_A, 'NEW');
    expect(grantOf(renewed)).toBe('NEW');
    expect(new URL(renewed).searchParams.get('dl')).toBe('x');
    expect(new URL(renewed).pathname).toBe(new URL(URL_A).pathname);
  });
  it('leaves an address without a grant, and a missing grant, alone', () => {
    const agent = 'http://127.0.0.1:43140/api/media/1';
    expect(withGrant(agent, 'NEW')).toBe(agent);
    expect(withGrant(URL_A, null)).toBe(URL_A);
    expect(grantOf(agent)).toBeNull();
  });
  it('renews before the grant runs out, never in a tight loop', () => {
    expect(renewDelay(1_000_000, 0)).toBe(1_000_000 - GRANT_RENEW_MARGIN_MS);
    expect(renewDelay(1_000, 0)).toBeGreaterThanOrEqual(5_000);
    expect(renewDelay(Number.NaN, 0)).toBe(GRANT_RENEW_RETRY_MS);
  });
});

describe('useRenewedGrant', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-15T12:00:00Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const at = (ms: number) => new Date(Date.now() + ms).toISOString();

  it('hands out a new grant before the old one runs out, and again before that one does', async () => {
    const reading = {};
    const renew = vi
      .fn()
      .mockResolvedValueOnce({ grant: 'G2', expiresAt: at(2 * 600_000) })
      .mockResolvedValueOnce({ grant: 'G3', expiresAt: at(3 * 600_000) });
    const { result } = renderHook(() =>
      useRenewedGrant({ reading, expiresAt: at(600_000), renew })
    );
    expect(result.current).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600_000 - GRANT_RENEW_MARGIN_MS + 1);
    });
    expect(renew).toHaveBeenCalledTimes(1);
    expect(result.current).toBe('G2');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600_000);
    });
    expect(renew).toHaveBeenCalledTimes(2);
    expect(result.current).toBe('G3');
  });

  it('tries again after a failed renewal, and forgets the grant of an earlier reading', async () => {
    let reading: object = {};
    const renew = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ grant: 'G2', expiresAt: at(2 * 600_000) });
    const { result, rerender } = renderHook(() =>
      useRenewedGrant({ reading, expiresAt: at(600_000), renew })
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600_000 - GRANT_RENEW_MARGIN_MS + 1);
    });
    expect(result.current).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(GRANT_RENEW_RETRY_MS);
    });
    expect(result.current).toBe('G2');
    reading = {};
    rerender();
    expect(result.current).toBeNull();
  });

  it('renews at once when the window comes back after the grant had run out', async () => {
    const reading = {};
    const renew = vi.fn().mockResolvedValue({ grant: 'G2', expiresAt: at(2 * 600_000) });
    const { result } = renderHook(() =>
      useRenewedGrant({ reading, expiresAt: at(600_000), renew })
    );
    vi.setSystemTime(Date.now() + 15 * 60_000);
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await Promise.resolve();
    });
    expect(renew).toHaveBeenCalledTimes(1);
    expect(result.current).toBe('G2');
  });
});

describe('the preview when the voiceover address is renewed', () => {
  const frames: FrameRequestCallback[] = [];
  beforeEach(() => {
    frames.length = 0;
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => {
      frames.push(callback);
      return frames.length;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => undefined);
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('keeps the clock where it was instead of rewinding to 0 while the new address loads', () => {
    const onTime = vi.fn();
    const props = {
      frame: { mainMs: 100_000 },
      width: 1080,
      height: 1920,
      placements: [],
      hook: null,
      music: null,
      clipUrl: () => null,
      clipFor: () => null,
      cues: [],
      captionStyle: 'none',
      captionLayout: { y: 0.5, scale: 1 },
      voiceVolume: 1,
      musicVolume: 1,
      insertsMuted: false,
      playheadMs: 30_000,
      playing: true,
      onTime,
      onEnded: vi.fn(),
      label: 'preview'
    } as unknown as React.ComponentProps<typeof InsertsPreview>;
    const { container, rerender } = render(<InsertsPreview {...props} mainUrl={URL_A} />);
    const voice = container.querySelector('video') as HTMLVideoElement;
    let ready = 4;
    let time = 30;
    Object.defineProperty(voice, 'readyState', { get: () => ready });
    Object.defineProperty(voice, 'currentTime', { get: () => time, set: value => (time = value) });
    // The grant was renewed: the address changes, and the element starts over, empty, at 0.
    rerender(<InsertsPreview {...props} mainUrl={withGrant(URL_A, 'NEW')} />);
    ready = 0;
    time = 0;
    onTime.mockClear();
    for (let at = 1000; at <= 1400; at += 100) {
      const next = frames.splice(0);
      act(() => next.forEach(frame => frame(at)));
    }
    expect(onTime).toHaveBeenCalled();
    for (const [ms] of onTime.mock.calls) expect(ms).toBeGreaterThanOrEqual(30_000);
  });
});
