import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  state: vi.fn(),
  mark: vi.fn(),
  setEnabled: vi.fn()
}));

vi.mock('../apps/web/src/api/knowledge', () => ({ readKnowledgeState: api.state }));
vi.mock('../apps/web/src/api/knowledge-writes', () => ({
  knowledgeWrites: { mark: api.mark, setEnabled: api.setEnabled }
}));

import {
  anyPinToShow,
  ensureKnowledgeLoaded,
  guideMarkState,
  knowledgeSnapshot,
  resetKnowledgeStore
} from '../apps/web/src/knowledge/knowledge-store';
import {
  isNewVideo,
  markKnowledge,
  setKnowledgeGuidesEnabled,
  watchedToEnd
} from '../apps/web/src/knowledge/knowledge-marks';
import { rawHasPin } from '../apps/web/src/knowledge/knowledge-read';

const STATE = {
  enabled: true,
  videos: [
    { place: 'explorer', youtubeId: 'M7lc1UVf-VE', durationSeconds: 60, version: 2 },
    { place: 'launches', youtubeId: 'aaaaaaaaaaa', durationSeconds: 45, version: 1 }
  ],
  progress: [
    // An old version was watched: the new one is new again.
    {
      place: 'explorer',
      videoVersion: 1,
      opened: true,
      completed: true,
      dismissed: true
    },
    { place: 'launches', videoVersion: 1, opened: true, completed: false, dismissed: false }
  ]
};

/** Runs the read the store scheduled for "after the first frame, when idle". */
async function flushIdle() {
  await vi.runAllTimersAsync();
}

beforeEach(() => {
  vi.useFakeTimers();
  // jsdom-free: no rAF or rIC, so the store falls back to a zero timer.
  vi.stubGlobal('requestAnimationFrame', undefined);
  vi.stubGlobal('requestIdleCallback', undefined);
  api.state.mockReset().mockResolvedValue(structuredClone(STATE));
  api.mark.mockReset().mockResolvedValue(undefined);
  api.setEnabled.mockReset().mockResolvedValue(undefined);
  resetKnowledgeStore();
});

afterEach(() => {
  resetKnowledgeStore();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('knowledge store', () => {
  it('reads the state once per person, in idle time, and never again', async () => {
    ensureKnowledgeLoaded('user-1');
    expect(api.state).not.toHaveBeenCalled();
    expect(guideMarkState(knowledgeSnapshot(), 'explorer')).toBeNull();
    await flushIdle();
    ensureKnowledgeLoaded('user-1');
    ensureKnowledgeLoaded('user-1', { immediate: true });
    await flushIdle();
    expect(api.state).toHaveBeenCalledTimes(1);
    expect(knowledgeSnapshot().status).toBe('ready');
  });

  it('reads at once when asked to, without a second read later', async () => {
    ensureKnowledgeLoaded('user-1');
    ensureKnowledgeLoaded('user-1', { immediate: true });
    await flushIdle();
    expect(api.state).toHaveBeenCalledTimes(1);
  });

  it('draws new, seen and hidden from the versions', async () => {
    ensureKnowledgeLoaded('user-1');
    await flushIdle();
    const state = knowledgeSnapshot();
    expect(guideMarkState(state, 'explorer')).toBe('new');
    expect(guideMarkState(state, 'launches')).toBe('seen');
    expect(guideMarkState(state, 'tasks')).toBe('hidden');
    expect(isNewVideo(state, 'explorer')).toBe(true);
    expect(anyPinToShow(state)).toBe(true);
  });

  it('marks optimistically and tells the database after', async () => {
    ensureKnowledgeLoaded('user-1');
    await flushIdle();
    markKnowledge('explorer', 'opened');
    expect(guideMarkState(knowledgeSnapshot(), 'explorer')).toBe('seen');
    expect(api.mark).toHaveBeenCalledWith('explorer', 2, 'opened');

    markKnowledge('explorer', 'completed');
    expect(guideMarkState(knowledgeSnapshot(), 'explorer')).toBe('hidden');
    expect(watchedToEnd(knowledgeSnapshot(), 'explorer')).toBe(true);

    // «Більше не показувати» unticked after watching: the pin is back, quiet.
    markKnowledge('explorer', 'restored');
    expect(guideMarkState(knowledgeSnapshot(), 'explorer')).toBe('seen');

    // A mark that changes nothing is not sent.
    api.mark.mockClear();
    markKnowledge('explorer', 'opened');
    expect(api.mark).not.toHaveBeenCalled();
  });

  it('draws no pin anywhere while the switch is off', async () => {
    api.state.mockResolvedValue({ ...structuredClone(STATE), enabled: false });
    ensureKnowledgeLoaded('user-1');
    await flushIdle();
    const state = knowledgeSnapshot();
    expect(guideMarkState(state, 'explorer')).toBe('hidden');
    expect(guideMarkState(state, 'launches')).toBe('hidden');
    expect(anyPinToShow(state)).toBe(false);
  });

  it('turns the switch optimistically and puts it back on a refusal', async () => {
    ensureKnowledgeLoaded('user-1');
    await flushIdle();
    const turning = setKnowledgeGuidesEnabled(false);
    expect(knowledgeSnapshot().enabled).toBe(false);
    await turning;
    expect(api.setEnabled).toHaveBeenCalledWith(false);

    api.setEnabled.mockRejectedValueOnce(new Error('nope'));
    await expect(setKnowledgeGuidesEnabled(true)).rejects.toThrow('nope');
    expect(knowledgeSnapshot().enabled).toBe(false);
  });

  it('forgets everything on sign-out, and the next person reads their own', async () => {
    ensureKnowledgeLoaded('user-1');
    await flushIdle();
    ensureKnowledgeLoaded(null);
    expect(knowledgeSnapshot().status).toBe('idle');
    expect(knowledgeSnapshot().videos.size).toBe(0);
    ensureKnowledgeLoaded('user-2');
    await flushIdle();
    expect(api.state).toHaveBeenCalledTimes(2);
    expect(knowledgeSnapshot().userId).toBe('user-2');
  });

  it('draws nothing when the read fails, and does not retry', async () => {
    api.state.mockRejectedValue(new Error('offline'));
    ensureKnowledgeLoaded('user-1');
    await flushIdle();
    expect(knowledgeSnapshot().status).toBe('error');
    expect(guideMarkState(knowledgeSnapshot(), 'explorer')).toBeNull();
    ensureKnowledgeLoaded('user-1');
    await flushIdle();
    expect(api.state).toHaveBeenCalledTimes(1);
  });
});

describe('the first screens\u2019 check on the raw read (knowledge-read.ts)', () => {
  const video = { place: 'catalogs', youtube_id: 'M7lc1UVf-VE', duration_seconds: 60, version: 2 };
  it('fetches the guide only when a pin will be drawn', () => {
    expect(rawHasPin(null)).toBe(false);
    expect(rawHasPin({ enabled: true, videos: [], progress: [] })).toBe(false);
    expect(rawHasPin({ enabled: false, videos: [video], progress: [] })).toBe(false);
    expect(rawHasPin({ enabled: true, videos: [video], progress: [] })).toBe(true);
    const dismissed = { place: 'catalogs', video_version: 2, dismissed: true };
    expect(rawHasPin({ enabled: true, videos: [video], progress: [dismissed] })).toBe(false);
    // A new version of the video brings the pin back.
    expect(
      rawHasPin({ enabled: true, videos: [video], progress: [{ ...dismissed, video_version: 1 }] })
    ).toBe(true);
  });
});
