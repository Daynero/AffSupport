// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REINSERT_PROMPT_VERSION, type FoundInserts } from '@video-compressor/shared';
import {
  forgetFound,
  forgetPaid,
  FOUND_MEMORY_MAX,
  FOUND_MEMORY_MAX_CHARS,
  foundKnown,
  PAID_MEMORY_MAX,
  recalledFound,
  rememberFound,
  rememberPaid,
  resetFoundMemory
} from '../apps/web/src/inserts/reinsert/foundMemory';
import { setPrivateCacheScope } from '../apps/web/src/team/private-cache-scope';

/*
 * What the search of a finished video found, kept on this device (088): the same person asking
 * again about the same content is answered from here; anyone else, any other content and any
 * other prompt are not.
 */

const KEY = 'soty.reinsert.found.v1';
const TEAM = 'space';
const ME = '88000000-0000-4000-8000-0000000000a1';
const OTHER = '88000000-0000-4000-8000-0000000000b2';

const FOUND: FoundInserts = {
  version: 2,
  grid: { fps: 30, frames: 1800, width: 1080, height: 1920 },
  slots: [
    { start: 30, end: 120 },
    { start: 300, end: 420 }
  ],
  captions: null,
  carry: 'none',
  doubtful: [1]
};

const stored = (): Record<string, unknown>[] =>
  JSON.parse(localStorage.getItem(KEY) ?? '[]') as Record<string, unknown>[];

beforeEach(() => {
  localStorage.clear();
  resetFoundMemory();
  setPrivateCacheScope(ME, 'owner');
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  setPrivateCacheScope(null, 'owner');
  localStorage.clear();
  resetFoundMemory();
});

describe('the memory of a search', () => {
  it('gives back what was kept for the same content, also after the page is read again', () => {
    expect(recalledFound(TEAM, 'video', 'c1')).toBeNull();
    expect(foundKnown(TEAM, 'video')).toBe(false);
    rememberFound(TEAM, 'video', 'c1', FOUND);
    expect(recalledFound(TEAM, 'video', 'c1')).toEqual(FOUND);
    expect(foundKnown(TEAM, 'video')).toBe(true);
    // A new page: nothing in memory, the storage tells.
    resetFoundMemory();
    expect(recalledFound(TEAM, 'video', 'c1')).toEqual(FOUND);
  });

  it('answers nothing for another content, but still knows the video until it is forgotten', () => {
    rememberFound(TEAM, 'video', 'c1', FOUND);
    expect(recalledFound(TEAM, 'video', 'c2')).toBeNull();
    expect(foundKnown(TEAM, 'video')).toBe(true);
    forgetFound(TEAM, 'video');
    expect(foundKnown(TEAM, 'video')).toBe(false);
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('keeps one search of a video: a new content takes the place of the old', () => {
    rememberFound(TEAM, 'video', 'c1', FOUND);
    rememberFound(TEAM, 'video', 'c2', { ...FOUND, doubtful: [] });
    expect(recalledFound(TEAM, 'video', 'c1')).toBeNull();
    expect(recalledFound(TEAM, 'video', 'c2')?.doubtful).toEqual([]);
    expect(stored()).toHaveLength(1);
  });

  it('is of the person and of the space: another person or space sees nothing', () => {
    rememberFound(TEAM, 'video', 'c1', FOUND);
    expect(recalledFound('another-space', 'video', 'c1')).toBeNull();
    expect(foundKnown('another-space', 'video')).toBe(false);
    setPrivateCacheScope(OTHER, 'owner');
    expect(recalledFound(TEAM, 'video', 'c1')).toBeNull();
    expect(foundKnown(TEAM, 'video')).toBe(false);
    // Forgetting by another person leaves mine.
    forgetFound(TEAM, 'video');
    setPrivateCacheScope(ME, 'owner');
    expect(recalledFound(TEAM, 'video', 'c1')).toEqual(FOUND);
  });

  it('writes nothing, and knows nothing, without a person signed in', () => {
    setPrivateCacheScope(null, 'owner');
    rememberFound(TEAM, 'video', 'c1', FOUND);
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(recalledFound(TEAM, 'video', 'c1')).toBeNull();
    expect(foundKnown(TEAM, 'video')).toBe(false);
  });

  it('keeps the most recent videos only: the one asked about longest ago goes first', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    for (let at = 0; at <= FOUND_MEMORY_MAX; at += 1) {
      vi.setSystemTime(1_766_000_000_000 + at * 1_000);
      rememberFound(TEAM, `video-${at}`, 'c1', FOUND);
    }
    expect(stored()).toHaveLength(FOUND_MEMORY_MAX);
    expect(foundKnown(TEAM, 'video-0')).toBe(false);
    expect(foundKnown(TEAM, 'video-1')).toBe(true);
    expect(foundKnown(TEAM, `video-${FOUND_MEMORY_MAX}`)).toBe(true);
  });

  it('ignores an entry made for another prompt, and a storage that is not ours', () => {
    const entry = (prompt: number, video: string) => ({
      actor: ME,
      team: TEAM,
      video,
      content: 'c1',
      prompt,
      at: 1,
      found: FOUND
    });
    localStorage.setItem(
      KEY,
      JSON.stringify([
        entry(REINSERT_PROMPT_VERSION - 1, 'old'),
        entry(REINSERT_PROMPT_VERSION, 'now')
      ])
    );
    resetFoundMemory();
    expect(foundKnown(TEAM, 'old')).toBe(false);
    expect(recalledFound(TEAM, 'old', 'c1')).toBeNull();
    expect(recalledFound(TEAM, 'now', 'c1')).toEqual(FOUND);

    for (const junk of ['{not json', '{"a":1}', '[1,"x",null,{"actor":1}]']) {
      localStorage.setItem(KEY, junk);
      resetFoundMemory();
      expect(foundKnown(TEAM, 'now')).toBe(false);
      // The memory still works on top of rubbish.
      rememberFound(TEAM, 'video', 'c1', FOUND);
      expect(recalledFound(TEAM, 'video', 'c1')).toEqual(FOUND);
      localStorage.clear();
      resetFoundMemory();
    }
  });

  it('is known of its own content: not of another, and not of one that cannot be told', () => {
    rememberFound(TEAM, 'found', 'c1', FOUND);
    rememberPaid(TEAM, 'paid', 'c1');
    for (const id of ['found', 'paid']) {
      expect(foundKnown(TEAM, id, 'c1')).toBe(true);
      expect(foundKnown(TEAM, id, 'c2')).toBe(false);
      expect(foundKnown(TEAM, id, null)).toBe(false);
      expect(foundKnown(TEAM, id)).toBe(true);
    }
  });

  it('ignores an entry whose places do not read', () => {
    localStorage.setItem(
      KEY,
      JSON.stringify([
        {
          actor: ME,
          team: TEAM,
          video: 'video',
          content: 'c1',
          prompt: REINSERT_PROMPT_VERSION,
          at: 1,
          found: { version: 2, slots: 'none' }
        }
      ])
    );
    resetFoundMemory();
    expect(foundKnown(TEAM, 'video')).toBe(false);
  });

  it('does not keep a search that is too long, and drops what it replaces', () => {
    const slots = Array.from({ length: Math.ceil(FOUND_MEMORY_MAX_CHARS / 20) }, (_, at) => ({
      start: at * 10,
      end: at * 10 + 5
    }));
    const big = { ...FOUND, slots, grid: { ...FOUND.grid, frames: slots.length * 10 + 10 } };
    expect(JSON.stringify(big).length).toBeGreaterThan(FOUND_MEMORY_MAX_CHARS);
    rememberFound(TEAM, 'video', 'c1', FOUND);
    rememberFound(TEAM, 'video', 'c2', big);
    // Nothing of the old content is left to say the price is gone.
    expect(foundKnown(TEAM, 'video')).toBe(false);
    rememberFound(TEAM, 'other', 'c1', big);
    expect(foundKnown(TEAM, 'other')).toBe(false);
  });
});

describe('the memory of a paid answer', () => {
  it('a search that was paid for and did not end shows no price, also after a reload', () => {
    rememberPaid(TEAM, 'video', 'c1');
    expect(foundKnown(TEAM, 'video')).toBe(true);
    // What was found is not known: the video is read again.
    expect(recalledFound(TEAM, 'video', 'c1')).toBeNull();
    resetFoundMemory();
    expect(foundKnown(TEAM, 'video')).toBe(true);
    expect(foundKnown(TEAM, 'another')).toBe(false);
    setPrivateCacheScope(OTHER, 'owner');
    expect(foundKnown(TEAM, 'video')).toBe(false);
  });

  it('is dropped for another content, and stays for the one it is of', () => {
    rememberPaid(TEAM, 'video', 'c1');
    forgetPaid(TEAM, 'video', 'c1');
    expect(foundKnown(TEAM, 'video')).toBe(true);
    forgetPaid(TEAM, 'video', 'c2');
    expect(foundKnown(TEAM, 'video')).toBe(false);
    rememberPaid(TEAM, 'video', 'c1');
    forgetPaid(TEAM, 'video');
    expect(foundKnown(TEAM, 'video')).toBe(false);
  });

  it('keeps so many and no more, the oldest goes first', () => {
    for (let at = 0; at <= PAID_MEMORY_MAX; at += 1) rememberPaid(TEAM, `video-${at}`, 'c1');
    expect(foundKnown(TEAM, 'video-0')).toBe(false);
    expect(foundKnown(TEAM, 'video-1')).toBe(true);
    expect(foundKnown(TEAM, `video-${PAID_MEMORY_MAX}`)).toBe(true);
  });
});
