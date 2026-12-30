// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InsertPlacement } from '@video-compressor/shared';
import { InsertsExport, type InsertsExportProps } from '../apps/web/src/inserts/InsertsExport';
import { blankDoc } from '../apps/web/src/inserts/plan';
import {
  layFiles,
  splitInsert,
  withBlur,
  type MontageContext
} from '../apps/web/src/studio/montage/document';
import type { ClipFacts, MontageDoc, SpaceMedia } from '../apps/web/src/studio/montage/types';
import { useMontage } from '../apps/web/src/studio/montage/useMontage';
import { useOutsideVideos } from '../apps/web/src/studio/montage/useOutsideVideos';

/**
 * Files from the computer while they are on their way into the space: what the person does
 * meanwhile stays, whether the file gets there or not, and an export waits for its own files.
 */

const state = vi.hoisted(() => ({
  toasts: [] as { text: string; action?: { run(): void } }[],
  uploads: [] as { name: string; done(id: string): void; fail(): void }[],
  started: [] as (readonly number[])[],
  labels: [] as string[],
  start: null as null | ((variations: readonly number[]) => void)
}));

vi.mock('../apps/web/src/i18n', async original => ({
  ...(await original<object>()),
  useI18n: () => ({ locale: 'en', t: (key: string) => key })
}));
vi.mock('../apps/web/src/components/toast', () => ({
  useToasts: () => ({ push: (toast: (typeof state.toasts)[number]) => state.toasts.push(toast) })
}));
vi.mock('../apps/web/src/studio/diagnostics', () => ({ studioAttempt: () => vi.fn() }));
vi.mock('../apps/web/src/studio/media/browserFacts', async original => ({
  ...(await original<object>()),
  browserVideoFacts: async () => ({ durationMs: 10_000, width: 1080, height: 1920 })
}));
vi.mock('../apps/web/src/studio/media/sendVideo', () => ({
  picturesOf: async () => ({ tile: null, sprite: null }),
  sendVideo: (_team: string, file: File) =>
    new Promise((resolve, reject) =>
      state.uploads.push({
        name: file.name,
        done: id => resolve({ materialId: id, contentId: `content-${id}` }),
        fail: () => reject(new Error('OFFLINE'))
      })
    )
}));
vi.mock('../apps/web/src/studio/activity', async original => ({
  ...(await original<object>()),
  usePublishStudioActivity: (_scope: string, _tool: string, _id: string, label: string) =>
    void state.labels.push(label)
}));
const start = (variations: readonly number[]) => void state.started.push(variations);
vi.mock('../apps/web/src/inserts/useMovieExport', () => ({
  useMovieExport: () => ({ running: null, waiting: [], results: [], start })
}));
vi.mock('../apps/web/src/studio/export/ExportPopover', () => ({
  ExportPopover: ({ model }: { model: { start(variations: readonly number[]): void } }) => {
    state.start = model.start;
    return null;
  }
}));

const placement = (slotIndex: number, startMs: number, endMs: number, clipKey: string) =>
  ({
    slotIndex,
    startMs,
    endMs,
    folder: 'A',
    kind: 'fill',
    clipKey,
    clipOffsetMs: 0,
    loop: false,
    reused: false,
    zoom: 'combo'
  }) satisfies InsertPlacement;
const docOf = (...placements: InsertPlacement[]): MontageDoc => ({ ...blankDoc(), placements });
const known = new Map<string, ClipFacts>();
const space = {
  facts: (key: string) => known.get(key) ?? null,
  url: () => null,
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
const video = (name: string) => new File([name], name, { type: 'video/mp4', lastModified: 1 });

beforeEach(() => {
  let count = 0;
  URL.createObjectURL = () => `blob:${(count += 1)}`;
  URL.revokeObjectURL = () => undefined;
});
afterEach(() => {
  cleanup();
  known.clear();
  Object.assign(state, { toasts: [], uploads: [], started: [], labels: [], start: null });
});

function open(docs: MontageDoc[]) {
  const { result } = renderHook(() => {
    const montage = useMontage({ docs, blank: blankDoc(), composed: true });
    return {
      montage,
      outside: useOutsideVideos({
        teamId: 'team',
        space,
        montage,
        flow: 'inserts',
        mayTrim: true
      })
    };
  });
  const context: MontageContext = {
    totalMs: 40_000,
    facts: key => result.current.outside.media.facts(key),
    clips: [],
    hooks: [],
    hookGapMs: 500
  };
  const again = vi.fn();
  /** What the editor does with a file let go over an insert. */
  const drop = async (name: string, over: number | null, file = video(name)) => {
    let key = '';
    await act(async () => {
      const [clip] = await result.current.outside.read([file]);
      const { montage, outside } = result.current;
      const before = montage.snapshot()[montage.index]!;
      const { doc } = layFiles(before, [clip!], over, over === null ? 8000 : 0, context);
      outside.into(clip!.key, before, montage.index);
      montage.edit(() => doc);
      outside.keep(clip!, again);
      key = clip!.key;
    });
    return key;
  };
  const upload = (name: string) =>
    waitFor(() => {
      const found = state.uploads.find(entry => entry.name === name);
      if (!found) throw new Error(`${name} is not being sent`);
      return found;
    });
  const keys = (at = result.current.montage.index) =>
    result.current.montage.kept[at]!.placements.map(item => item.clipKey);
  return { result, drop, upload, keys, context, again };
}

describe('a file on its way into the space', () => {
  it('gets its key under a drag that began before it, and the drag stays one step', async () => {
    const { result, drop, upload, keys } = open([
      docOf(placement(0, 0, 3_000, 'a'), placement(1, 5_000, 8_000, 'b'))
    ]);
    await drop('x.mp4', 0);
    const origin = result.current.montage.doc;
    const moved = (by: number): MontageDoc => ({
      ...origin,
      placements: origin.placements.map(item =>
        item.slotIndex === 1 ? { ...item, startMs: 5_000 + by, endMs: 8_000 + by } : item
      )
    });
    act(() => result.current.montage.edit(() => moved(100), true));
    const sending = await upload('x.mp4');
    await act(async () => sending.done('real'));
    // The drag goes on from the document it began with, which names the old key.
    act(() => result.current.montage.edit(() => moved(500), true));
    act(() => result.current.montage.settle());
    expect(keys()).toEqual(['real', 'b']);
    expect(result.current.montage.doc.placements[1]!.startMs).toBe(5_500);
    expect(result.current.outside.waits(result.current.montage.docs)).toBeNull();
    act(() => result.current.montage.undo());
    expect(result.current.montage.doc.placements[1]!.startMs).toBe(5_000);
    act(() => result.current.montage.undo());
    expect(keys()).toEqual(['a', 'b']);
    expect(result.current.montage.canUndo).toBe(false);
  });

  it('is taken under its new key when it got there while a block was held', async () => {
    const { result, drop, upload } = open([docOf(placement(0, 0, 3_000, 'a'))]);
    const key = await drop('x.mp4', 0);
    const sending = await upload('x.mp4');
    let release = () => {};
    const released = new Promise<void>(go => (release = go));
    const reading = result.current.outside.read([video('x.mp4')], () => released);
    await act(async () => sending.done('real'));
    release();
    expect((await reading).map(item => item.key)).toEqual(['real']);
    expect(key).not.toBe('real');
  });

  it('leaves no step behind a drag that was put back', async () => {
    const { result, drop, upload, keys } = open([docOf(placement(0, 0, 3_000, 'a'))]);
    await drop('x.mp4', 0);
    const origin = result.current.montage.doc;
    const later = { ...origin, voiceVolume: 0.5 };
    act(() => result.current.montage.edit(() => later, true));
    const sending = await upload('x.mp4');
    await act(async () => sending.done('real'));
    act(() => result.current.montage.edit(() => origin, true));
    act(() => result.current.montage.settle());
    expect(keys()).toEqual(['real']);
    act(() => result.current.montage.undo());
    expect(result.current.montage.canUndo).toBe(false);
  });

  it('gives every variation its own insert back, on the screen and in what is saved', async () => {
    const { result, drop, upload, keys } = open([
      docOf(placement(0, 0, 3_000, 'a')),
      docOf(placement(0, 0, 3_000, 'b'))
    ]);
    await drop('x.mp4', 0);
    act(() => result.current.montage.show(1));
    await drop('x.mp4', 0);
    const { montage, outside } = result.current;
    expect(outside.saved(montage.docs).map(doc => doc.placements[0]!.clipKey)).toEqual(['a', 'b']);
    const sending = await upload('x.mp4');
    await act(async () => sending.fail());
    expect([keys(0), keys(1)]).toEqual([['a'], ['b']]);
  });

  it('leaves no hole where the insert was cut in two before the file failed', async () => {
    const { result, drop, upload, context } = open([docOf(placement(0, 0, 6_000, 'a'))]);
    await drop('x.mp4', 0);
    act(() => result.current.montage.edit(doc => splitInsert(doc, 2_000, context)!.doc));
    const sending = await upload('x.mp4');
    await act(async () => sending.fail());
    expect(result.current.montage.doc.placements).toMatchObject([
      { clipKey: 'a', startMs: 0, endMs: 2_000, clipOffsetMs: 0 },
      { clipKey: 'a', startMs: 2_000, endMs: 6_000, clipOffsetMs: 2_000 }
    ]);
  });

  it('is hidden again by «retry», and when it is let go over the video once more', async () => {
    const { result, drop, upload, again } = open([docOf(placement(0, 1000, 4000, 'old'))]);
    const key = await drop('one.mp4', null);
    const slot = () =>
      result.current.montage.doc.placements.find(item => item.clipKey.startsWith('local:'));
    act(() => result.current.montage.edit(doc => withBlur(doc, [slot()!.slotIndex], 90)));
    await act(async () => (await upload('one.mp4')).fail());
    expect(slot()).toBeUndefined();
    // «Retry» hands the same file back; it is laid under another key.
    act(() => state.toasts.at(-1)!.action!.run());
    await drop('one.mp4', null, again.mock.calls[0]![0] as File);
    expect(slot()!.clipKey).not.toBe(key);
    expect(slot()!.blur).toBe(90);
    // The second time it gets there, and is hidden under the space's key.
    await waitFor(() => expect(state.uploads).toHaveLength(2));
    await act(async () => state.uploads[1]!.done('space-1'));
    expect(result.current.montage.doc.placements.at(-1)).toMatchObject({
      clipKey: 'space-1',
      blur: 90
    });
  });

  it('is hidden again after a second failure, and open once the person uncovers it', async () => {
    const { result, drop, upload } = open([docOf(placement(0, 1000, 4000, 'old'))]);
    const blur = (percent: number) =>
      act(() =>
        result.current.montage.edit(doc =>
          withBlur(doc, [doc.placements.at(-1)!.slotIndex], percent)
        )
      );
    await drop('one.mp4', null);
    blur(90);
    await act(async () => (await upload('one.mp4')).fail());
    await drop('two.mp4', null);
    expect(result.current.montage.doc.placements.at(-1)!.blur).toBeUndefined();
    act(() => result.current.montage.undo());
    await drop('one.mp4', null);
    await waitFor(() => expect(state.uploads.length).toBeGreaterThan(1));
    const last = () => state.uploads.filter(entry => entry.name === 'one.mp4').at(-1)!;
    await act(async () => state.uploads.find(entry => entry.name === 'two.mp4')!.done('space-2'));
    await waitFor(() => expect(state.uploads).toHaveLength(3));
    await act(async () => last().fail());
    await drop('one.mp4', null);
    expect(result.current.montage.doc.placements.at(-1)!.blur).toBe(90);
    blur(0);
    await waitFor(() => expect(state.uploads).toHaveLength(4));
    await act(async () => last().fail());
    await drop('one.mp4', null);
    expect(result.current.montage.doc.placements.at(-1)!.blur).toBeUndefined();
  });

  it('is sent once from two places, and both ask for it again', async () => {
    const { drop, upload, again } = open([
      docOf(placement(0, 0, 3_000, 'a'), placement(1, 5_000, 8_000, 'b'))
    ]);
    await drop('x.mp4', 0);
    await drop('x.mp4', 1);
    const sending = await upload('x.mp4');
    expect(state.uploads).toHaveLength(1);
    await act(async () => sending.fail());
    expect(state.toasts).toHaveLength(1);
    state.toasts[0]!.action!.run();
    expect(again).toHaveBeenCalledTimes(2);
  });
});

describe('an export asked for while a file is on its way', () => {
  const show = (made: ReturnType<typeof open>['result']) => {
    const view = () => (
      <InsertsExport
        {...({
          scope: 'scope',
          project: { id: 'p', tool: 'inserts' },
          montage: made.current.montage,
          media: made.current.outside.media,
          outside: made.current.outside,
          doing: '',
          shown: true
        } as unknown as InsertsExportProps)}
      />
    );
    const screen = render(view());
    return () => screen.rerender(view());
  };

  it('starts when the file is there, and is work all the while', async () => {
    const { result, drop, upload } = open([docOf(placement(0, 0, 3_000, 'a'))]);
    await drop('x.mp4', 0);
    const again = show(result);
    act(() => state.start!([0]));
    expect(state.started).toEqual([]);
    state.labels = [];
    const sending = await upload('x.mp4');
    await act(async () => sending.done('real'));
    again();
    expect(state.started).toEqual([[0]]);
    // The Studio lets go of a montage with no label: none of the renders before the start is one.
    expect(state.labels[0]).toBe('montageUploading');
  });

  it('is called off, and says so, when its file did not get there', async () => {
    const { result, drop, upload } = open([docOf(placement(0, 0, 3_000, 'a'))]);
    await drop('x.mp4', 0);
    const again = show(result);
    act(() => state.start!([0]));
    const sending = await upload('x.mp4');
    await act(async () => sending.fail());
    again();
    expect(state.started).toEqual([]);
    expect(state.toasts.map(toast => toast.text)).toContain('montageExportDropped');
  });

  it('does not wait for another variation’s file', async () => {
    const { result, drop } = open([
      docOf(placement(0, 0, 3_000, 'a')),
      docOf(placement(0, 0, 3_000, 'b'))
    ]);
    await drop('x.mp4', 0);
    show(result);
    act(() => state.start!([1]));
    expect(state.started).toEqual([[1]]);
  });

  it('does not mind a file that was taken back before it failed', async () => {
    const { result, drop, upload } = open([docOf(placement(0, 0, 3_000, 'a'))]);
    await drop('x.mp4', 0);
    act(() => result.current.montage.undo());
    await drop('y.mp4', 0);
    const again = show(result);
    act(() => state.start!([0]));
    const first = await upload('x.mp4');
    await act(async () => first.fail());
    again();
    const second = await upload('y.mp4');
    await act(async () => second.done('real'));
    again();
    expect(state.started).toEqual([[0]]);
  });
});
