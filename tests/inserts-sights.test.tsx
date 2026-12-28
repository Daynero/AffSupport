// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClipSight, FolderSights } from '@video-compressor/shared';
import { useSights } from '../apps/web/src/inserts/useSights';
import { TeamApiError } from '../apps/web/src/api/team';
import { primeCellsVisible } from '../apps/web/src/credits/access';

/*
 * The clips of the folders looked at in paid batches and sorted into themes, against a server
 * that remembers what was done: what is asked for, what goes on by itself, and what does not.
 */

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  read: vi.fn(),
  sort: vi.fn(),
  move: vi.fn(),
  auto: vi.fn(),
  /** A round of work began, and ended. */
  began: vi.fn(),
  ended: vi.fn(),
  available: 1000
}));

vi.mock('../apps/web/src/i18n', () => ({
  useI18n: () => ({ t: (key: string) => key, language: 'uk' }),
  creditsCountKey: () => 'x'
}));
vi.mock('../apps/web/src/studio/diagnostics', () => ({
  studioAttempt: () => {
    mocks.began();
    return () => undefined;
  }
}));
vi.mock('../apps/web/src/credits/store', () => ({
  useCredits: () => ({ status: { available: mocks.available } }),
  refreshCredits: async () => mocks.ended()
}));
vi.mock('../apps/web/src/api/clip-looks', () => ({
  readClipSights: (...args: unknown[]) => mocks.read(...args),
  sortClips: (...args: unknown[]) => mocks.sort(...args),
  moveSpaceClip: (...args: unknown[]) => mocks.move(...args),
  setClipLooksAuto: (...args: unknown[]) => mocks.auto(...args)
}));
vi.mock('../apps/web/src/api/team', () => ({
  TeamApiError: class extends Error {
    constructor(
      readonly code: string,
      readonly retryable: boolean,
      readonly details?: object
    ) {
      super(code);
    }
  },
  invokeTeamFunction: (...args: unknown[]) => mocks.invoke(...args)
}));

const clip = (n: number, over: Partial<ClipSight> = {}): ClipSight => ({
  materialId: `m${n}`,
  contentId: String(n).padStart(64, '0'),
  state: 'waiting',
  theme: null,
  sorted: false,
  ...over
});
const THEME = { id: 't1', name: 'Капсули', family: 'Ліки', about: '' };

/** The server: `folder` is what it knows, changed by what it is asked. */
let folder: FolderSights;
/** What the person turned the switch to; a press does not change that. */
let chosen: boolean | null;
interface Asked {
  op: string;
  contentIds: string[];
  pressed: boolean;
  jobKey: string;
  expectedPrice: number;
}
const looks = () => mocks.invoke.mock.calls.map(call => call[1] as Asked);

beforeEach(() => {
  primeCellsVisible(true);
  folder = {
    id: 'f',
    auto: false,
    autoNew: true,
    autoLeft: 9,
    editable: true,
    themes: [],
    clips: []
  };
  mocks.available = 1000;
  chosen = null;
  mocks.auto.mockImplementation(async (_team: string, _ids: string[], on: boolean) => {
    folder.auto = chosen = on;
    folder.autoNew = false;
  });
  mocks.read.mockImplementation(async () => [structuredClone(folder)]);
  mocks.invoke.mockImplementation(async (_fn: string, body: Asked) => {
    let given = body.contentIds;
    if (body.pressed) {
      folder.auto = chosen ?? true;
      folder.autoNew = false;
    } else {
      given = folder.auto ? given.slice(0, folder.autoLeft) : [];
      folder.autoLeft -= given.length;
    }
    for (const entry of folder.clips) if (given.includes(entry.contentId)) entry.state = 'seen';
    return { looked: given.length, price: Math.ceil(given.length / 3), reused: false };
  });
  mocks.sort.mockImplementation(async () => {
    folder.themes = [THEME];
    const fresh = folder.clips.filter(entry => entry.state === 'seen' && !entry.sorted);
    for (const entry of fresh) Object.assign(entry, { sorted: true, theme: THEME.id });
    return { state: 'done', sorted: fresh.length, themes: 1 };
  });
  mocks.move.mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  for (const mock of Object.values(mocks)) if (typeof mock === 'function') mock.mockReset();
});

const FOLDERS = [{ id: 'f' }];
const open = async (folders = FOLDERS) => {
  const view = renderHook(
    (props: { folders: { id: string }[] }) =>
      useSights({ teamId: 'team', flow: 'flow', folders: props.folders }),
    { initialProps: { folders } }
  );
  await waitFor(() => expect(view.result.current.loading).toBe(false));
  return view;
};
const quiet = async (view: Awaited<ReturnType<typeof open>>) => {
  await waitFor(() => expect(view.result.current.progress).toBeNull());
  // What would go on by itself starts in an effect of the last answer.
  await act(async () => undefined);
  await waitFor(() => expect(view.result.current.progress).toBeNull());
};

describe('the clips looked at', () => {
  it('wait for the press, with the price of every batch on it', async () => {
    folder.clips = Array.from({ length: 20 }, (_, n) => clip(n));
    const view = await open();
    expect(view.result.current).toMatchObject({
      waiting: 20,
      price: 7,
      begun: false,
      turnsOn: true
    });
    expect(mocks.invoke).not.toHaveBeenCalled();

    act(() => view.result.current.look());
    await quiet(view);
    // Several batches go at once, and each waits for its key first: which is asked for before
    // which is up to the machine. What each of them holds, and costs, is not.
    const asked = looks()
      .map(({ contentIds, expectedPrice }) => ({ contentIds, expectedPrice }))
      .sort((a, b) => (a.contentIds[0]! < b.contentIds[0]! ? -1 : 1));
    const ids = folder.clips.map(({ contentId }) => contentId);
    expect(asked).toEqual([
      { contentIds: ids.slice(0, 9), expectedPrice: 3 },
      { contentIds: ids.slice(9, 18), expectedPrice: 3 },
      { contentIds: ids.slice(18), expectedPrice: 1 }
    ]);
    expect(mocks.sort).toHaveBeenCalledTimes(1);
    expect(view.result.current).toMatchObject({ waiting: 0, unsorted: false, error: null });
    expect(view.result.current.known?.get('f')?.themes).toEqual([THEME]);
  });

  it('go on by themselves in a folder that was begun', async () => {
    folder.auto = true;
    folder.clips = [clip(1, { state: 'seen', sorted: true }), clip(2), clip(3)];
    const view = await open();
    await waitFor(() => expect(view.result.current.waiting).toBe(0));
    await quiet(view);
    expect(looks()).toHaveLength(1);
    expect(looks()[0]).toMatchObject({ pressed: false });
    expect(looks()[0]!.contentIds).toHaveLength(2);
  });

  it('go on by themselves for nine of them a day, and the rest waits with its price', async () => {
    folder.auto = true;
    folder.autoNew = false;
    folder.clips = Array.from({ length: 40 }, (_, n) => clip(n));
    const view = await open();
    await waitFor(() => expect(view.result.current.waiting).toBe(31));
    await quiet(view);
    expect(looks().map(({ contentIds }) => contentIds.length)).toEqual([9]);
    expect(view.result.current).toMatchObject({
      price: 11,
      error: null,
      auto: true,
      turnsOn: false
    });

    // The folder is read again with more in it: the day's nine are gone.
    folder.clips.push(clip(50), clip(51));
    view.rerender({ folders: [{ id: 'f' }] });
    await waitFor(() => expect(view.result.current.waiting).toBe(33));
    await quiet(view);
    expect(looks()).toHaveLength(1);

    act(() => view.result.current.look());
    await quiet(view);
    expect(view.result.current.waiting).toBe(0);
    expect(
      looks()
        .slice(1)
        .every(({ pressed }) => pressed)
    ).toBe(true);
  });

  it('are paid for by a press only as far as its price was of them', async () => {
    folder.clips = Array.from({ length: 9 }, (_, n) => clip(n));
    const view = await open();
    const answer = mocks.invoke.getMockImplementation()!;
    mocks.invoke.mockImplementationOnce(async (...args: unknown[]) => {
      // Thirty more are uploaded while the nine are looked at.
      folder.clips.push(...Array.from({ length: 30 }, (_, n) => clip(100 + n)));
      return answer(...args);
    });
    expect(view.result.current.price).toBe(3);
    act(() => view.result.current.look());
    await quiet(view);
    const asked = (pressed: boolean) =>
      looks()
        .filter(call => call.pressed === pressed)
        .flatMap(({ contentIds }) => contentIds);
    expect(asked(true)).toHaveLength(9);
    expect(asked(false)).toHaveLength(9);
    expect(view.result.current).toMatchObject({ waiting: 21, price: 7 });
  });

  it('do not go on after they were stopped in another tab', async () => {
    folder.auto = true;
    const view = await open();
    // The other tab: this one still believes it is on.
    folder.auto = chosen = false;
    folder.clips = Array.from({ length: 5 }, (_, n) => clip(n));
    mocks.read.mockImplementationOnce(async () => [{ ...structuredClone(folder), auto: true }]);
    view.rerender({ folders: [{ id: 'f' }] });
    await waitFor(() => expect(looks()).toHaveLength(1));
    await quiet(view);
    expect(view.result.current).toMatchObject({ waiting: 5, auto: false, error: null });
    // A press pays for what it shows and does not turn it on again.
    act(() => view.result.current.look());
    await quiet(view);
    expect(view.result.current).toMatchObject({ waiting: 0, auto: false });
  });

  it('are left alone while the switch is off, and go on when it is turned on', async () => {
    folder.clips = [clip(1), clip(2)];
    const view = await open();
    expect(view.result.current.auto).toBe(false);
    const keep = mocks.auto.getMockImplementation()!;
    let letGo = () => {};
    const held = new Promise<void>(resolve => (letGo = resolve));
    mocks.auto.mockImplementationOnce(async (...args: unknown[]) => {
      await held;
      return keep(...args);
    });
    act(() => view.result.current.setAuto(true));
    expect(view.result.current.auto).toBe(true);
    await act(async () => undefined);
    // Asked before the space knows that it is on, it would give nothing, and nothing would go on.
    expect(looks()).toHaveLength(0);
    await act(async () => letGo());
    await waitFor(() => expect(view.result.current.waiting).toBe(0));
    await quiet(view);
    expect(looks().map(({ pressed }) => pressed)).toEqual([false]);

    mocks.auto.mockRejectedValueOnce(new TeamApiError('BACKEND_UNREACHABLE', true));
    await act(async () => view.result.current.setAuto(false));
    // Not kept by the space, so not shown as if it were.
    expect(view.result.current.auto).toBe(true);
    expect(view.result.current.error).not.toBeNull();
  });

  it('keep the last turn of the switch, however slow the first was', async () => {
    const view = await open();
    const keep = mocks.auto.getMockImplementation()!;
    let letGo = () => {};
    const held = new Promise<void>(resolve => (letGo = resolve));
    mocks.auto.mockImplementationOnce(async (...args: unknown[]) => {
      await held;
      return keep(...args);
    });
    act(() => view.result.current.setAuto(true));
    act(() => view.result.current.setAuto(false));
    await act(async () => letGo());
    await waitFor(() => expect(mocks.auto).toHaveBeenCalledTimes(2));
    await act(async () => undefined);
    expect(chosen).toBe(false);
    expect(view.result.current.auto).toBe(false);
  });

  it('show what another tab turned the switch to, when this one is looked at again', async () => {
    folder.auto = true;
    folder.autoNew = false;
    const view = await open();
    await quiet(view);
    expect(view.result.current.auto).toBe(true);
    // Turned off in the other tab.
    folder.auto = chosen = false;
    act(() => void window.dispatchEvent(new Event('focus')));
    await waitFor(() => expect(view.result.current.auto).toBe(false));

    // An answer from before a turn made here does not undo it.
    let letGo = () => {};
    const held = new Promise<void>(resolve => (letGo = resolve));
    const before = [structuredClone(folder)];
    mocks.read.mockImplementationOnce(async () => {
      await held;
      return before;
    });
    // The turn is on its way when the person comes back, and kept before the answer arrives.
    let keepIt = () => {};
    const kept = new Promise<void>(resolve => (keepIt = resolve));
    mocks.auto.mockImplementationOnce(() => kept);
    mocks.read.mockClear();
    act(() => view.result.current.setAuto(true));
    act(() => {
      window.dispatchEvent(new Event('focus'));
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(mocks.read).toHaveBeenCalledTimes(1);
    await act(async () => keepIt());
    await act(async () => letGo());
    expect(view.result.current.auto).toBe(true);
  });

  it('say that there are no чарунки even when nobody pressed', async () => {
    folder.auto = true;
    folder.clips = [clip(1)];
    mocks.invoke.mockRejectedValue(new TeamApiError('INSUFFICIENT_CREDITS', false));
    const view = await open();
    await waitFor(() => expect(view.result.current.error).toBe('insertsAutoNoCells'));
    await quiet(view);
    expect(looks()).toHaveLength(1);
  });

  it('say how many чарунки a press leaves', async () => {
    folder.clips = Array.from({ length: 20 }, (_, n) => clip(n));
    mocks.available = 11;
    const view = await open();
    expect(view.result.current).toMatchObject({ price: 7, rest: 4, autoPrice: 3 });
  });

  it('stop at the press, and stay so until the next one', async () => {
    folder.clips = Array.from({ length: 60 }, (_, n) => clip(n));
    const view = await open();
    const answer = mocks.invoke.getMockImplementation()!;
    let letGo = () => {};
    const held = new Promise<void>(resolve => (letGo = resolve));
    mocks.invoke.mockImplementation(async (...args: unknown[]) => {
      await held;
      return answer(...args);
    });
    act(() => view.result.current.look());
    await waitFor(() => expect(looks()).toHaveLength(4));
    act(() => view.result.current.stop());
    expect(view.result.current.progress).toBeNull();
    await waitFor(() => expect(mocks.auto).toHaveBeenCalledTimes(1));
    expect(mocks.auto).toHaveBeenCalledWith('team', ['f'], false);
    await act(async () => letGo());
    await waitFor(() => expect(view.result.current.waiting).toBe(24));
    // The four on their way were paid for and are kept; nothing else was asked.
    expect(looks()).toHaveLength(4);
    expect(mocks.sort).not.toHaveBeenCalled();
    expect(view.result.current).toMatchObject({ waiting: 24, begun: true, auto: false });

    act(() => view.result.current.look());
    await quiet(view);
    expect(view.result.current.waiting).toBe(0);
    expect(looks()).toHaveLength(7);
  });

  it('go on when turned on again before what was stopped has ended', async () => {
    folder.auto = true;
    folder.autoNew = false;
    folder.clips = [clip(1), clip(2)];
    const answer = mocks.invoke.getMockImplementation()!;
    let letGo = () => {};
    const held = new Promise<void>(resolve => (letGo = resolve));
    // The first answer takes one of the two only.
    mocks.invoke.mockImplementationOnce(async (fn: string, body: Asked) => {
      await held;
      return answer(fn, { ...body, contentIds: body.contentIds.slice(0, 1) });
    });
    const view = await open();
    await waitFor(() => expect(looks()).toHaveLength(1));
    act(() => view.result.current.stop());
    await act(async () => undefined);
    act(() => view.result.current.setAuto(true));
    await act(async () => undefined);
    await act(async () => letGo());
    await waitFor(() => expect(view.result.current.waiting).toBe(0));
    expect(looks()).toHaveLength(2);
  });

  it('go on when pressed again before what was on its way has ended', async () => {
    folder.clips = Array.from({ length: 60 }, (_, n) => clip(n));
    const view = await open();
    const answer = mocks.invoke.getMockImplementation()!;
    let letGo = () => {};
    const held = new Promise<void>(resolve => (letGo = resolve));
    mocks.invoke.mockImplementation(async (...args: unknown[]) => {
      await held;
      return answer(...args);
    });
    act(() => view.result.current.look());
    await waitFor(() => expect(looks()).toHaveLength(4));
    act(() => view.result.current.stop());
    act(() => view.result.current.look());
    expect(view.result.current.progress).not.toBeNull();
    expect(looks()).toHaveLength(4);
    await act(async () => letGo());
    await waitFor(() => expect(view.result.current.waiting).toBe(0));
    await quiet(view);
    // Nothing is asked for, or paid, twice.
    const asked = looks().flatMap(({ contentIds }) => contentIds);
    expect(asked).toHaveLength(60);
    expect(new Set(asked).size).toBe(60);
    expect(view.result.current).toMatchObject({ unsorted: false, error: null });
  });

  it('say why they stopped, and do not try again by themselves', async () => {
    folder.clips = Array.from({ length: 12 }, (_, n) => clip(n));
    const view = await open();
    const answer = mocks.invoke.getMockImplementation()!;
    mocks.invoke.mockImplementation(async (fn: string, body: Asked) => {
      if (body.contentIds.length === 9) return answer(fn, body);
      throw new TeamApiError('INSUFFICIENT_CREDITS', false);
    });
    act(() => view.result.current.look());
    await quiet(view);
    expect(looks()).toHaveLength(2);
    expect(view.result.current.error).not.toBeNull();
    expect(view.result.current.waiting).toBe(3);
    // What was looked at before the day's limit is sorted all the same.
    expect(mocks.sort).toHaveBeenCalledTimes(1);
    expect(view.result.current.unsorted).toBe(false);
  });

  it('begin with what the day has, and say how many that is', async () => {
    folder.clips = Array.from({ length: 20 }, (_, n) => clip(n));
    mocks.available = 4;
    const answer = mocks.invoke.getMockImplementation()!;
    let left = 4;
    mocks.invoke.mockImplementation(async (fn: string, body: Asked) => {
      if (body.expectedPrice > left) throw new TeamApiError('INSUFFICIENT_CREDITS', false);
      left -= body.expectedPrice;
      return answer(fn, body);
    });
    const view = await open();
    // Three for nine clips, and the one that is left for the last two.
    expect(view.result.current).toMatchObject({ price: 7, missing: 0, today: 11, rest: 0 });
    act(() => view.result.current.look());
    await quiet(view);
    expect(view.result.current.waiting).toBe(9);
    expect(left).toBe(0);
  });

  it('are sorted for nothing when there is not enough to look at the rest', async () => {
    folder.clips = [clip(1, { state: 'seen' }), clip(2), clip(3)];
    mocks.available = 0;
    const view = await open();
    expect(view.result.current).toMatchObject({ unsorted: true, price: 0, missing: 0 });
    act(() => view.result.current.look());
    await quiet(view);
    expect(looks()).toHaveLength(0);
    expect(view.result.current.unsorted).toBe(false);
  });

  it('say that somebody else sorts the folder now', async () => {
    folder.clips = [clip(1, { state: 'seen' })];
    const view = await open();
    mocks.sort.mockResolvedValue({ state: 'busy', sorted: 0, themes: 0 });
    act(() => view.result.current.look());
    await quiet(view);
    expect(view.result.current.error).toBe('insertsSortBusy');
    expect(mocks.sort).toHaveBeenCalledTimes(1);
  });

  it('say that somebody else has them looked at now', async () => {
    folder.clips = [clip(1), clip(2)];
    const view = await open();
    mocks.invoke.mockResolvedValue({ looked: 0, price: 0, reused: false });
    act(() => view.result.current.look());
    await quiet(view);
    expect(looks()).toHaveLength(1);
    expect(view.result.current).toMatchObject({ waiting: 2, error: 'insertsLookHeld' });
  });

  it('go on being sorted after a call that only named the themes', async () => {
    folder.clips = [clip(1, { state: 'seen' })];
    const view = await open();
    mocks.sort.mockResolvedValueOnce({ state: 'more', sorted: 0, themes: 1 });
    act(() => view.result.current.look());
    await quiet(view);
    expect(mocks.sort).toHaveBeenCalledTimes(2);
    expect(view.result.current).toMatchObject({ unsorted: false, error: null });
  });

  it('are asked about once when other prices are in force', async () => {
    folder.clips = Array.from({ length: 60 }, (_, n) => clip(n));
    const view = await open();
    mocks.invoke.mockRejectedValue(
      new TeamApiError('PRICE_CHANGED', false, { price: 5, priceVersion: 'another' })
    );
    act(() => view.result.current.look());
    await quiet(view);
    expect(looks().length).toBeLessThanOrEqual(4);
    expect(view.result.current.error).not.toBeNull();
  });

  it('wait for a press of their own in a folder added meanwhile', async () => {
    folder.clips = [clip(1)];
    const other: FolderSights = { ...folder, id: 'g', clips: [clip(2), clip(3)] };
    mocks.read.mockImplementation(async (_team: string, ids: string[]) =>
      structuredClone([folder, other].filter(({ id }) => ids.includes(id)))
    );
    const view = await open();
    const answer = mocks.invoke.getMockImplementation()!;
    let letGo = () => {};
    const held = new Promise<void>(resolve => (letGo = resolve));
    mocks.invoke.mockImplementation(async (...args: unknown[]) => {
      await held;
      return answer(...args);
    });
    act(() => view.result.current.look());
    await waitFor(() => expect(looks()).toHaveLength(1));
    view.rerender({ folders: [{ id: 'f' }, { id: 'g' }] });
    await waitFor(() => expect(view.result.current.known?.has('g')).toBe(true));
    await act(async () => letGo());
    await quiet(view);
    expect(looks()).toHaveLength(1);
    expect(view.result.current).toMatchObject({ waiting: 2, price: 1 });
  });

  it('do not go on after the page is closed, whatever was pressed last', async () => {
    folder.clips = Array.from({ length: 60 }, (_, n) => clip(n));
    const view = await open();
    const answer = mocks.invoke.getMockImplementation()!;
    let letGo = () => {};
    const held = new Promise<void>(resolve => (letGo = resolve));
    mocks.invoke.mockImplementation(async (...args: unknown[]) => {
      await held;
      return answer(...args);
    });
    act(() => view.result.current.look());
    await waitFor(() => expect(looks()).toHaveLength(4));
    act(() => view.result.current.stop());
    act(() => view.result.current.look());
    view.unmount();
    await act(async () => letGo());
    await waitFor(() => expect(mocks.ended).toHaveBeenCalledTimes(1));
    // What waits begins as soon as the work before it has ended.
    await act(async () => undefined);
    expect(mocks.began).toHaveBeenCalledTimes(1);
    expect(looks()).toHaveLength(4);
  });

  it('are not offered to one who may only see the folder', async () => {
    Object.assign(folder, { auto: true, autoLeft: 9, editable: false, clips: [clip(1)] });
    const view = await open();
    expect(view.result.current).toMatchObject({ waiting: 0, price: 0 });
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it('take another key once, when the money of the first came back', async () => {
    folder.clips = [clip(1)];
    const view = await open();
    mocks.invoke.mockRejectedValueOnce(
      new TeamApiError('MODEL_UNAVAILABLE', true, { refunded: true })
    );
    act(() => view.result.current.look());
    await quiet(view);
    expect(looks()).toHaveLength(2);
    expect(looks()[0]!.jobKey).not.toBe(looks()[1]!.jobKey);
    expect(view.result.current).toMatchObject({ waiting: 0, error: null });
  });

  it('can be sorted by another press when only that did not work', async () => {
    folder.clips = [clip(1), clip(2), clip(3)];
    const view = await open();
    mocks.sort.mockRejectedValueOnce(new TeamApiError('MODEL_UNAVAILABLE', true));
    act(() => view.result.current.look());
    await quiet(view);
    expect(view.result.current).toMatchObject({ waiting: 0, unsorted: true, price: 0 });
    expect(view.result.current.error).not.toBeNull();
    act(() => view.result.current.look());
    await quiet(view);
    expect(view.result.current).toMatchObject({ unsorted: false, error: null });
    expect(looks()).toHaveLength(1);
  });

  it('are not read or offered to a person without a paid space', async () => {
    primeCellsVisible(false);
    folder.auto = true;
    folder.clips = [clip(1)];
    const view = await open();
    expect(view.result.current).toMatchObject({ known: null, waiting: 0, price: 0, auto: null });
    expect(mocks.read).not.toHaveBeenCalled();
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it('are waited for again when another folder is added', async () => {
    const view = await open();
    let answer: (folders: FolderSights[]) => void = () => {};
    mocks.read.mockReturnValueOnce(new Promise(resolve => (answer = resolve)));
    view.rerender({ folders: [{ id: 'f' }, { id: 'g' }] });
    expect(view.result.current.loading).toBe(true);
    await act(async () => answer([folder, { ...folder, id: 'g' }]));
    expect(view.result.current.loading).toBe(false);
  });
});

describe('a clip put into another theme', () => {
  const themeOf = (view: Awaited<ReturnType<typeof open>>) =>
    view.result.current.known?.get('f')?.clips[0]?.theme;

  it('is there at once, and goes back when the server refuses', async () => {
    folder = {
      id: 'f',
      auto: true,
      autoNew: false,
      autoLeft: 9,
      editable: true,
      themes: [THEME],
      clips: [clip(1, { state: 'seen', sorted: true })]
    };
    const view = await open();
    act(() => view.result.current.move('f', 'm1', THEME.id));
    expect(themeOf(view)).toBe(THEME.id);
    expect(mocks.move).toHaveBeenCalledWith({
      teamId: 'team',
      folderId: 'f',
      contentId: clip(1).contentId,
      themeId: THEME.id
    });

    mocks.move.mockRejectedValueOnce(new TeamApiError('PERMISSION_DENIED', false));
    await act(async () => view.result.current.move('f', 'm1', null));
    expect(themeOf(view)).toBe(THEME.id);
    expect(view.result.current.error).not.toBeNull();
  });
});
