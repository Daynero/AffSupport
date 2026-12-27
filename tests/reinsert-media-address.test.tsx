// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { spaceStorageApi } from '../apps/web/src/api/space-storage';
import { TeamApiError, teamApi } from '../apps/web/src/api/team';
import {
  READ_AGAIN_MAX_MS,
  READ_AGAIN_MS,
  useMediaAddress
} from '../apps/web/src/team/catalog-updater/reinsert/useMediaAddress';

const TEAM = 'team-1';
const FILE = 'file-1';

type Read = ReturnType<typeof spaceStorageApi.readMaterials>;

/** The storage answers the reads in this order; past the list it answers. */
function storageSays(answers: Array<'ok' | Error>) {
  let asked = 0;
  const read = vi.spyOn(spaceStorageApi, 'readMaterials').mockImplementation((): Read => {
    const answer = answers[asked] ?? 'ok';
    asked += 1;
    return answer === 'ok' ? Promise.resolve([]) : Promise.reject(answer);
  });
  vi.spyOn(teamApi, 'previewMaterial').mockImplementation(async (_team, id) => ({
    kind: 'media',
    rangeUrl: `https://files.test/${id}.mp4`,
    mimeType: 'video/mp4',
    expiresAt: new Date(Date.now() + 600_000).toISOString()
  }));
  return read;
}

/** Lets the promises of one read settle, then the clock run for `ms`. */
async function pass(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the address of a file for a player of the «Replace inserts» window', () => {
  it('asks again when the storage did not answer, and the player gets its file', async () => {
    // 2026-12-21: one 546 of a busy edge left the «was» side of a swap on its spinner for good.
    const read = storageSays([new Error('546'), new TeamApiError('STORAGE_UNAVAILABLE', true)]);
    const view = renderHook(() => useMediaAddress(TEAM, FILE));
    await pass(0);
    expect(read).toHaveBeenCalledTimes(1);
    expect(view.result.current.src).toBeNull();

    await pass(READ_AGAIN_MS);
    expect(read).toHaveBeenCalledTimes(2);
    expect(view.result.current.src).toBeNull();

    // The second pause is twice the first.
    await pass(READ_AGAIN_MS);
    expect(read).toHaveBeenCalledTimes(2);
    await pass(READ_AGAIN_MS);
    expect(read).toHaveBeenCalledTimes(3);
    expect(view.result.current).toMatchObject({
      src: `https://files.test/${FILE}.mp4`,
      missing: false
    });

    // And it asks no more once it has the address.
    await pass(READ_AGAIN_MAX_MS * 2);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('never waits longer than the longest pause between two tries', async () => {
    const read = storageSays(Array.from({ length: 40 }, () => new Error('503')));
    renderHook(() => useMediaAddress(TEAM, FILE));
    await pass(0);
    // Past the doubling: 1.5, 3, 6, 12 s, then the longest pause every time.
    await pass(READ_AGAIN_MS * 15);
    const before = read.mock.calls.length;
    await pass(READ_AGAIN_MAX_MS * 3);
    expect(read.mock.calls.length - before).toBe(3);
  });

  it('says the file is gone and does not ask again', async () => {
    const read = storageSays([new TeamApiError('NOT_FOUND', false)]);
    const view = renderHook(() => useMediaAddress(TEAM, FILE));
    await pass(0);
    expect(view.result.current).toMatchObject({ src: null, missing: true });
    await pass(READ_AGAIN_MAX_MS * 2);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('does not ask again after a refusal', async () => {
    const read = storageSays([new TeamApiError('NOT_A_MEMBER', false)]);
    const view = renderHook(() => useMediaAddress(TEAM, FILE));
    await pass(0);
    await pass(READ_AGAIN_MAX_MS * 2);
    expect(read).toHaveBeenCalledTimes(1);
    expect(view.result.current).toMatchObject({ src: null, missing: false });
  });

  it('stops asking when the player is closed', async () => {
    const read = storageSays(Array.from({ length: 10 }, () => new Error('503')));
    const view = renderHook(() => useMediaAddress(TEAM, FILE));
    await pass(0);
    view.unmount();
    await pass(READ_AGAIN_MAX_MS * 3);
    expect(read).toHaveBeenCalledTimes(1);
  });
});
