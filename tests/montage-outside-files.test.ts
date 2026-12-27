import { describe, expect, it, vi } from 'vitest';
import type { InsertClip, InsertPlacement } from '@video-compressor/shared';
import {
  edited,
  historyOf,
  layFiles,
  rewritten,
  undone,
  withClipKey,
  withClipReturned,
  type MontageContext
} from '../apps/web/src/studio/montage/document';
import { createLocalVideos, isLocalKey } from '../apps/web/src/studio/media/localVideos';
import type { ClipFacts, MontageDoc, SpaceMedia } from '../apps/web/src/studio/montage/types';

/** Videos dropped from the computer: where they land, and what becomes of them afterwards. */

const placement = (slotIndex: number, startMs: number, endMs: number): InsertPlacement => ({
  slotIndex,
  startMs,
  endMs,
  folder: 'A',
  kind: 'fill',
  clipKey: `clip-${slotIndex}`,
  clipOffsetMs: 0,
  loop: false,
  reused: false,
  zoom: 'combo'
});
const file = (key: string, durationMs: number): InsertClip => ({ key, folder: 'F', durationMs });
const LONG = file('local:long', 10_000);
const context: MontageContext = {
  totalMs: 30_000,
  facts: key => ({
    key,
    contentId: null,
    name: key,
    folder: 'A',
    durationMs: 10_000,
    width: null,
    height: null
  }),
  clips: [],
  hooks: [],
  hookGapMs: 500
};
const doc = (placements: InsertPlacement[], hook = false): MontageDoc => ({
  placements,
  hook: hook ? { clipKey: 'h', durationMs: 2_000, offsetMs: 0 } : null,
  hookText: '',
  music: null,
  voiceVolume: 1,
  musicVolume: 1,
  captions: 'classic',
  captionLayout: { scale: 1, y: null },
  tracks: { voiceMuted: false, insertsMuted: false, musicMuted: false, insertsHidden: false }
});
const at = (of: MontageDoc, slot: number) => of.placements.find(item => item.slotIndex === slot);

describe('layFiles', () => {
  it('replaces the very insert, in its place, as long as it was, with its volume and frame', () => {
    const old = { ...placement(1, 5_000, 8_000), volume: 0.4, frame: { x: 0.1, y: 0, scale: 0.5 } };
    const laid = layFiles(
      doc([placement(0, 0, 3_000), old as InsertPlacement]),
      [LONG],
      1,
      6_000,
      context
    );
    expect(laid.target).toBe(1);
    expect(laid.refused).toEqual([]);
    expect(at(laid.doc, 1)).toMatchObject({
      startMs: 5_000,
      endMs: 8_000,
      volume: 0.4,
      frame: old.frame,
      clipKey: LONG.key,
      // «Another clip» still chooses from the insert's own folder.
      folder: 'A'
    });
    expect(at(laid.doc, 0)).toEqual(placement(0, 0, 3_000));
  });

  it('refuses a file shorter than the insert and leaves the insert as it was', () => {
    const before = doc([placement(0, 5_000, 8_000)]);
    const laid = layFiles(before, [file('local:s', 2_000)], 0, 6_000, context);
    expect(laid.doc).toBe(before);
    expect(laid.target).toBeNull();
    expect(laid.refused).toMatchObject([{ why: 'short', needMs: 3_000 }]);
  });

  it('takes a file a frame shorter than the insert', () => {
    const laid = layFiles(doc([placement(0, 5_000, 8_000)]), [file('l', 2_970)], 0, 6_000, context);
    expect(laid.target).toBe(0);
  });

  it('refuses a short file over the hook, and takes a long one', () => {
    const before = doc([], true);
    expect(layFiles(before, [file('s', 1_000)], 'hook', 500, context).doc).toBe(before);
    expect(layFiles(before, [LONG], 'hook', 500, context).doc.hook?.clipKey).toBe(LONG.key);
  });

  it('puts the other files into the free room after the first, never over an insert', () => {
    const before = doc([placement(0, 5_000, 8_000), placement(1, 9_000, 12_000)]);
    const laid = layFiles(before, [LONG, file('b', 9_000), file('c', 9_000)], 0, 6_000, context);
    expect(laid.laid).toHaveLength(3);
    expect(at(laid.doc, 1)).toEqual(placement(1, 9_000, 12_000));
    const sorted = [...laid.doc.placements].sort((a, b) => a.startMs - b.startMs);
    sorted
      .slice(1)
      .forEach((item, index) => expect(item.startMs).toBeGreaterThanOrEqual(sorted[index]!.endMs));
    expect(sorted.map(item => item.clipKey)).toEqual([LONG.key, 'b', 'clip-1', 'c']);
  });

  it('says when there is no room', () => {
    const before = doc([placement(0, 0, 30_000)]);
    const laid = layFiles(before, [LONG, file('b', 9_000)], 0, 100, {
      ...context,
      facts: key => ({ ...context.facts(key)!, durationMs: 60_000 })
    });
    expect(laid.refused.map(({ why }) => why)).toEqual(['short', 'room']);
    expect(laid.doc).toBe(before);
  });
});

describe('a file let go inside the hook', () => {
  it('takes the room between the hook and the first insert', () => {
    const before = doc([placement(0, 8_000, 11_000)], true);
    const laid = layFiles(before, [LONG], null, 1_000, context);
    expect(laid.refused).toEqual([]);
    const put = laid.doc.placements.find(item => item.clipKey === LONG.key);
    expect(put?.startMs).toBeGreaterThanOrEqual(2_000);
    expect(put?.endMs).toBeLessThanOrEqual(8_000);
  });
});

describe('a file that was uploaded, or was not', () => {
  const before = doc([placement(0, 5_000, 8_000)]);
  const laid = layFiles(before, [LONG], 0, 6_000, context).doc;
  const history = edited(historyOf(before), () => laid);

  it('gets the space’s key in every step, and undo is still one step back', () => {
    const next = rewritten(history, entry => withClipKey(entry, LONG.key, 'real'));
    expect(at(next.now, 0)?.clipKey).toBe('real');
    expect(next.past).toHaveLength(1);
    expect(undone(next).now).toEqual(before);
  });

  it('is changed in what can be redone too', () => {
    const back = rewritten(undone(history), entry => withClipKey(entry, LONG.key, 'real'));
    expect(back.now).toBe(before);
    expect(at(back.future[0]!, 0)?.clipKey).toBe('real');
  });

  it('gives its place back to the old insert, and leaves no empty step', () => {
    const next = rewritten(history, entry => withClipReturned(entry, LONG.key, [before]));
    expect(next.now.placements).toEqual(before.placements);
    expect(next.past).toEqual([]);
  });

  it('keeps the edits made meanwhile', () => {
    const later = edited(history, entry => ({ ...entry, hookText: 'later' }));
    const next = rewritten(later, entry => withClipReturned(entry, LONG.key, [before]));
    expect(next.now.hookText).toBe('later');
    expect(at(next.now, 0)?.clipKey).toBe('clip-0');
    expect(next.past).toHaveLength(1);
  });

  it('returns each insert its own when one file was put into two', () => {
    const two = doc([placement(0, 5_000, 8_000), placement(1, 10_000, 12_000)]);
    const first = layFiles(two, [LONG], 0, 6_000, context).doc;
    const second = layFiles(first, [LONG], 1, 11_000, context).doc;
    const back = withClipReturned(second, LONG.key, [two, first]);
    expect(back.placements.map(item => item.clipKey)).toEqual(['clip-0', 'clip-1']);
  });

  it('gives the old insert its whole length back where the file was a frame shorter', () => {
    const near = { ...LONG, key: 'local:near', durationMs: 2_970 };
    const put = layFiles(before, [near], 0, 6_000, context).doc;
    expect(at(put, 0)?.endMs).toBeLessThan(8_000);
    const next = rewritten(
      edited(historyOf(before), () => put),
      entry => withClipReturned(entry, near.key, [before])
    );
    expect(next.now.placements).toEqual(before.placements);
    expect(next.past).toEqual([]);
  });

  it('gives the old hook back with what was set on the new one meanwhile', () => {
    const hooked = doc([placement(0, 5_000, 8_000)], true);
    const put = layFiles(hooked, [LONG], 'hook', 0, context).doc;
    expect(put.hook?.clipKey).toBe(LONG.key);
    expect(withClipReturned(put, LONG.key, [hooked]).hook).toMatchObject(hooked.hook!);
    const later = { ...put, hook: { ...put.hook!, durationMs: 1_500, volume: 0.4 } };
    expect(withClipReturned(later, LONG.key, [hooked]).hook).toMatchObject({
      clipKey: 'h',
      durationMs: 1_500,
      volume: 0.4
    });
    // Made longer: as long as the old clip can be, for the inserts under it are cut already.
    const longer = { ...put, hook: { ...put.hook!, durationMs: 4_000 } };
    const back = (durationMs: number) =>
      withClipReturned(longer, LONG.key, [hooked], () => ({ durationMs })).hook?.durationMs;
    expect(back(10_000)).toBe(4_000);
    expect(back(3_000)).toBe(3_000);
    expect(withClipReturned(longer, LONG.key, [hooked]).hook?.durationMs).toBe(2_000);
  });

  it('takes a new insert out', () => {
    const added = layFiles(before, [LONG], null, 15_000, context).doc;
    expect(added.placements).toHaveLength(2);
    expect(withClipReturned(added, LONG.key, [before]).placements).toEqual(before.placements);
  });
});

describe('the library with files from the computer', () => {
  const facts: ClipFacts = {
    key: 'real',
    contentId: 'c',
    name: 'a.mp4',
    folder: 'F',
    durationMs: 1_000,
    width: 1,
    height: 2
  };
  const make = () => {
    let count = 0;
    vi.stubGlobal('URL', {
      createObjectURL: () => `blob:${(count += 1)}`,
      revokeObjectURL: vi.fn()
    });
    const known = new Map<string, ClipFacts>();
    const space = {
      facts: (key: string) => known.get(key) ?? null,
      url: (key: string) => `https://space/${key}`,
      hold: vi.fn(),
      tile: () => null,
      sprite: () => null,
      peaks: async () => null,
      renew: async () => undefined,
      subscribe: () => () => undefined,
      remember: (list: readonly ClipFacts[]) => list.forEach(item => known.set(item.key, item)),
      refresh: vi.fn(async () => undefined),
      dispose: vi.fn()
    } satisfies SpaceMedia;
    return { space, locals: createLocalVideos(space) };
  };
  const video = new File(['x'], 'a.mp4', { type: 'video/mp4', lastModified: 5 });

  it('plays from the disk under either key, and never asks the space about a local one', () => {
    const { space, locals } = make();
    const clip = locals.add(video, facts);
    expect(isLocalKey(clip.key)).toBe(true);
    const url = locals.media.url(clip.key);
    void locals.media.refresh([clip.key, 'other']);
    expect(space.refresh).toHaveBeenCalledWith(['other'], undefined);
    locals.settle(clip.key, facts);
    expect(locals.media.url('real')).toBe(url);
    expect(locals.media.facts('real')).toEqual(facts);
    expect(locals.media.url('other')).toBe('https://space/other');
  });

  it('plays what the space has when it is another version of the file by now', () => {
    const { space, locals } = make();
    const clip = locals.add(video, facts);
    locals.settle(clip.key, facts);
    space.remember([{ ...facts, contentId: 'other' }]);
    expect(locals.media.url('real')).toBe('https://space/real');
  });

  it('plays from the space once the disk does not give the file any more', async () => {
    const { space, locals } = make();
    const gone = new File(['x'], 'b.mp4', { type: 'video/mp4', lastModified: 6 });
    const clip = locals.add(gone, facts);
    locals.settle(clip.key, facts);
    const url = locals.media.url('real');
    locals.media.hold([{ key: 'real' } as Parameters<SpaceMedia['hold']>[0][number]]);
    expect(space.hold).toHaveBeenLastCalledWith([]);

    await locals.media.renew();
    expect(locals.media.url('real')).toBe(url);

    gone.slice = () =>
      ({ arrayBuffer: () => Promise.reject(new DOMException('', 'NotReadableError')) }) as never;
    await locals.media.renew();
    expect(locals.media.url('real')).toBe('https://space/real');
    expect(space.hold).toHaveBeenLastCalledWith([{ key: 'real' }]);
  });

  it('knows the same file again: before it is in the space, and after', () => {
    const { locals } = make();
    const clip = locals.add(video, facts);
    const again = new File(['x'], 'a.mp4', { type: 'video/mp4', lastModified: 5 });
    expect(locals.find(again)?.key).toBe(clip.key);
    locals.settle(clip.key, facts);
    expect(locals.find(again)?.key).toBe('real');
    expect(locals.find(new File(['y'], 'b.mp4', { lastModified: 5 }))).toBeNull();
  });
});
