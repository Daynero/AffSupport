// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InsertClip, InsertPlacement } from '@video-compressor/shared';
import {
  InsertsEditor,
  type InsertsEditorExport,
  type InsertsEditorProps,
  type InsertsEditorSource
} from '../apps/web/src/inserts/InsertsEditor';

/**
 * The last look before an inserts export (owner 2026-12-12): the timeline edits only move
 * numbers, every edit can be undone, and Export hands over exactly what was on screen —
 * the list, the volumes and the caption pictures drawn by the preview's own code.
 */

function placement(slotIndex: number, startMs: number, endMs: number): InsertPlacement {
  return {
    slotIndex,
    startMs,
    endMs,
    folder: 'гроші',
    kind: 'theme',
    clipKey: `a${slotIndex}`,
    clipOffsetMs: 0,
    loop: true,
    reused: false,
    zoom: 'none'
  };
}

const clips: InsertClip[] = [
  { key: 'a0', folder: 'гроші', durationMs: 20_000 },
  { key: 'a1', folder: 'гроші', durationMs: 20_000 },
  { key: 'b0', folder: 'гроші', durationMs: 20_000 }
];

function source(over: Partial<InsertsEditorSource> = {}): InsertsEditorSource {
  return {
    frame: { mainMs: 10_000, hookMs: 0 },
    width: 360,
    height: 640,
    mainUrl: 'blob:main',
    words: [
      { text: 'Лікарі', startMs: 500, endMs: 900 },
      { text: 'мовчать', startMs: 900, endMs: 1_400 }
    ],
    placements: [placement(0, 1_000, 3_000), placement(1, 5_000, 7_000)],
    clips,
    clipUrl: key => `blob:${key}`,
    hook: null,
    hookText: '',
    music: null,
    ...over
  };
}

const initial = {
  captions: 'karaoke' as const,
  captionLayout: { y: null, scale: 1 },
  voiceVolume: 1,
  musicVolume: 0.2
};

beforeEach(() => {
  localStorage.setItem('language', 'en');
  // jsdom has no media playback and no canvas; the preview must cope with both.
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function inserts() {
  return screen.getAllByRole('button', { name: /^гроші, /u });
}

const label = (index: number) => inserts()[index]!.getAttribute('aria-label');

function editor(over: Partial<InsertsEditorProps> = {}) {
  return render(
    <InsertsEditor
      source={source()}
      initial={initial}
      onExport={() => undefined}
      buildCaptions={() => ({ frames: [], segments: [] })}
      {...over}
    />
  );
}

/** The strip is 1000 px wide, so 100 px of pointer travel is a tenth of a 10 s voiceover. */
function wideStrip() {
  const lanes = document.querySelector('.inserts-timeline-lanes') as HTMLElement;
  vi.spyOn(lanes, 'getBoundingClientRect').mockReturnValue({
    left: 0,
    width: 1_000,
    top: 0,
    right: 1_000,
    bottom: 100,
    height: 100,
    x: 0,
    y: 0,
    toJSON: () => ({})
  });
}

describe('inserts editor', () => {
  it('draws the voice, the inserts and the music lanes, one block per insert', () => {
    render(<InsertsEditor source={source()} initial={initial} onExport={() => undefined} />);
    expect(screen.getByText('Voice')).toBeTruthy();
    expect(screen.getByText('No music')).toBeTruthy();
    expect(inserts()).toHaveLength(2);
    expect(label(0)).toBe('гроші, By topic, from 0:01.0, 2.0 s');
    expect(screen.getByText('Inserts: 2')).toBeTruthy();
    expect(screen.getByText('By topic')).toBeTruthy();
  });

  it('moves, removes and undoes from the keyboard', () => {
    render(<InsertsEditor source={source()} initial={initial} onExport={() => undefined} />);
    const first = inserts()[0];
    fireEvent.focus(first);
    fireEvent.keyDown(first, { key: 'ArrowRight', shiftKey: true });
    expect(inserts()[0].getAttribute('aria-label')).toBe('гроші, By topic, from 0:02.0, 2.0 s');
    fireEvent.keyDown(inserts()[0], { key: 'ArrowRight', altKey: true });
    expect(inserts()[0].getAttribute('aria-label')).toBe('гроші, By topic, from 0:02.0, 2.1 s');

    fireEvent.keyDown(inserts()[0], { key: 'Delete' });
    expect(inserts()).toHaveLength(1);
    expect(screen.getByText('Inserts: 1')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(inserts()).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(inserts()[0].getAttribute('aria-label')).toBe('гроші, By topic, from 0:01.0, 2.0 s');
  });

  it('drags an insert by the share of the strip the pointer travelled', () => {
    editor();
    wideStrip();
    const first = inserts()[0]!;
    fireEvent.pointerDown(first, { pointerId: 1, button: 0, clientX: 150 });
    fireEvent.pointerMove(first, { pointerId: 1, clientX: 250 });
    fireEvent.pointerUp(first, { pointerId: 1, clientX: 250 });
    expect(label(0)).toBe('гроші, By topic, from 0:02.0, 2.0 s');
  });

  it('undoes a whole drag in one step, however many moves it took', () => {
    editor();
    wideStrip();
    const first = inserts()[0]!;
    fireEvent.pointerDown(first, { pointerId: 1, button: 0, clientX: 150 });
    for (const x of [160, 180, 200, 230, 250])
      fireEvent.pointerMove(first, { pointerId: 1, clientX: x });
    fireEvent.pointerUp(first, { pointerId: 1, clientX: 250 });
    expect(label(0)).toBe('гроші, By topic, from 0:02.0, 2.0 s');
    const undo = screen.getByRole('button', { name: 'Undo' });
    fireEvent.click(undo);
    expect(label(0)).toBe('гроші, By topic, from 0:01.0, 2.0 s');
    expect(undo.hasAttribute('disabled') || undo.getAttribute('aria-disabled') === 'true').toBe(
      true
    );
  });

  it('leaves no step for a drag or a key that changed nothing', () => {
    editor();
    wideStrip();
    const first = inserts()[0]!;
    fireEvent.pointerDown(first, { pointerId: 1, button: 0, clientX: 150 });
    fireEvent.pointerMove(first, { pointerId: 1, clientX: 250 });
    fireEvent.pointerMove(first, { pointerId: 1, clientX: 150 });
    fireEvent.pointerUp(first, { pointerId: 1, clientX: 150 });
    // Already at the start of the video: a nudge left has nowhere to go.
    fireEvent.keyDown(inserts()[0]!, { key: 'ArrowLeft', shiftKey: true });
    fireEvent.keyDown(inserts()[0]!, { key: 'ArrowLeft', shiftKey: true });
    expect(label(0)).toBe('гроші, By topic, from 0:00.0, 2.0 s');
    // One step: the first nudge. The drag that came back and the blocked nudge left none.
    const undo = screen.getByRole('button', { name: 'Undo' });
    fireEvent.click(undo);
    expect(label(0)).toBe('гроші, By topic, from 0:01.0, 2.0 s');
    expect(undo.hasAttribute('disabled') || undo.getAttribute('aria-disabled') === 'true').toBe(
      true
    );
  });

  it('redoes with the buttons and with Mod+Shift+Z or Ctrl+Y', () => {
    editor();
    fireEvent.keyDown(inserts()[0]!, { key: 'ArrowRight', shiftKey: true });
    fireEvent.keyDown(window, { key: 'z', code: 'KeyZ', ctrlKey: true });
    expect(label(0)).toBe('гроші, By topic, from 0:01.0, 2.0 s');
    fireEvent.keyDown(window, { key: 'Z', code: 'KeyZ', metaKey: true, shiftKey: true });
    expect(label(0)).toBe('гроші, By topic, from 0:02.0, 2.0 s');
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    fireEvent.keyDown(window, { key: 'н', code: 'KeyY', ctrlKey: true });
    expect(label(0)).toBe('гроші, By topic, from 0:02.0, 2.0 s');
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    fireEvent.click(screen.getByRole('button', { name: 'Redo' }));
    expect(label(0)).toBe('гроші, By topic, from 0:02.0, 2.0 s');
  });

  it('plays on Space, and leaves the keys to a field that has them', () => {
    const { rerender } = editor();
    fireEvent.keyDown(inserts()[0]!, { key: 'ArrowRight', shiftKey: true });
    const field = document.createElement('input');
    document.body.append(field);
    fireEvent.keyDown(field, { key: 'z', code: 'KeyZ', ctrlKey: true });
    fireEvent.keyDown(field, { key: ' ' });
    expect(label(0)).toBe('гроші, By topic, from 0:02.0, 2.0 s');
    expect(screen.getByRole('button', { name: 'Play' })).toBeTruthy();
    field.remove();

    fireEvent.keyDown(document.body, { key: ' ' });
    expect(screen.getByRole('button', { name: 'Pause' })).toBeTruthy();
    // Out of sight: playback stops and the keys are left alone.
    rerender(
      <InsertsEditor
        source={source()}
        initial={initial}
        onExport={() => undefined}
        active={false}
      />
    );
    expect(screen.getByRole('button', { name: 'Play' })).toBeTruthy();
    fireEvent.keyDown(document.body, { key: 'z', code: 'KeyZ', ctrlKey: true });
    expect(label(0)).toBe('гроші, By topic, from 0:02.0, 2.0 s');
  });

  it('after a removal selects the neighbour and says how to bring it back', () => {
    editor();
    fireEvent.focus(inserts()[0]!);
    fireEvent.keyDown(inserts()[0]!, { key: 'Delete' });
    expect(inserts()).toHaveLength(1);
    expect(document.activeElement).toBe(inserts()[0]);
    expect(inserts()[0]!.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByText('Removed the "гроші" insert. Ctrl+Z brings it back.')).toBeTruthy();
  });

  it('moves the playhead with its own keys', () => {
    editor();
    const ruler = screen.getByRole('slider', { name: 'Playhead position' });
    fireEvent.keyDown(ruler, { key: 'ArrowRight', shiftKey: true });
    expect(ruler.getAttribute('aria-valuetext')).toBe('0:05.0 of 0:10.0');
    fireEvent.keyDown(ruler, { key: 'End' });
    expect(ruler.getAttribute('aria-valuenow')).toBe('10000');
    // Selecting an insert while paused shows its first frame.
    fireEvent.focus(inserts()[1]!);
    expect(ruler.getAttribute('aria-valuenow')).toBe('5000');
  });

  it('swaps the selected insert for another clip of its folder', async () => {
    const exported = vi.fn<(result: InsertsEditorExport) => void>();
    render(
      <InsertsEditor
        source={source()}
        initial={initial}
        onExport={exported}
        buildCaptions={() => ({ frames: [], segments: [] })}
      />
    );
    fireEvent.focus(inserts()[0]!);
    fireEvent.click(screen.getByRole('button', { name: 'Swap clip' }));
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    await waitFor(() => expect(exported).toHaveBeenCalled());
    const result = exported.mock.calls[0]![0];
    expect(result.placements[0]!.clipKey).not.toBe('a0');
    expect(result.placements[0]).toMatchObject({ startMs: 1_000, endMs: 3_000 });
  });

  it('exports the list, the volumes and the caption pictures that were on screen', async () => {
    const exported = vi.fn<(result: InsertsEditorExport) => void>();
    const buildCaptions = vi.fn(() => ({ frames: [new Uint8Array([1])], segments: [] }));
    render(
      <InsertsEditor
        source={source()}
        initial={initial}
        onExport={exported}
        buildCaptions={buildCaptions}
      />
    );
    fireEvent.keyDown(inserts()[1]!, { key: 'Delete' });
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    await waitFor(() => expect(exported).toHaveBeenCalled());
    expect(buildCaptions).toHaveBeenCalledTimes(1);
    const [cues, totalMs, options] = buildCaptions.mock.calls[0] as unknown as [
      { words: string[] }[],
      number,
      { style: string; width: number; height: number }
    ];
    expect(totalMs).toBe(10_000);
    expect(options).toMatchObject({ style: 'karaoke', width: 360, height: 640 });
    expect(cues.length).toBe(2);
    const result = exported.mock.calls[0]![0];
    expect(result.placements).toHaveLength(1);
    expect(result).toMatchObject({ captionStyle: 'karaoke', voiceVolume: 1, musicVolume: 0.2 });
    expect(result.captionTrack?.frames).toHaveLength(1);
  });

  it('exports no caption pictures when captions are off and there is no hook line', async () => {
    const exported = vi.fn<(result: InsertsEditorExport) => void>();
    const buildCaptions = vi.fn(() => ({ frames: [], segments: [] }));
    render(
      <InsertsEditor
        source={source()}
        initial={{ ...initial, captions: 'none' }}
        onExport={exported}
        buildCaptions={buildCaptions}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    await waitFor(() => expect(exported).toHaveBeenCalled());
    expect(buildCaptions).not.toHaveBeenCalled();
    expect(exported.mock.calls[0]![0].captionTrack).toBeNull();
  });

  it('shows the hook in front of the voice and the music under it', () => {
    render(
      <InsertsEditor
        source={source({
          frame: { mainMs: 10_000, hookMs: 2_000 },
          hook: { mode: 'prepend', durationMs: 2_000, offsetMs: 0, url: 'blob:hook' },
          hookText: 'Лікарі мовчать',
          music: { url: 'blob:music', name: 'lofi.mp3', offsetMs: 0, durationMs: 4_000 }
        })}
        initial={initial}
        onExport={() => undefined}
      />
    );
    expect(screen.getByText('Hook')).toBeTruthy();
    expect(screen.getByText('lofi.mp3')).toBeTruthy();
    expect(inserts()[0].getAttribute('aria-label')).toBe('гроші, By topic, from 0:03.0, 2.0 s');
  });
  it('says so when a folder has no other clip to swap in', () => {
    editor({ source: source({ clips: [{ key: 'a0', folder: 'гроші', durationMs: 20_000 }] }) });
    fireEvent.focus(inserts()[0]!);
    fireEvent.click(screen.getByRole('button', { name: 'Swap clip' }));
    expect(screen.getByText('No other clip in "гроші"')).toBeTruthy();
  });

  it('draws a hook over the voice and dims the inserts it hides', () => {
    editor({
      source: source({
        hook: { mode: 'cover', durationMs: 2_000, offsetMs: 0, url: 'blob:hook' }
      })
    });
    expect(screen.getByText('Hook over voice')).toBeTruthy();
    expect(inserts()[0]!.getAttribute('title')).toBe('Hidden under the hook');
    expect(inserts()[0]!.closest('.is-under-hook')).toBeTruthy();
    expect(inserts()[1]!.closest('.is-under-hook')).toBeNull();
  });

  it('says how the export went, and when the cut changed after it', async () => {
    const exported = vi.fn();
    const { rerender } = editor({ onExport: exported });
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    await waitFor(() => expect(exported).toHaveBeenCalled());
    const props = {
      source: source(),
      initial,
      onExport: exported,
      buildCaptions: () => ({ frames: [], segments: [] })
    };
    rerender(<InsertsEditor {...props} exportStatus={{ state: 'running' }} />);
    expect(screen.getByRole('button', { name: /Export/u }).getAttribute('aria-busy')).toBe('true');
    rerender(<InsertsEditor {...props} exportStatus={{ state: 'done', name: 'cut-1.mp4' }} />);
    expect(screen.getByText('Saved: cut-1.mp4')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Export again' })).toBeTruthy();
    expect(screen.queryByText(/Changed since the export/u)).toBeNull();
    fireEvent.keyDown(inserts()[0]!, { key: 'ArrowRight' });
    expect(screen.getByText(/Changed since the export/u)).toBeTruthy();
    rerender(
      <InsertsEditor {...props} exportStatus={{ state: 'failed', message: 'Render failed.' }} />
    );
    expect(screen.getByRole('alert').textContent).toContain('Render failed.');
  });

  it('shows an error, not a frozen button, when the captions cannot be drawn', async () => {
    const exported = vi.fn();
    editor({
      onExport: exported,
      buildCaptions: () => {
        throw new Error('CANVAS_UNAVAILABLE');
      }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
    expect(screen.getByRole('alert').textContent).toContain("Couldn't prepare the captions");
    expect(exported).not.toHaveBeenCalled();
  });

  it('writes times and lengths with the decimal mark of the language', () => {
    localStorage.setItem('language', 'uk');
    editor();
    expect(label(0)).toBe('гроші, За темою, з 0:01,0, 2,0 с');
  });

  it('shows the volume, says what is heard only in the export, and hides what does not apply', () => {
    editor({ initial: { ...initial, captions: 'none', voiceVolume: 1.5 } });
    expect(screen.getByText('Voice volume · 150%')).toBeTruthy();
    expect(screen.getByText('Above 100% is heard only in the export')).toBeTruthy();
    expect(screen.queryByText(/Music volume/u)).toBeNull();
    expect(screen.queryByText('Caption size')).toBeNull();
  });
});
