// @vitest-environment jsdom
import React, { useCallback, useMemo, useState } from 'react';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InsertPlacement } from '@video-compressor/shared';
import {
  edited,
  historyOf,
  settled,
  type MontageContext
} from '../apps/web/src/studio/montage/document';
import type {
  ClipFacts,
  MediaLibrary,
  MontageClock,
  MontageDoc,
  MontageSelection
} from '../apps/web/src/studio/montage/types';
import { createClipDrag } from '../apps/web/src/studio/montage/clipDrag';
import { Timeline } from '../apps/web/src/studio/timeline/Timeline';
import { tileWindow } from '../apps/web/src/studio/timeline/Filmstrip';
import { onVolumeLine } from '../apps/web/src/studio/timeline/Clip';
import { phraseIndexAt, PHRASE_TEXT_MIN_PX } from '../apps/web/src/studio/timeline/Phrases';
import { decimalMark, formatTimelineMs } from '../apps/web/src/studio/time';
import {
  joinsOf,
  keyIsTheirs,
  neighbourJoin,
  timelineKey
} from '../apps/web/src/studio/timeline/keys';
import {
  anchoredScroll,
  clampScale,
  edgeScroll,
  fitScale,
  followScroll,
  FRAME_MS,
  MAX_SCALE,
  MIN_LABEL_PX,
  revealScroll,
  rulerStep,
  scaleAtSlider,
  sliderAtScale,
  snapShift,
  tickTimes,
  wheelIntent,
  RULER_STEPS_MS
} from '../apps/web/src/studio/timeline/view';

/**
 * The timeline's arithmetic and its pointer: the scale keeps the moment under the pointer, the
 * ruler's steps keep their labels apart, the keys work on any layout, a press in the middle of a
 * clip selects it, and a drag is one step of history.
 */

afterEach(cleanup);

describe('scale', () => {
  const fit = fitScale(60_000, 1_200);

  it('fits the whole length into the width, and closes in to 12 px a frame', () => {
    expect(fit).toBeCloseTo(0.02);
    expect(MAX_SCALE * FRAME_MS).toBeCloseTo(12);
    expect(clampScale(5, fit)).toBe(MAX_SCALE);
    expect(clampScale(0.0001, fit)).toBe(fit);
    // A clip so short that it fits closer than a frame's 12 px is the one exception.
    expect(clampScale(5, fitScale(1_000, 1_200))).toBe(1.2);
  });

  it('keeps the moment under a point where it was', () => {
    const startPad = 4;
    const anchorPx = 500;
    const scrollLeft = 300;
    const scale = 0.1;
    const ms = (scrollLeft + anchorPx - startPad) / scale;
    for (const next of [0.2, 0.36, 0.11]) {
      const left = anchoredScroll(scrollLeft, scale, next, anchorPx, startPad);
      expect((left + anchorPx - startPad) / next).toBeCloseTo(ms, 6);
    }
    expect(anchoredScroll(0, 0.1, 0.01, 500, 4)).toBe(0);
  });

  it('is a logarithmic slider: equal steps multiply the scale', () => {
    const a = scaleAtSlider(10, fit);
    const b = scaleAtSlider(20, fit);
    const c = scaleAtSlider(30, fit);
    expect(b / a).toBeCloseTo(c / b, 6);
    expect(scaleAtSlider(0, fit)).toBeCloseTo(fit);
    expect(scaleAtSlider(100, fit)).toBeCloseTo(MAX_SCALE);
    expect(sliderAtScale(scaleAtSlider(40, fit), fit)).toBeCloseTo(40, 0);
  });

  it('reads a wheel: ⌘ or a pinch zooms, shift or sideways pans, plain vertical pans too', () => {
    const base = { ctrlKey: false, metaKey: false, shiftKey: false, deltaX: 0, deltaY: 0 };
    const zoomIn = wheelIntent({ ...base, ctrlKey: true, deltaY: -5 });
    expect(zoomIn).toMatchObject({ kind: 'zoom' });
    expect(zoomIn?.kind === 'zoom' && zoomIn.factor).toBeGreaterThan(1);
    const zoomOut = wheelIntent({ ...base, metaKey: true, deltaY: 5 });
    expect(zoomOut?.kind === 'zoom' && zoomOut.factor).toBeLessThan(1);
    expect(wheelIntent({ ...base, shiftKey: true, deltaY: 40 })).toEqual({ kind: 'pan', dx: 40 });
    expect(wheelIntent({ ...base, deltaX: 30, deltaY: 2 })).toEqual({ kind: 'pan', dx: 30 });
    expect(wheelIntent({ ...base, deltaY: 60 })).toEqual({ kind: 'pan', dx: 60 });
    expect(wheelIntent(base)).toBeNull();
  });
});

describe('ruler', () => {
  it('takes the first step that keeps its labels MIN_LABEL_PX apart', () => {
    for (const scale of [0.36, 0.1, 0.02, 0.005, 0.0008]) {
      const step = rulerStep(scale);
      expect(step * scale).toBeGreaterThanOrEqual(MIN_LABEL_PX);
      const smaller = RULER_STEPS_MS[RULER_STEPS_MS.indexOf(step) - 1];
      if (smaller) expect(smaller * scale).toBeLessThan(MIN_LABEL_PX);
    }
    expect(rulerStep(1e-9)).toBe(300_000);
    expect(rulerStep(0.36)).toBeCloseTo(10 * FRAME_MS);
  });

  it('lists only the ticks of the part in sight and never past the end', () => {
    expect(tickTimes(10_000, 25_000, 62_000, 60_000)).toEqual([
      20_000, 30_000, 40_000, 50_000, 60_000
    ]);
    expect(tickTimes(10_000, 0, 5_000, 0)).toEqual([]);
    expect(tickTimes(10_000, -500, 5_000, 60_000)).toEqual([0]);
  });
});

describe('time with tenths', () => {
  it('rounds to the nearest tenth, and whole seconds go down', () => {
    expect(formatTimelineMs(1_960, true)).toBe('0:02.0');
    expect(formatTimelineMs(59_960, true)).toBe('1:00.0');
    expect(formatTimelineMs(1_949, true)).toBe('0:01.9');
    expect(formatTimelineMs(1_999)).toBe('0:01');
    expect(formatTimelineMs(61_000)).toBe('1:01');
    expect(formatTimelineMs(-1)).toBe('0:00');
  });

  it('writes them after the decimal mark of the language', () => {
    expect(decimalMark('uk')).toBe(',');
    expect(decimalMark('en')).toBe('.');
    expect(formatTimelineMs(29_870, true, decimalMark('uk'))).toBe('0:29,9');
  });
});

describe('what is drawn', () => {
  it('makes only the tiles of the part in sight', () => {
    expect(tileWindow(64, 100_000, 0, 640)).toEqual({ first: 0, count: 10 });
    expect(tileWindow(64, 100_000, 6_400, 7_040)).toEqual({ first: 100, count: 10 });
    expect(tileWindow(64, 200, 0, 5_000)).toEqual({ first: 0, count: 4 });
    expect(tileWindow(64, 200, 1_000, 2_000)).toEqual({ first: 15, count: 0 });
    expect(tileWindow(0, 200, 0, 100).count).toBe(0);
  });

  it('finds the phrase being said, and shows text only where some fits', () => {
    const phrases = [
      { startMs: 0, endMs: 1_000 },
      { startMs: 1_000, endMs: 2_500 },
      { startMs: 4_000, endMs: 5_000 }
    ];
    expect(phraseIndexAt(phrases, 0)).toBe(0);
    expect(phraseIndexAt(phrases, 1_000)).toBe(1);
    expect(phraseIndexAt(phrases, 3_000)).toBe(-1);
    expect(phraseIndexAt(phrases, 4_999)).toBe(2);
    expect(phraseIndexAt(phrases, 5_000)).toBe(-1);
    expect(PHRASE_TEXT_MIN_PX).toBeGreaterThan(40);
  });

  it('takes a press for the volume line only right at the line and over the wave', () => {
    const wave = { top: 100, bottom: 122, height: 22 };
    // Volume 1 of 2: the line is half way up.
    expect(onVolumeLine(111, wave, 0.5)).toBe(true);
    expect(onVolumeLine(106, wave, 0.5)).toBe(true);
    expect(onVolumeLine(105, wave, 0.5)).toBe(false);
    expect(onVolumeLine(60, wave, 0.5)).toBe(false);
    expect(onVolumeLine(115, wave, 0)).toBe(false);
    expect(onVolumeLine(122, wave, 0)).toBe(true);
  });
});

describe('snapping and following', () => {
  it('sticks an edge to a point within 6 px, the nearest, at this scale', () => {
    expect(snapShift([1_000], [1_040], 0.1)).toEqual({ shiftMs: 40, point: 1_040 });
    expect(snapShift([1_000], [1_070], 0.1)).toBeNull();
    expect(snapShift([1_000, 2_000], [1_050, 2_020], 0.1)).toEqual({ shiftMs: 20, point: 2_020 });
    expect(snapShift([1_000], [1_040], 0)).toBeNull();
  });

  it('pages over when the playhead reaches the right edge, and brings a lost one to the middle', () => {
    expect(followScroll(500, 0, 1_000)).toBeNull();
    expect(followScroll(990, 0, 1_000)).toBe(966);
    expect(followScroll(100, 400, 1_000)).toBe(76);
    expect(revealScroll(500, 0, 1_000)).toBeNull();
    expect(revealScroll(3_000, 0, 1_000)).toBe(2_500);
  });

  it('scrolls only within 24 px of an edge, faster the closer', () => {
    expect(edgeScroll(500, 1_000)).toBe(0);
    expect(edgeScroll(2, 1_000)).toBeLessThan(0);
    expect(edgeScroll(998, 1_000)).toBeGreaterThan(edgeScroll(980, 1_000));
  });
});

describe('keys', () => {
  const key = (code: string, extra: Record<string, boolean> = {}) => ({ code, ...extra });

  it('splits on S and Cmd/Ctrl+B, duplicates on Cmd/Ctrl+D', () => {
    expect(timelineKey(key('KeyS'), null)).toEqual({ kind: 'split' });
    expect(timelineKey(key('KeyB', { metaKey: true }), 3)).toEqual({ kind: 'split' });
    expect(timelineKey(key('KeyB', { ctrlKey: true }), null)).toEqual({ kind: 'split' });
    expect(timelineKey(key('KeyD', { metaKey: true }), 3)).toEqual({ kind: 'duplicate' });
    // Taken even with nothing selected, or the browser would bookmark the page.
    expect(timelineKey(key('KeyD', { ctrlKey: true }), null)).toEqual({ kind: 'duplicate' });
    expect(timelineKey(key('KeyS', { shiftKey: true }), null)).toBeNull();
  });

  it('plays on Space and steps the playhead without a selection', () => {
    expect(timelineKey(key('Space'), null)).toEqual({ kind: 'play' });
    expect(timelineKey(key('ArrowRight'), null)).toEqual({ kind: 'step', deltaMs: FRAME_MS });
    expect(timelineKey(key('ArrowLeft', { shiftKey: true }), null)).toEqual({
      kind: 'step',
      deltaMs: -1_000
    });
    expect(timelineKey(key('ArrowUp'), null)).toEqual({ kind: 'join', direction: -1 });
    expect(timelineKey(key('Home'), null)).toEqual({ kind: 'seek', to: 'start' });
  });

  it('nudges a selected insert by 0.1 s, a second with Shift, the right edge with Alt', () => {
    expect(timelineKey(key('ArrowRight'), 3)).toEqual({
      kind: 'nudge',
      edge: 'move',
      deltaMs: 100
    });
    expect(timelineKey(key('ArrowLeft', { shiftKey: true }), 3)).toEqual({
      kind: 'nudge',
      edge: 'move',
      deltaMs: -1_000
    });
    expect(timelineKey(key('ArrowRight', { altKey: true }), 3)).toEqual({
      kind: 'nudge',
      edge: 'end',
      deltaMs: 100
    });
    // The hook is pinned to the start: either arrow moves its end.
    expect(timelineKey(key('ArrowLeft'), 'hook')).toEqual({
      kind: 'nudge',
      edge: 'end',
      deltaMs: -100
    });
    // Captions or music selected: an arrow still moves the playhead.
    expect(timelineKey(key('ArrowRight'), 'captions')).toMatchObject({ kind: 'step' });
  });

  it("goes by the key's place, so R is R on a Ukrainian layout", () => {
    expect(timelineKey({ code: 'KeyR', key: 'к' }, 2)).toEqual({ kind: 'reroll' });
    expect(timelineKey({ code: 'KeyR', key: 'R' }, 2)).toEqual({ kind: 'reroll' });
    expect(timelineKey({ code: 'KeyR', key: 'к' }, null)).toBeNull();
    expect(timelineKey({ code: 'KeyM', key: 'ь' }, null)).toEqual({ kind: 'mute' });
    expect(timelineKey({ code: 'KeyZ', key: 'я', metaKey: true }, null)).toEqual({ kind: 'undo' });
    expect(timelineKey({ code: 'KeyZ', key: 'я', metaKey: true, shiftKey: true }, null)).toEqual({
      kind: 'redo'
    });
    expect(timelineKey({ code: 'KeyY', key: 'н', ctrlKey: true }, null)).toEqual({ kind: 'redo' });
  });

  it('removes, zooms, fits and clears', () => {
    expect(timelineKey(key('Delete'), 4)).toEqual({ kind: 'remove' });
    expect(timelineKey(key('Backspace'), 'music')).toEqual({ kind: 'remove' });
    expect(timelineKey(key('Backspace'), 'captions')).toBeNull();
    expect(timelineKey(key('Backspace'), null)).toBeNull();
    expect(timelineKey(key('Equal', { shiftKey: true }), null)).toEqual({
      kind: 'zoom',
      direction: 1
    });
    expect(timelineKey(key('Minus'), null)).toEqual({ kind: 'zoom', direction: -1 });
    expect(timelineKey(key('Digit0'), null)).toEqual({ kind: 'fit' });
    expect(timelineKey(key('Escape'), 1)).toEqual({ kind: 'deselect' });
    expect(timelineKey(key('Escape'), null)).toBeNull();
    // ⌘ with a plus is the browser's own zoom.
    expect(timelineKey(key('Equal', { metaKey: true }), null)).toBeNull();
  });

  it('leaves the keys to a field, a slider, a menu or a dialog', () => {
    document.body.innerHTML =
      '<input id="a"><div role="slider" id="b"></div><div class="montage-ruler" role="slider" id="r"></div><button id="c"></button><div class="montage-strip"><button id="d"></button></div><div role="menu"><button id="m"></button></div>';
    const at = (id: string) => document.getElementById(id);
    expect(keyIsTheirs(at('a'), 'KeyR')).toBe(true);
    expect(keyIsTheirs(at('b'), 'ArrowRight')).toBe(true);
    expect(keyIsTheirs(at('r'), 'ArrowRight')).toBe(false);
    // Space plays whatever was clicked last; a button keeps it only for a person who walked to it.
    expect(keyIsTheirs(at('c'), 'Space')).toBe(false);
    expect(keyIsTheirs(at('c'), 'Space', true)).toBe(true);
    expect(keyIsTheirs(at('c'), 'KeyR', true)).toBe(false);
    // The strip's own blocks never keep Space, however the person came to them.
    expect(keyIsTheirs(at('d'), 'Space', true)).toBe(false);
    expect(keyIsTheirs(at('m'), 'KeyR')).toBe(true);
    document.body.insertAdjacentHTML('beforeend', '<div role="dialog"></div>');
    expect(keyIsTheirs(at('d'), 'Space')).toBe(true);
    document.body.innerHTML = '';
  });

  it('knows where one thing gives way to another', () => {
    const joins = joinsOf(
      [
        { startMs: 2_000, endMs: 4_000 },
        { startMs: 6_000, endMs: 8_000 }
      ],
      1_000,
      10_000
    );
    expect(joins).toEqual([0, 1_000, 2_000, 4_000, 6_000, 8_000, 10_000]);
    expect(neighbourJoin(joins, 4_000, 1)).toBe(6_000);
    expect(neighbourJoin(joins, 4_000, -1)).toBe(2_000);
    expect(neighbourJoin(joins, 4_300, -1)).toBe(4_000);
    expect(neighbourJoin(joins, 10_000, 1)).toBeNull();
  });
});

// ---------------------------------------------------------------- the component

const TOTAL = 60_000;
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

const facts = (key: string): ClipFacts => ({
  key,
  contentId: null,
  name: `name ${key}`,
  folder: 'A',
  durationMs: 20_000,
  width: null,
  height: null
});

const library: MediaLibrary = {
  facts: key => facts(key),
  url: () => null,
  tile: () => null,
  sprite: () => null,
  peaks: () => Promise.resolve(null),
  hold: () => undefined,
  renew: () => Promise.resolve(),
  subscribe: () => () => undefined
};

function fakeClock(): MontageClock & { moved: number[] } {
  let now = 0;
  const moved: number[] = [];
  return {
    moved,
    now: () => now,
    playing: () => false,
    subscribe: () => () => undefined,
    seek: ms => {
      now = ms;
      moved.push(ms);
    },
    play: () => undefined,
    pause: () => undefined
  };
}

const context: MontageContext = {
  totalMs: TOTAL,
  facts,
  clips: [],
  hooks: [],
  hookGapMs: 500
};

const start: MontageDoc = {
  placements: [placement(0, 5_000, 8_000), placement(1, 20_000, 24_000)],
  hook: null,
  hookText: '',
  music: null,
  voiceVolume: 1,
  musicVolume: 1,
  captions: 'classic',
  captionLayout: { scale: 1, y: null },
  tracks: { voiceMuted: false, insertsMuted: true, musicMuted: false, insertsHidden: false }
};

interface Probe {
  history: ReturnType<typeof historyOf>;
  selection: MontageSelection;
}

function Harness({ probe, clock }: { probe: Probe; clock: MontageClock }) {
  const [history, setHistory] = useState(() => historyOf(start));
  const [selection, setSelection] = useState<MontageSelection>(null);
  probe.history = history;
  probe.selection = selection;
  const edit = useCallback(
    (change: (doc: MontageDoc) => MontageDoc, live = false) =>
      setHistory(current => edited(current, change, live)),
    []
  );
  const settle = useCallback(() => setHistory(current => settled(current)), []);
  const actions = useMemo(
    () => ({
      canUndo: false,
      canRedo: false,
      undo: () => undefined,
      redo: () => undefined,
      reroll: () => undefined,
      remove: () => undefined,
      split: () => undefined,
      duplicate: () => undefined,
      replace: () => undefined,
      clipOf: () => null,
      dropClip: () => undefined,
      addMusic: null
    }),
    []
  );
  return (
    <Timeline
      doc={history.now}
      totalMs={TOTAL}
      mainKey="main"
      phrases={[]}
      places={null}
      context={context}
      library={library}
      clock={clock}
      selection={selection}
      onSelect={setSelection}
      edit={edit}
      settle={settle}
      actions={actions}
      clipDrag={createClipDrag()}
      active
    />
  );
}

describe('the timeline on a page', () => {
  beforeEach(() => {
    vi.stubGlobal('PointerEvent', MouseEvent);
    // jsdom has no layout: the strip is a thousand pixels wide, so a pixel is 60 ms.
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1_000);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const mount = () => {
    const probe: Probe = { history: historyOf(start), selection: null };
    const clock = fakeClock();
    const view = render(<Harness probe={probe} clock={clock} />);
    const body = (slot: number) =>
      view.container.querySelector<HTMLElement>(`[data-clip="${slot}"] .montage-clip-body`)!;
    return { probe, clock, view, body };
  };

  it('selects a clip on a press in its middle, and a press makes no history', () => {
    const { probe, body } = mount();
    fireEvent.pointerDown(body(1), { button: 0, clientX: 300, clientY: 40 });
    fireEvent.pointerUp(body(1), { button: 0, clientX: 300, clientY: 40 });
    expect(probe.selection).toBe(1);
    expect(probe.history.past).toHaveLength(0);
    fireEvent.pointerDown(body(0), { button: 0, clientX: 100, clientY: 12 });
    expect(probe.selection).toBe(0);
  });

  it('names a clip by its name and where it stands', () => {
    const { body } = mount();
    expect(body(0).getAttribute('aria-label')).toBe('name clip-0, 0:05.0–0:08.0');
  });

  it('is one step of history for one drag, however many moves it had', () => {
    const { probe, body } = mount();
    const target = body(1);
    fireEvent.pointerDown(target, { button: 0, clientX: 400, clientY: 40 });
    const before = probe.history.now.placements.find(item => item.slotIndex === 1)!.startMs;
    for (const x of [401, 410, 420, 430, 440])
      fireEvent.pointerMove(target, { clientX: x, clientY: 40 });
    expect(probe.history.past).toHaveLength(0);
    const live = probe.history.now.placements.find(item => item.slotIndex === 1)!.startMs;
    expect(live).toBeGreaterThan(before);
    fireEvent.pointerUp(target, { button: 0, clientX: 440, clientY: 40 });
    expect(probe.history.past).toHaveLength(1);
    expect(probe.history.anchor).toBeNull();
    expect(probe.history.now.placements.find(item => item.slotIndex === 1)!.startMs).toBe(live);
  });

  it('does not drag for a wobble of under 3 px', () => {
    const { probe, body } = mount();
    const target = body(1);
    fireEvent.pointerDown(target, { button: 0, clientX: 400, clientY: 40 });
    fireEvent.pointerMove(target, { clientX: 402, clientY: 41 });
    fireEvent.pointerUp(target, { button: 0, clientX: 402, clientY: 41 });
    expect(probe.history.past).toHaveLength(0);
    expect(probe.history.now).toBe(start);
  });

  it('puts a drag back on Escape and leaves no step behind', () => {
    const { probe, body } = mount();
    const target = body(1);
    fireEvent.pointerDown(target, { button: 0, clientX: 400, clientY: 40 });
    fireEvent.pointerMove(target, { clientX: 450, clientY: 40 });
    expect(probe.history.now).not.toBe(start);
    fireEvent.keyDown(window, { code: 'Escape', key: 'Escape' });
    fireEvent.pointerUp(target, { button: 0, clientX: 450, clientY: 40 });
    expect(probe.history.past).toHaveLength(0);
    expect(probe.history.now.placements).toEqual(start.placements);
  });

  it('nudges the selected insert on an arrow, and moves time on one when nothing is selected', () => {
    const { probe, body, clock } = mount();
    fireEvent.keyDown(window, { code: 'ArrowRight', key: 'ArrowRight' });
    expect(clock.moved.at(-1)).toBeCloseTo(FRAME_MS, 0);
    fireEvent.pointerDown(body(0), { button: 0, clientX: 100, clientY: 12 });
    fireEvent.keyDown(window, { code: 'ArrowRight', key: 'ArrowRight' });
    expect(probe.history.now.placements.find(item => item.slotIndex === 0)!.startMs).toBe(5_100);
    expect(probe.history.past).toHaveLength(1);
  });

  it('presses on the ruler move the playhead and do not clear the selection', () => {
    const { probe, view, body, clock } = mount();
    fireEvent.pointerDown(body(0), { button: 0, clientX: 100, clientY: 12 });
    const ruler = view.container.querySelector<HTMLElement>('.montage-ruler')!;
    fireEvent.pointerDown(ruler, { button: 0, clientX: 0, clientY: 5 });
    expect(clock.moved).toHaveLength(1);
    expect(probe.selection).toBe(0);
    const lane = view.container.querySelector<HTMLElement>('.montage-lane.is-inserts')!;
    fireEvent.pointerDown(lane, { button: 0, clientX: 0, clientY: 5 });
    expect(probe.selection).toBeNull();
  });

  const actions = {
    canUndo: false,
    canRedo: false,
    undo: () => undefined,
    redo: () => undefined,
    reroll: () => undefined,
    remove: () => undefined,
    split: () => undefined,
    duplicate: () => undefined,
    replace: () => undefined,
    clipOf: () => null,
    dropClip: () => undefined,
    addMusic: null
  };

  it('shows the hook beside the empty places that wait for inserts', () => {
    const view = render(
      <Timeline
        doc={{
          ...start,
          placements: [],
          hook: { clipKey: 'hook-1', durationMs: 2_000, offsetMs: 0 }
        }}
        totalMs={TOTAL}
        mainKey="main"
        phrases={[]}
        places={[
          { startMs: 5_000, endMs: 8_000 },
          { startMs: 20_000, endMs: 24_000 }
        ]}
        context={context}
        library={library}
        clock={fakeClock()}
        selection={null}
        onSelect={() => undefined}
        edit={() => undefined}
        settle={() => undefined}
        actions={actions}
        clipDrag={createClipDrag()}
        active
      />
    );
    expect(view.container.querySelectorAll('.montage-clip.is-place')).toHaveLength(2);
    expect(view.container.querySelector('[data-clip="hook"]')).not.toBeNull();
  });

  const finishedView = (over: Partial<React.ComponentProps<typeof Timeline>> = {}) =>
    render(
      <Timeline
        doc={start}
        totalMs={TOTAL}
        mainKey="main"
        phrases={[]}
        places={null}
        context={context}
        library={library}
        clock={fakeClock()}
        selection={null}
        onSelect={() => undefined}
        edit={() => undefined}
        settle={() => undefined}
        actions={actions}
        clipDrag={createClipDrag()}
        active
        {...over}
      />
    );

  it('marks only the inserts that share time with a stretch in doubt', () => {
    const view = finishedView({ finished: true, doubts: [{ startMs: 6_000, endMs: 6_500 }] });
    const doubt = (slot: number) =>
      view.container.querySelector(`[data-clip="${slot}"]`)!.getAttribute('data-doubt');
    expect(doubt(0)).toBe('true');
    expect(doubt(1)).toBeNull();
    expect(
      view.container.querySelector('[data-clip="0"] .montage-clip-body')!.getAttribute('aria-label')
    ).toContain('captions in doubt');
    // Touching is not sharing: a stretch that ends where the insert starts does not mark it.
    const edge = finishedView({ doubts: [{ startMs: 4_000, endMs: 5_000 }] });
    expect(edge.container.querySelectorAll('[data-doubt]')).toHaveLength(0);
  });

  it('has no lane or switch of captions when they are burned into the video', () => {
    const plain = finishedView();
    expect(plain.container.querySelector('.montage-lane.is-captions')).not.toBeNull();
    plain.unmount();
    const burned = finishedView({ finished: true });
    expect(burned.container.querySelector('.montage-lane.is-captions')).toBeNull();
    expect(burned.container.querySelectorAll('.montage-head')).toHaveLength(2);
  });

  it('draws a block’s wave in the microtask after it is drawn, not before', async () => {
    const bars = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      fillRect: bars,
      fillStyle: ''
    } as unknown as CanvasRenderingContext2D);
    const loud = { values: new Uint8Array(200).fill(200), perSecond: 10 };
    render(
      <Timeline
        doc={start}
        totalMs={TOTAL}
        mainKey="main"
        phrases={[]}
        places={null}
        context={context}
        library={{ ...library, peaks: () => Promise.resolve(loud) }}
        clock={fakeClock()}
        selection={null}
        onSelect={() => undefined}
        edit={() => undefined}
        settle={() => undefined}
        actions={actions}
        clipDrag={createClipDrag()}
        active
      />
    );
    // The peaks arrive, the blocks are laid out, and only then are the canvases resized and drawn.
    expect(bars).not.toHaveBeenCalled();
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(bars).toHaveBeenCalled();
  });

  it('draws no ruler and no blocks while there is no video', () => {
    const probe: Probe = { history: historyOf(start), selection: null };
    const view = render(
      <Timeline
        doc={start}
        totalMs={0}
        mainKey={null}
        phrases={[]}
        places={null}
        context={{ ...context, totalMs: 0 }}
        library={library}
        clock={fakeClock()}
        selection={null}
        onSelect={() => undefined}
        edit={() => undefined}
        settle={() => undefined}
        actions={{
          canUndo: false,
          canRedo: false,
          undo: () => undefined,
          redo: () => undefined,
          reroll: () => undefined,
          remove: () => undefined,
          split: () => undefined,
          duplicate: () => undefined,
          replace: () => undefined,
          clipOf: () => null,
          dropClip: () => undefined,
          addMusic: null
        }}
        clipDrag={createClipDrag()}
        active
      />
    );
    expect(probe.history.past).toHaveLength(0);
    expect(view.container.querySelector('.montage-clip')).toBeNull();
    expect(view.container.querySelector('.montage-tick')).toBeNull();
    expect(view.container.querySelector('.montage-ruler')?.getAttribute('role')).toBeNull();
  });
});
