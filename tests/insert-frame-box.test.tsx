// @vitest-environment jsdom
import React, { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InsertFrame } from '@video-compressor/shared';
import { FrameBox } from '../apps/web/src/studio/preview/FrameBox';
import { withFrame } from '../apps/web/src/studio/montage/document';
import type {
  MontageClock,
  MontageDoc,
  MontageSelection,
  PreviewOverlay
} from '../apps/web/src/studio/montage/types';

/*
 * The box on the picture: a press picks the clip that is on screen, a press beside it lets go,
 * a drag moves or sizes the clip live and ends as one step, and Escape puts the box back.
 */

const PICTURE = { width: 400, height: 800 };

beforeEach(() => {
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: PICTURE.width,
    bottom: PICTURE.height,
    ...PICTURE,
    toJSON: () => ({})
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const clock = (ms: number): MontageClock => ({
  now: () => ms,
  playing: () => false,
  subscribe: () => () => undefined,
  seek: () => undefined,
  play: () => undefined,
  pause: () => undefined
});

const overlay = (id: string, frame?: InsertFrame): PreviewOverlay => ({
  id,
  key: `clip-${id}`,
  startMs: id === 'hook' ? 0 : 5_000,
  endMs: id === 'hook' ? 3_000 : 9_000,
  offsetMs: 0,
  zoom: 'none',
  volume: 1,
  ...(frame ? { frame } : {})
});

const baseDoc = (frame?: InsertFrame): MontageDoc => ({
  placements: [
    {
      slotIndex: 0,
      startMs: 5_000,
      endMs: 9_000,
      folder: 'A',
      kind: 'fill',
      clipKey: 'clip-0',
      clipOffsetMs: 0,
      loop: false,
      reused: false,
      zoom: 'none',
      ...(frame ? { frame } : {})
    }
  ],
  hook: null,
  hookText: '',
  music: null,
  voiceVolume: 1,
  musicVolume: 1,
  captions: 'classic',
  captionLayout: { scale: 1, y: null },
  tracks: { voiceMuted: false, insertsMuted: false, musicMuted: false, insertsHidden: false }
});

/** The box on a document it edits, with what the editor would be told written down. */
function Harness({
  at = 6_000,
  start,
  selected = 0
}: {
  at?: number;
  start?: InsertFrame;
  selected?: MontageSelection;
}) {
  const [doc, setDoc] = useState(baseDoc(start));
  const [selection, setSelection] = useState<MontageSelection>(selected);
  const overlays = doc.placements.map(item => overlay(String(item.slotIndex), item.frame));
  return (
    <>
      <output data-testid="frame">{JSON.stringify(doc.placements[0]?.frame ?? null)}</output>
      <output data-testid="selection">{String(selection)}</output>
      <FrameBox
        clock={clock(at)}
        overlays={overlays}
        selection={selection}
        onSelect={setSelection}
        edit={(change, live) => {
          log.edits.push(live === true);
          setDoc(change);
        }}
        settle={() => log.settled++}
        ratio={PICTURE.width / PICTURE.height}
        nameOf={key => `name of ${key}`}
      />
    </>
  );
}

const log = { edits: [] as boolean[], settled: 0 };
beforeEach(() => {
  log.edits = [];
  log.settled = 0;
});

const layer = () => document.querySelector<HTMLElement>('.montage-frame-layer')!;
const frameNow = () => JSON.parse(screen.getByTestId('frame').textContent!) as InsertFrame | null;

describe('the box on the picture', () => {
  it('draws the box and its four corners around the chosen clip on screen, and names the group', () => {
    render(<Harness />);
    expect(screen.getByRole('group', { name: 'name of clip-0' })).toBeTruthy();
    expect(document.querySelectorAll('[data-corner]')).toHaveLength(4);
  });

  it('draws nothing while the clip is not on screen, or when it is not the chosen one', () => {
    const { unmount } = render(<Harness at={1_000} />);
    expect(screen.queryByRole('group')).toBeNull();
    unmount();
    render(<Harness selected={null} />);
    expect(screen.queryByRole('group')).toBeNull();
  });

  it('picks the clip a press lands on, and lets go with a press beside it', () => {
    render(<Harness selected={null} start={{ scale: 0.5, x: 0, y: 0 }} />);
    fireEvent.pointerDown(layer(), { button: 0, pointerId: 1, clientX: 10, clientY: 10 });
    expect(screen.getByTestId('selection').textContent).toBe('null');
    fireEvent.pointerDown(layer(), { button: 0, pointerId: 1, clientX: 200, clientY: 400 });
    fireEvent.pointerUp(layer(), { pointerId: 1 });
    expect(screen.getByTestId('selection').textContent).toBe('0');
    fireEvent.pointerDown(layer(), { button: 0, pointerId: 1, clientX: 10, clientY: 10 });
    expect(screen.getByTestId('selection').textContent).toBe('null');
  });

  it('moves live, ends as one step, and holds to the middle unless Alt is down', () => {
    render(<Harness />);
    fireEvent.pointerDown(layer(), { button: 0, pointerId: 1, clientX: 200, clientY: 400 });
    fireEvent.pointerMove(layer(), { pointerId: 1, clientX: 200 + 80, clientY: 400 + 160 });
    expect(frameNow()).toEqual({ scale: 1, x: 0.2, y: 0.2 });
    // A few pixels from the middle of the picture: it sticks, on that axis only.
    fireEvent.pointerMove(layer(), { pointerId: 1, clientX: 203, clientY: 400 + 80 });
    expect(frameNow()).toEqual({ scale: 1, x: 0, y: 0.1 });
    fireEvent.pointerMove(layer(), { pointerId: 1, clientX: 203, clientY: 400 + 80, altKey: true });
    expect(frameNow()?.x).toBe(0.0075);
    expect(log.settled).toBe(0);
    fireEvent.pointerUp(layer(), { pointerId: 1 });
    expect(log.settled).toBe(1);
    expect(log.edits.every(live => live)).toBe(true);
  });

  it('treats a press that barely moved as a click: nothing is edited', () => {
    render(<Harness />);
    fireEvent.pointerDown(layer(), { button: 0, pointerId: 1, clientX: 200, clientY: 400 });
    fireEvent.pointerMove(layer(), { pointerId: 1, clientX: 201, clientY: 401 });
    fireEvent.pointerUp(layer(), { pointerId: 1 });
    expect(log.edits).toEqual([]);
    expect(log.settled).toBe(0);
  });

  it('sizes from the middle of the box by the pointer’s distance, and sticks to the whole', () => {
    render(<Harness start={{ scale: 0.5, x: 0, y: 0 }} />);
    const corner = document.querySelector<HTMLElement>('[data-corner="se"]')!;
    // The box's middle is the picture's; the corner starts 100 and 200 away from it.
    fireEvent.pointerDown(corner, { button: 0, pointerId: 1, clientX: 300, clientY: 600 });
    fireEvent.pointerMove(corner, { pointerId: 1, clientX: 350, clientY: 700 });
    expect(frameNow()).toEqual({ scale: 0.75, x: 0, y: 0 });
    // Twice as far as it started is the whole picture again, and then there is no frame to keep.
    fireEvent.pointerMove(corner, { pointerId: 1, clientX: 403, clientY: 797 });
    expect(frameNow()).toBeNull();
    fireEvent.pointerUp(corner, { pointerId: 1 });
    expect(log.settled).toBe(1);
  });

  it('puts the frame back with Escape, in one step', () => {
    render(<Harness start={{ scale: 0.5, x: 0.1, y: 0.1 }} />);
    fireEvent.pointerDown(layer(), { button: 0, pointerId: 1, clientX: 200, clientY: 400 });
    fireEvent.pointerMove(layer(), { pointerId: 1, clientX: 260, clientY: 460 });
    expect(frameNow()?.x).not.toBe(0.1);
    fireEvent.keyDown(window, { code: 'Escape' });
    expect(frameNow()).toEqual({ scale: 0.5, x: 0.1, y: 0.1 });
    expect(log.settled).toBe(1);
    fireEvent.pointerUp(layer(), { pointerId: 1 });
    expect(log.settled).toBe(1);
  });

  it('is the same arithmetic as the document’s own operation', () => {
    const frame = { scale: 2, x: 0.25, y: 0 };
    expect(withFrame(baseDoc(), 0, frame).placements[0]?.frame).toEqual(frame);
  });
});
