// @vitest-environment jsdom
import React, { useCallback, useMemo, useState } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InsertPlacement } from '@video-compressor/shared';
import { ToastProvider } from '../apps/web/src/components/toast';
import { createClipDrag } from '../apps/web/src/studio/montage/clipDrag';
import {
  blursOf,
  duplicateInsert,
  edited,
  historyOf,
  laidAround,
  previewSourceOf,
  replaceClip,
  rerollInsert,
  settled,
  splitInsert,
  undone,
  withBlur,
  withClipReturned,
  type MontageContext
} from '../apps/web/src/studio/montage/document';
import { Inspector } from '../apps/web/src/studio/montage/Inspector';
import type {
  ClipFacts,
  MediaLibrary,
  MontageClock,
  MontageDoc
} from '../apps/web/src/studio/montage/types';
import { useEditing, type Editing } from '../apps/web/src/studio/montage/useEditing';
import { Timeline } from '../apps/web/src/studio/timeline/Timeline';

/** The blur of inserts in the Studio: the document, the selection, the inspector, the strip. */

const TOTAL = 60_000;

const placement = (
  slotIndex: number,
  startMs: number,
  endMs: number,
  over: Partial<InsertPlacement> = {}
): InsertPlacement => ({
  slotIndex,
  startMs,
  endMs,
  folder: 'A',
  kind: 'fill',
  clipKey: `clip-${slotIndex}`,
  clipOffsetMs: 0,
  loop: false,
  reused: false,
  zoom: 'combo',
  ...over
});

const facts = (key: string): ClipFacts => ({
  key,
  contentId: null,
  name: `name ${key}`,
  folder: 'A',
  durationMs: 20_000,
  width: null,
  height: null
});

const clips = [0, 1, 2, 3, 4, 5].map(n => ({ key: `clip-${n}`, folder: 'A', durationMs: 20_000 }));
const context: MontageContext = { totalMs: TOTAL, facts, clips, hooks: clips, hookGapMs: 500 };

const docOf = (placements: InsertPlacement[], over: Partial<MontageDoc> = {}): MontageDoc => ({
  placements,
  hook: null,
  hookText: '',
  music: null,
  voiceVolume: 1,
  musicVolume: 1,
  captions: 'none',
  captionLayout: { scale: 1, y: null },
  tracks: { voiceMuted: false, insertsMuted: true, musicMuted: false, insertsHidden: false },
  ...over
});
const three = () =>
  docOf([placement(0, 5_000, 8_000), placement(1, 20_000, 24_000), placement(2, 40_000, 44_000)]);
const hook = { clipKey: 'clip-5', durationMs: 2_000, offsetMs: 0 };
const blurs = (doc: MontageDoc) => doc.placements.map(item => item.blur);

describe('the document', () => {
  it('blurs what is named, and nothing else; 0 leaves no trace', () => {
    const start = { ...three(), hook };
    const some = withBlur(start, [0, 'hook'], 40);
    expect(blurs(some)).toEqual([40, undefined, undefined]);
    expect(some.hook?.blur).toBe(40);
    expect(blursOf(some, ['hook', 0, 1])).toEqual([40, 40, 0]);
    expect(JSON.stringify(withBlur(some, [0, 'hook'], 0))).toBe(JSON.stringify(start));
    expect(withBlur(some, [0], 40)).toBe(some);
    expect(blurs(withBlur(start, [0], 400))[0]).toBe(100);
  });

  it('stays with an insert that is replaced, rerolled, cut or doubled', () => {
    const start = withBlur(three(), [1], 70);
    expect(blurs(replaceClip(start, 1, clips[4]!))[1]).toBe(70);
    expect(blurs(rerollInsert(start, 1, context, 1))[1]).toBe(70);
    const cut = splitInsert(start, 22_000, context)!;
    expect(blurs(cut.doc).filter(blur => blur === 70)).toHaveLength(2);
    const twice = duplicateInsert(start, 1, context)!;
    expect(blurs(twice.doc).filter(blur => blur === 70)).toHaveLength(2);
  });

  it('is kept when the inserts are laid anew: by the clip, the folder, then the whole montage', () => {
    const fresh = [
      placement(0, 6_000, 9_000, { clipKey: 'clip-1' }),
      placement(1, 30_000, 33_000, { clipKey: 'clip-9' })
    ];
    expect(blurs(laidAround(withBlur(three(), [0, 1, 2], 30), fresh))).toEqual([30, 30]);
    // One of three: its own clip keeps it, a new clip does not get it.
    expect(blurs(laidAround(withBlur(three(), [1], 30), fresh))).toEqual([30, undefined]);
    // They differ and all hide something: the new clip hides as much as the strongest.
    const differ = withBlur(withBlur(three(), [0, 1, 2], 100), [2], 80);
    expect(blurs(laidAround(differ, fresh))).toEqual([100, 100]);
    // What the words ask of the new place is not lost to a clip that was not hidden before.
    const asked = fresh.map(item => ({ ...item, blur: 50 }));
    expect(blurs(laidAround(three(), asked))).toEqual([50, 50]);
  });

  it('is never weaker than the words of the wish on inserts laid anew', () => {
    const before = docOf([placement(0, 0, 4_000, { blur: 30 })]);
    const laid = [placement(0, 0, 4_000, { blur: 90 }), placement(1, 5_000, 9_000, { blur: 30 })];
    expect(laidAround(before, laid).placements.map(item => item.blur)).toEqual([90, 30]);
  });

  it('comes back with a clip that returns to its place, the strongest of the two', () => {
    const hook = (clipKey: string, blur?: number) => ({
      clipKey,
      durationMs: 3_000,
      offsetMs: 0,
      ...(blur ? { blur } : {})
    });
    const was = docOf([placement(0, 5_000, 9_000, { blur: 80 })], { hook: hook('old', 70) });
    const put = (startMs: number, blur?: number) =>
      docOf(
        [placement(0, startMs, startMs + 4_000, { clipKey: 'new', ...(blur ? { blur } : {}) })],
        {
          hook: hook('new', blur)
        }
      );
    // Left where it stood, and moved since.
    for (const startMs of [5_000, 12_000]) {
      const bare = withClipReturned(put(startMs), 'new', [was]);
      expect([bare.placements[0].blur, bare.hook?.blur]).toEqual([80, 70]);
      const more = withClipReturned(put(startMs, 95), 'new', [was]);
      expect([more.placements[0].blur, more.hook?.blur]).toEqual([95, 95]);
    }
  });

  it('is told to the player', () => {
    const source = previewSourceOf(withBlur({ ...three(), hook }, ['hook', 1], 25), {
      main: 'main',
      totalMs: TOTAL,
      words: [],
      facts
    } as never);
    expect(source.overlays.map(item => item.blur)).toEqual([25, undefined, 25, undefined]);
  });
});

/** One object: a library that answers anew each time is a library that always changes. */
const sprite = {
  url: '/s.jpg',
  columns: 5,
  rows: 2,
  frames: 10,
  aspect: 0.5,
  durationMs: 20_000
};

const library: MediaLibrary = {
  facts,
  url: () => null,
  tile: () => null,
  sprite: () => sprite,
  peaks: () => Promise.resolve(null),
  hold: () => undefined,
  renew: () => Promise.resolve(),
  subscribe: () => () => undefined
};

const clock: MontageClock = {
  now: () => 0,
  playing: () => false,
  subscribe: () => () => undefined,
  seek: () => undefined,
  play: () => undefined,
  pause: () => undefined
};

interface Probe {
  history: ReturnType<typeof historyOf>;
  editing: Editing;
  undo(): void;
}

function Studio({ start, probe }: { start: MontageDoc; probe: Partial<Probe> }) {
  const [history, setHistory] = useState(() => historyOf(start));
  const edit = useCallback(
    (change: (doc: MontageDoc) => MontageDoc, live = false) =>
      setHistory(current => edited(current, change, live)),
    []
  );
  const settle = useCallback(() => setHistory(current => settled(current)), []);
  const editing = useEditing({ montage: { doc: history.now, edit }, context, clock });
  Object.assign(probe, { history, editing, undo: () => setHistory(undone) });
  const drag = useMemo(() => createClipDrag(), []);
  return (
    <>
      <Inspector
        doc={history.now}
        selection={editing.selection}
        group={editing.group}
        onSelectAll={editing.selectAll}
        context={context}
        library={library}
        edit={edit}
        settle={settle}
        onListenAgain={null}
        onReplace={() => undefined}
        onReroll={editing.reroll}
        words={[]}
        clock={clock}
        captionFocus={null}
        onCaptionText={() => undefined}
      />
      <Timeline
        doc={history.now}
        totalMs={TOTAL}
        mainKey="main"
        phrases={[]}
        places={null}
        context={context}
        library={library}
        clock={clock}
        selection={editing.selection}
        onSelect={editing.select}
        group={editing.group}
        onPick={editing.pick}
        onSelectAll={editing.selectAll}
        edit={edit}
        settle={settle}
        actions={{
          canUndo: false,
          canRedo: false,
          undo: () => undefined,
          redo: () => undefined,
          reroll: editing.reroll,
          remove: editing.remove,
          split: editing.split,
          duplicate: editing.duplicate,
          replace: () => undefined,
          clipOf: () => null,
          dropClip: () => undefined,
          addMusic: null
        }}
        clipDrag={drag}
        active
      />
    </>
  );
}

describe('on the page', () => {
  beforeEach(() => {
    localStorage.setItem('language', 'en');
    vi.stubGlobal('PointerEvent', MouseEvent);
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1_000);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(40);
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const mount = (start = three()) => {
    const probe = {} as Probe;
    const view = render(
      <ToastProvider>
        <Studio start={start} probe={probe} />
      </ToastProvider>
    );
    const block = (id: number | 'hook') =>
      view.container.querySelector<HTMLElement>(`[data-clip="${id}"]`)!;
    /** As a browser does it: the press, the focus it brings, the release. */
    const press = (id: number | 'hook', keys: object = {}) => {
      const body = block(id).querySelector<HTMLElement>('.montage-clip-body')!;
      fireEvent.pointerDown(body, { button: 0, ...keys });
      fireEvent.focus(body);
      fireEvent.pointerUp(body, { button: 0, ...keys });
    };
    const chosen = () =>
      [...view.container.querySelectorAll('.montage-clip.is-selected')].map(node =>
        node.getAttribute('data-clip')
      );
    const slider = () => screen.getByRole('slider', { name: 'Blur strength' });
    return { probe, view, block, press, chosen, slider };
  };
  const ADD = { metaKey: true, ctrlKey: true };

  it('takes one more with ⌘ or Ctrl, all between with Shift, and one again with a plain press', () => {
    const { press, chosen, probe } = mount({ ...three(), hook });
    press(0);
    press(2, ADD);
    expect(chosen()).toEqual(['0', '2']);
    press(0, ADD);
    expect(chosen()).toEqual(['2']);
    expect(probe.editing.group).toEqual([]);
    press('hook', { shiftKey: true });
    expect(chosen()).toEqual(['hook', '0', '1', '2']);
    press(1);
    expect(chosen()).toEqual(['1']);
    fireEvent.keyDown(window, { code: 'KeyA', ...ADD });
    expect(chosen()).toHaveLength(4);
    fireEvent.keyDown(window, { code: 'Escape' });
    expect(chosen()).toEqual([]);
  });

  it('blurs all that is selected in one step, and one undo gives everything back', async () => {
    const { probe, slider } = mount(withBlur(three(), [0], 20));
    fireEvent.keyDown(window, { code: 'KeyA', ...ADD });
    expect(await screen.findByText('Selected: 3')).toBeTruthy();
    // They differ, and the field says so instead of showing one of them.
    expect(screen.getByPlaceholderText('0–20')).toBeTruthy();
    fireEvent.keyDown(slider(), { key: 'End' });
    expect(blurs(probe.history.now)).toEqual([100, 100, 100]);
    const field = screen.getByRole('textbox', { name: 'Blur strength' });
    const user = userEvent.setup();
    await user.clear(field);
    await user.type(field, '80{Enter}');
    expect(blurs(probe.history.now)).toEqual([80, 80, 80]);
    act(() => probe.undo());
    expect(blurs(probe.history.now)).toEqual([100, 100, 100]);
    act(() => probe.undo());
    expect(blurs(probe.history.now)).toEqual([20, undefined, undefined]);
  });

  it('a press of the switch on a mixed choice hides the rest, and uncovers none', async () => {
    const { probe } = mount(withBlur(three(), [0], 20));
    fireEvent.keyDown(window, { code: 'KeyA', ...ADD });
    const toggle = () => screen.getByRole('switch', { name: 'Blur' });
    expect((toggle() as HTMLInputElement).checked).toBe(false);
    await userEvent.setup().click(toggle());
    expect(blurs(probe.history.now)).toEqual([20, 20, 20]);
  });

  it('gives a number typed and not confirmed to what was selected, not to what is pressed next', async () => {
    const { press, probe } = mount();
    const user = userEvent.setup();
    const field = () => screen.getByRole('textbox', { name: 'Blur strength' });
    press(0);
    await user.clear(field());
    await user.type(field(), '80');
    press(1);
    expect(blurs(probe.history.now)).toEqual([80, undefined, undefined]);
    // And of one more taken to it.
    await user.clear(field());
    await user.type(field(), '30');
    press(2, ADD);
    expect(blurs(probe.history.now)).toEqual([80, 30, undefined]);
  });

  it('takes the next ones in with Shift and an arrow, and lets go of them the same way', () => {
    const { press } = mount();
    press(0);
    const arrow = (code: string) => fireEvent.keyDown(window, { code, shiftKey: true });
    arrow('ArrowDown');
    expect(screen.getByText('Selected: 2')).toBeTruthy();
    arrow('ArrowDown');
    expect(screen.getByText('Selected: 3')).toBeTruthy();
    arrow('ArrowDown');
    arrow('ArrowUp');
    expect(screen.getByText('Selected: 2')).toBeTruthy();
    arrow('ArrowUp');
    expect(screen.queryByText(/^Selected/)).toBeNull();
  });

  it('turns off and on with one press, and remembers how much it was', async () => {
    const { press, probe } = mount(withBlur(three(), [0], 35));
    const user = userEvent.setup();
    press(0);
    const toggle = () => screen.getByRole('switch', { name: 'Blur' });
    await user.click(toggle());
    expect(blurs(probe.history.now)).toEqual([undefined, undefined, undefined]);
    await user.click(toggle());
    expect(blurs(probe.history.now)[0]).toBe(35);
    press(1);
    expect((toggle() as HTMLInputElement).checked).toBe(false);
  });

  it('removes all that is selected in one step, and does not move or swap several', () => {
    const { probe, press } = mount();
    press(0);
    press(1, ADD);
    const before = probe.history.now;
    fireEvent.keyDown(window, { code: 'ArrowRight' });
    fireEvent.keyDown(window, { code: 'KeyR' });
    expect(probe.history.now).toBe(before);
    fireEvent.keyDown(window, { code: 'Delete' });
    expect(probe.history.now.placements.map(item => item.slotIndex)).toEqual([2]);
    expect(probe.history.past).toHaveLength(1);
  });

  it('marks a blurred insert on the strip, hides its frames there, and says it', () => {
    const { block } = mount(withBlur(three(), [1], 50));
    const frames = (id: number) => block(id).querySelector<HTMLElement>('.montage-frames')!;
    expect(block(1).querySelector('.montage-clip-mark')).not.toBeNull();
    expect(frames(1).style.filter).toMatch(/^blur\(/);
    expect(block(1).querySelector('button')!.getAttribute('aria-label')).toContain('blur 50%');
    expect(block(0).querySelector('.montage-clip-mark')).toBeNull();
    expect(frames(0).style.filter).toBe('');
  });
});
