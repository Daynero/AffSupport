// @vitest-environment jsdom

/**
 * The shares of the wish on a montage that lies there already, for nothing: as they are typed, by
 * the button under the wish, and what the rows say of them. And the inserts the words say nothing of.
 */

import React from 'react';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { InsertPlacement, InsertsAnswer } from '@video-compressor/shared';
import { INITIAL_SETUP, type InsertsSetup } from '../apps/web/src/inserts/job';
import { blankDoc, composedDocs, otherClips, planRequest } from '../apps/web/src/inserts/plan';
import { composeKey, composeKeyOf } from '../apps/web/src/inserts/project';
import { filledDocs } from '../apps/web/src/inserts/reinsert/fill';
import {
  TYPING_SETTLE_MS,
  useFreeChanges,
  type FreeContext
} from '../apps/web/src/inserts/useFreeChanges';
import { wishState } from '../apps/web/src/inserts/wish-state';
import { WishLines } from '../apps/web/src/inserts/WishLines';
import type { ClipFacts, MontageDoc } from '../apps/web/src/studio/montage/types';
import {
  approved,
  leadInto,
  saidDuring,
  stepAmong,
  unspokenIn
} from '../apps/web/src/studio/montage/unspoken';
import { UnspokenNote } from '../apps/web/src/studio/montage/UnspokenNote';
import { useMontage } from '../apps/web/src/studio/montage/useMontage';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const FOLDERS = ['Гори', 'Море', 'Ліс', 'Місто'];
const group = (id: string) => ({ id, path: [id], clips: 20, description: '', off: false });
const setup = (wish: string, over: Partial<InsertsSetup> = {}): InsertsSetup => ({
  ...INITIAL_SETUP,
  voice: { id: 'voice-1', name: 'Голос.mp4' },
  folders: [{ id: 'root', name: 'Root', capped: false, groups: FOLDERS.map(group) }],
  wish,
  ...over
});
const clipsOf = (folder: string, count = 20): ClipFacts[] =>
  Array.from({ length: count }, (_, i) => ({
    key: `${folder}-${i}`,
    contentId: null,
    name: `${folder} ${i}`,
    folder,
    durationMs: 9000,
    width: 1080,
    height: 1920
  }));
const clips = FOLDERS.flatMap(folder => clipsOf(folder));
const TOTAL_MS = 80_000;
const fixed = Array.from({ length: 16 }, (_, i) => ({
  startMs: 2000 + i * 4800,
  endMs: 5000 + i * 4800
}));
const filled = (wish: string, given = clips) =>
  filledDocs(
    {
      scope: 'scope',
      setup: setup(wish, { variations: 2 }),
      at: 5,
      words: [],
      durationMs: TOTAL_MS,
      clips: given,
      fixed
    },
    [blankDoc('none')]
  );
const cities = (doc: Pick<MontageDoc, 'placements'>) =>
  doc.placements.filter(item => item.clipKey.startsWith('Місто')).length;

const NONE = { folderId: null, clips: [] };
const context = (over: Partial<FreeContext> = {}): FreeContext => ({
  totalMs: TOTAL_MS,
  words: [],
  facts: key => clips.find(clip => clip.key === key) ?? null,
  clips,
  read: clips,
  folders: setup('').folders,
  hooks: NONE,
  music: NONE,
  ...over
});
const harness = (docs: MontageDoc[], known: FreeContext | null = context()) => {
  const view = renderHook(() => {
    const montage = useMontage({ docs, blank: blankDoc('none'), composed: true });
    const free = useFreeChanges({
      montage,
      scope: 'scope',
      composition: null,
      filledAt: 5,
      untouched: null
    });
    return { montage, free };
  });
  act(() => view.result.current.free.known(known));
  const type = (...wishes: string[]) =>
    wishes.slice(1).forEach((wish, at) => {
      act(() => view.result.current.free.recipeEdited(setup(wishes[at]!), setup(wish)));
    });
  return { result: view.result, type };
};

describe('the shares of the wish on clips laid for nothing', () => {
  it('are kept by the first fill, in every variation', () => {
    expect(filled('').map(cities)).toEqual([4, 4]);
    expect(filled('50% міста з блюром 15%').map(cities)).toEqual([8, 8]);
    for (const { placements } of filled('50% всіх вставок зроби місто з блюром 15%'))
      for (const item of placements)
        expect(item.blur).toBe(item.clipKey.startsWith('Місто') ? 15 : undefined);
  });

  it('follow the words as they are typed, as one step to undo', () => {
    vi.useFakeTimers();
    const { result, type } = harness(filled(''));
    const before = result.current.montage.docs;
    const typed = '50% міста з блюром 15%';
    type(...Array.from({ length: typed.length + 1 }, (_, i) => typed.slice(0, i)));
    const [doc] = result.current.montage.docs;
    expect(result.current.montage.docs.map(cities)).toEqual([8, 8]);
    for (const item of doc!.placements)
      expect(item.blur ?? 0).toBe(item.clipKey.startsWith('Місто') ? 15 : 0);
    // The places stay, and so do the clips that need not go.
    expect(doc!.placements.map(({ startMs, endMs }) => ({ startMs, endMs }))).toEqual(fixed);
    const kept = doc!.placements.filter(
      (item, at) => item.clipKey === before[0]!.placements[at]!.clipKey
    );
    expect(kept).toHaveLength(12);
    act(() => void vi.advanceTimersByTime(TYPING_SETTLE_MS));
    act(() => result.current.montage.undo());
    expect(result.current.montage.docs).toEqual(before);
  });

  it('go back to the clips there were when the words are taken back while typing', () => {
    vi.useFakeTimers();
    const { result, type } = harness(filled(''));
    const before = result.current.montage.docs.map(doc => doc.placements.map(item => item.clipKey));
    type('', '50% міста', '70% міста');
    expect(cities(result.current.montage.docs[0]!)).toBe(11);
    type('70% міста', '');
    expect(
      result.current.montage.docs.map(doc => doc.placements.map(item => item.clipKey))
    ).toEqual(before);
  });

  it('leave what the person chose, and count it', () => {
    const own = filled('').map(doc => ({
      ...doc,
      placements: doc.placements.map((item, at) =>
        at < 6 ? { ...item, clipKey: `Місто-${at}`, folder: 'Місто', byHand: true as const } : item
      )
    }));
    const { result, type } = harness(own);
    type('', '50% міста');
    const [doc] = result.current.montage.docs;
    expect(cities(doc!)).toBe(8);
    expect(doc!.placements.slice(0, 6)).toEqual(own[0]!.placements.slice(0, 6));
  });

  it('wait for the clips when they are typed before these are read', () => {
    const { result, type } = harness(filled(''), null);
    type('', '50% міста');
    expect(cities(result.current.montage.docs[0]!)).toBe(4);
    act(() => result.current.free.known(context()));
    expect(cities(result.current.montage.docs[0]!)).toBe(8);
    // Opening it again, or more of the folders read, changes nothing by itself.
    const now = result.current.montage.docs;
    act(() => result.current.free.known(context({ clips: [...clips] })));
    expect(result.current.montage.docs).toBe(now);
  });

  it('are put right by the button on a montage made before, which nothing else changes', () => {
    const { result } = harness(filled(''));
    const wished = setup('50% міста');
    expect(cities(result.current.montage.docs[0]!)).toBe(4);
    let done = false;
    act(() => void (done = result.current.free.reshare(wished)));
    expect(done).toBe(true);
    expect(cities(result.current.montage.docs[0]!)).toBe(8);
    act(() => void (done = result.current.free.reshare(wished)));
    expect(done).toBe(false);
  });
});

describe('the shares of the wish on a montage laid by the words', () => {
  const answer: InsertsAnswer = {
    themes: FOLDERS.slice(0, 3).map((folder, at) => ({
      startMs: at * 26_000,
      endMs: (at + 1) * 26_000,
      folder,
      kind: 'theme' as const
    })),
    wish: [],
    without: []
  };
  const source = (wish: string) => ({
    scope: 'scope',
    setup: setup(wish),
    answer,
    at: 5,
    words: [],
    durationMs: TOTAL_MS,
    clips
  });
  const composed = (wish: string, current: MontageDoc[] = []) =>
    composedDocs({ ...source(wish), hooks: [], music: [], current });

  it('are of all the inserts, with the ones the person chose among them', () => {
    const [plain] = composed('');
    expect(cities(plain!)).toBe(0);
    const [half] = composed('50% міста');
    expect(cities(half!)).toBe(Math.round(half!.placements.length / 2));
    const chosen = {
      ...half!,
      placements: half!.placements.map(item =>
        item.clipKey.startsWith('Місто') ? { ...item, byHand: true as const } : item
      )
    };
    const [again] = composed('50% міста', [chosen]);
    expect(Math.abs(cities(again!) - again!.placements.length / 2)).toBeLessThanOrEqual(1);
    const [others] = otherClips(source('50% міста'), [half!], false);
    expect(cities(others!)).toBe(cities(half!));
    expect(others!.placements[0]!.clipKey).not.toBe(half!.placements[0]!.clipKey);
  });

  it('cost nothing: neither the key nor the question to the AI knows of them', () => {
    const asked = (wish: string) =>
      planRequest({ setup: setup(wish), folders: [], clips: [], phrases: [], language: null }).wish;
    expect(asked('50% міста, на початку море')).toBe('на початку море');
    expect(composeKey(setup('50% міста'))).toBe(composeKey(setup('')));
    expect(composeKey(setup('50% котів'))).not.toBe(composeKey(setup('')));
    // A key kept when the shares were part of what was paid for.
    const old = JSON.parse(composeKey(setup(''))) as unknown[];
    const kept = JSON.stringify([old[0], old[1], '50% міста, на початку море']);
    expect(composeKeyOf(kept, setup(''))).toBe(composeKey(setup('70% міста, на початку море')));
    expect(composeKeyOf('reinsert:filled', setup(''))).toBe('reinsert:filled');
  });
});

describe('what the rows under the wish say', () => {
  const stateOf = (wish: string, doc: MontageDoc, given = clips, asked = false) =>
    wishState({ setup: setup(wish), placements: doc.placements, clips: given, asked });
  const show = (state: ReturnType<typeof stateOf>, onApply = vi.fn()) => {
    render(<WishLines state={state} onApply={onApply} />);
    return onApply;
  };

  it('how much was asked for and how much there is', () => {
    show(stateOf('50% міста', filled('50% міста')[0]!));
    expect(screen.getByTestId('wish-lines').textContent).toBe('Місто 50% · 8 of 16');
  });

  it('offers to put right a montage that is not so', () => {
    const onApply = show(stateOf('50% міста', filled('')[0]!));
    expect(screen.getByText('Місто 50% · 4 of 16')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Swap clips to match the wish' }));
    expect(onApply).toHaveBeenCalledOnce();
  });

  it('nothing of missing clips while they are still being read', () => {
    show(stateOf('50% міста', filled('')[0]!, []));
    expect(screen.getByText('Місто 50% · 4 of 16')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('that the folder has too few clips, with nothing to press', () => {
    const few = [...clipsOf('Гори'), ...clipsOf('Море'), ...clipsOf('Ліс'), ...clipsOf('Місто', 5)];
    show(stateOf('50% міста', filled('50% міста', few)[0]!, few));
    expect(screen.getByText('Місто 50% · 5 of 16. Clips of 3 s or longer there: 5')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('what is left to the button below, until it was asked with these words', () => {
    const doc = filled('')[0]!;
    expect(stateOf('на початку море, 50% міста', doc).undone).toBe('на початку море');
    expect(stateOf('на початку море', doc, clips, true).undone).toBe('');
    expect(stateOf('місто з блюром 15%', doc).undone).toBe('');
    show(stateOf('без моря', doc));
    expect(screen.getByText('The button below will do this: “без моря”')).toBeTruthy();
  });

  it('nothing for a wish that says nothing', () => {
    show(stateOf('', filled('')[0]!));
    expect(screen.queryByTestId('wish-lines')).toBeNull();
  });
});

describe('the inserts the words say nothing of', () => {
  const at = (slotIndex: number, over: Partial<InsertPlacement> = {}): InsertPlacement => ({
    slotIndex,
    startMs: slotIndex * 5000,
    endMs: slotIndex * 5000 + 3000,
    folder: 'Гори',
    kind: 'fill',
    clipKey: `Гори-${slotIndex}`,
    clipOffsetMs: 0,
    loop: false,
    reused: false,
    zoom: 'none',
    ...over
  });
  const items = [
    at(3, { match: 'none' }),
    at(1, { match: 'none', about: 'телефон, сайт' }),
    at(2, { match: 'words' }),
    at(4, { match: 'none', byHand: true }),
    at(5, { match: 'near' }),
    at(6, { match: 'wish' }),
    at(7)
  ];

  it('are those laid by chance, and not one the person chose or of an old project', () => {
    expect(unspokenIn(items).map(item => item.slotIndex)).toEqual([1, 3]);
  });

  it('are gone through both ways, from the playhead or from the one selected', () => {
    const marked = unspokenIn(items);
    const step = (selection: unknown, now: number, direction?: 1 | -1) =>
      stepAmong(marked, selection, now, direction)?.slotIndex;
    expect(step(null, 0)).toBe(1);
    expect(step(null, 6000)).toBe(3);
    expect(step(null, 60_000)).toBe(1);
    expect(step(1, 0)).toBe(3);
    expect(step(3, 0)).toBe(1);
    expect(step(1, 0, -1)).toBe(3);
    expect(step(null, 6000, -1)).toBe(1);
    expect(step(null, 0, -1)).toBe(3);
    expect(stepAmong([], null, 0)).toBeUndefined();
    expect([leadInto(5000), leadInto(1000)]).toEqual([3500, 0]);
  });

  it('say what is heard and why, and stop being marked once the person is fine with one', () => {
    const words = ['купуй', 'на', 'сайті', 'зараз'].map((text, i) => ({
      text,
      startMs: 4000 + i * 1000,
      endMs: 5000 + i * 1000
    }));
    const doc = { ...blankDoc(), placements: items };
    const item = items[1]!;
    expect(saidDuring(words, item)).toBe('на сайті зараз');
    const onApprove = vi.fn();
    const onRemove = vi.fn();
    const note = (finished: boolean) => (
      <UnspokenNote
        item={item}
        words={words}
        finished={finished}
        onApprove={onApprove}
        onRemove={onRemove}
      />
    );
    const view = render(note(false));
    expect(screen.getByText(/“телефон, сайт”/u)).toBeTruthy();
    expect(screen.getByText('Said here: “на сайті зараз”')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'It fits' }));
    expect(onApprove).toHaveBeenCalledOnce();
    view.rerender(note(true));
    fireEvent.click(screen.getByRole('button', { name: 'Keep the old one' }));
    expect(onRemove).toHaveBeenCalledOnce();

    const montage = renderHook(() =>
      useMontage({ docs: [doc], blank: blankDoc(), composed: true })
    ).result;
    act(() => montage.current.edit(now => approved(now, 1)));
    expect(unspokenIn(montage.current.docs[0]!.placements).map(one => one.slotIndex)).toEqual([3]);
    act(() => montage.current.undo());
    expect(unspokenIn(montage.current.docs[0]!.placements)).toHaveLength(2);
  });
});
