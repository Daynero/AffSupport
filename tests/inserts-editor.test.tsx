// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
    frame: { mainMs: 10_000 },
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
    hooks: [],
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

const hookClips: InsertClip[] = [
  { key: 'h0', folder: 'хуки', durationMs: 8_000 },
  { key: 'h1', folder: 'хуки', durationMs: 2_500, hints: { startMs: 1_000 } }
];

/** A hook over the first 2 s, and the inserts after it. */
function hooked(over: Partial<InsertsEditorSource> = {}): InsertsEditorSource {
  return source({
    placements: [placement(0, 3_000, 4_000), placement(1, 5_000, 7_000)],
    hook: { clipKey: 'h0', durationMs: 2_000, offsetMs: 0, folder: 'хуки' },
    hooks: hookClips,
    ...over
  });
}

const hookBlock = () => screen.getByRole('button', { name: /^хуки, Hook, /u });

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
    expect(screen.getByRole('group', { name: 'Voice' })).toBeTruthy();
    expect(screen.getByText('No music')).toBeTruthy();
    expect(inserts()).toHaveLength(2);
    expect(label(0)).toBe('гроші, By topic, from 0:01.0, 2.0 s');
    for (const insert of inserts()) {
      expect(insert.title).toContain('гроші');
      expect(insert.querySelector('canvas[aria-hidden="true"]')).toBeTruthy();
      expect(insert.textContent).toBe('');
    }
    // The voice lane reads what is said; nothing on it can be pressed.
    const voice = screen.getByRole('group', { name: 'Voice' });
    expect(voice.textContent).toBe('Лікарі мовчать');
    expect(voice.querySelector('button')).toBeNull();
    expect(screen.getByRole('group', { name: 'Music' }).textContent).toBe('No music');
  });

  it('runs the cut from one transport bar, and shows the selected insert beside the preview', () => {
    editor();
    const bar = screen.getByRole('toolbar', { name: 'Editing' });
    for (const name of ['Play', 'Undo', 'Redo', 'Export'])
      expect(within(bar).getByRole('button', { name })).toBeTruthy();
    expect(within(bar).getByRole('slider', { name: 'Timeline scale' })).toBeTruthy();
    expect(within(bar).getByText('0:00.0 / 0:10.0')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Selected insert' })).toBeNull();
    fireEvent.focus(inserts()[1]!);
    const inspector = screen
      .getByRole('heading', { name: 'Selected insert' })
      .closest('aside') as HTMLElement;
    expect(within(inspector).getByText('гроші · 0:05.0–0:07.0, 2.0 s')).toBeTruthy();
    expect(within(inspector).getByRole('button', { name: 'Another clip' })).toBeTruthy();
    expect(within(inspector).getByRole('button', { name: 'Remove' })).toBeTruthy();
    // The choice is said aloud too.
    expect(screen.getByText('Selected insert: гроші, 0:05.0–0:07.0')).toBeTruthy();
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
    expect(
      screen.getByText('Removed the "гроші" insert. Ctrl+Z (⌘Z) brings it back.')
    ).toBeTruthy();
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

  it('cycles through reused clips and compares at the selected time on pause', () => {
    const jump = vi.fn();
    editor({
      source: source({
        placements: [placement(0, 1000, 3000), { ...placement(1, 5000, 7000), clipKey: 'a0' }]
      }),
      compare: { number: 2, jump }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Reused · 1' }));
    expect(inserts()[1].getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Compare with #2' }));
    expect(jump).toHaveBeenCalledWith(5000);
  });

  it('previews only available clips and commits a choice in one undoable step', async () => {
    const edited = vi.fn();
    editor({
      source: source({
        clipUrl: k => (k === 'a1' ? null : 'blob:' + k),
        clipName: k => k + '.mp4'
      }),
      onEdit: edited
    });
    const first = screen.getByRole('button', { name: /^a0.mp4/ });
    fireEvent.focus(first);
    fireEvent.click(screen.getByRole('button', { name: 'Choose clip' }));
    const modal = within(await screen.findByRole('dialog'));
    expect(modal.queryByText('a1.mp4')).toBeNull();
    fireEvent.click(modal.getByRole('button', { name: 'Preview segment' }));
    fireEvent.click(modal.getByRole('button', { name: 'Replace' }));
    await waitFor(() => expect(edited.mock.lastCall?.[0].cut.placements[0].clipKey).toBe('b0'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(edited.mock.lastCall?.[0].cut.placements[0].clipKey).toBe('a0'));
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
    fireEvent.click(screen.getByRole('button', { name: 'Another clip' }));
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

  it('says so when a folder has no other clip to swap in', () => {
    editor({ source: source({ clips: [{ key: 'a0', folder: 'гроші', durationMs: 20_000 }] }) });
    fireEvent.focus(inserts()[0]!);
    fireEvent.click(screen.getByRole('button', { name: 'Another clip' }));
    expect(screen.getByText('No other clip in "гроші"')).toBeTruthy();
  });

  it('draws the hook as the first block of the inserts lane, and the voice alone on its lane', () => {
    editor({
      source: hooked({
        music: { url: 'blob:music', name: 'lofi.mp3', offsetMs: 0, durationMs: 4_000 }
      })
    });
    const block = hookBlock();
    expect(block.closest('.inserts-timeline-lane.is-inserts')).toBeTruthy();
    expect(block.closest('.is-hook')).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Voice' }).querySelector('button')).toBeNull();
    expect(screen.getByText('lofi.mp3')).toBeTruthy();
    // The hook moves nothing: the inserts keep the voiceover's own time.
    expect(label(0)).toBe('гроші, By topic, from 0:03.0, 1.0 s');
    const legend = document.querySelector('.inserts-timeline-legend')!;
    expect(legend.textContent).toBe('HookBy topic');
    expect(legend.querySelector('.inserts-timeline-swatch.is-hook')).toBeTruthy();
    expect(
      screen.getByRole('slider', { name: 'Playhead position' }).getAttribute('aria-valuemax')
    ).toBe('10000');
  });

  it('selects the hook like an insert and stretches its end, pushing the inserts later', () => {
    editor({ source: hooked() });
    fireEvent.focus(hookBlock());
    expect(hookBlock().getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByText('Hook · 0:00.0–0:02.0, 2.0 s')).toBeTruthy();
    fireEvent.keyDown(hookBlock(), { key: 'ArrowRight', shiftKey: true });
    expect(hookBlock().getAttribute('aria-label')).toBe('хуки, Hook, from 0:00.0, 3.0 s');
    // The hook is not capped by the first insert: it pushes the inserts later instead.
    fireEvent.keyDown(hookBlock(), { key: 'ArrowRight' });
    expect(hookBlock().getAttribute('aria-label')).toBe('хуки, Hook, from 0:00.0, 3.1 s');
    for (let i = 0; i < 4; i += 1)
      fireEvent.keyDown(hookBlock(), { key: 'ArrowLeft', shiftKey: true });
    expect(hookBlock().getAttribute('aria-label')).toBe('хуки, Hook, from 0:00.0, 0.5 s');
    // Undo walks back through each step; the blocked ones left none.
    fireEvent.keyDown(window, { key: 'z', code: 'KeyZ', ctrlKey: true });
    fireEvent.keyDown(window, { key: 'z', code: 'KeyZ', ctrlKey: true });
    fireEvent.keyDown(window, { key: 'z', code: 'KeyZ', ctrlKey: true });
    expect(hookBlock().getAttribute('aria-label')).toBe('хуки, Hook, from 0:00.0, 3.1 s');
  });

  it('drags the hook’s end, as one step to undo', () => {
    editor({ source: hooked() });
    wideStrip();
    fireEvent.focus(hookBlock());
    const edge = hookBlock().parentElement!.querySelector('.inserts-timeline-edge.is-end')!;
    expect(hookBlock().parentElement!.querySelector('.is-start')).toBeNull();
    fireEvent.pointerDown(edge, { pointerId: 1, button: 0, clientX: 200 });
    for (const x of [220, 250, 300]) fireEvent.pointerMove(edge, { pointerId: 1, clientX: x });
    fireEvent.pointerUp(edge, { pointerId: 1, clientX: 300 });
    expect(hookBlock().getAttribute('aria-label')).toBe('хуки, Hook, from 0:00.0, 3.0 s');
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(hookBlock().getAttribute('aria-label')).toBe('хуки, Hook, from 0:00.0, 2.0 s');
  });

  it('keeps the inserts after the hook', () => {
    editor({ source: hooked() });
    fireEvent.keyDown(inserts()[0]!, { key: 'ArrowLeft', shiftKey: true });
    fireEvent.keyDown(inserts()[0]!, { key: 'ArrowLeft', shiftKey: true });
    expect(label(0)).toBe('гроші, By topic, from 0:02.0, 1.0 s');
  });

  it('swaps the hook for another one from its pool, or says there is none', async () => {
    const exported = vi.fn<(result: InsertsEditorExport) => void>();
    editor({ source: hooked(), onExport: exported });
    fireEvent.focus(hookBlock());
    fireEvent.click(screen.getByRole('button', { name: 'Another clip' }));
    expect(screen.queryByText(/No other clip/u)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    await waitFor(() => expect(exported).toHaveBeenCalled());
    // The other hook's note starts it 1 s in, and it is only 2.5 s long: what is left of it.
    expect(exported.mock.calls[0]![0].hook).toEqual({
      clipKey: 'h1',
      durationMs: 1_500,
      offsetMs: 1_000,
      volume: 0
    });
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(hookBlock().getAttribute('aria-label')).toBe('хуки, Hook, from 0:00.0, 2.0 s');

    cleanup();
    editor({ source: hooked({ hooks: [hookClips[0]!] }) });
    fireEvent.focus(hookBlock());
    fireEvent.click(screen.getByRole('button', { name: 'Another clip' }));
    expect(screen.getByText('No other clip in "хуки"')).toBeTruthy();
  });

  it('removes the hook for this variation, its line with it, and brings both back on undo', async () => {
    const exported = vi.fn<(result: InsertsEditorExport) => void>();
    const buildCaptions = vi.fn(() => ({ frames: [], segments: [] }));
    editor({
      source: hooked({ hookText: 'Що далі' }),
      initial: { ...initial, captions: 'none' },
      onExport: exported,
      buildCaptions
    });
    fireEvent.focus(hookBlock());
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    expect(screen.queryByRole('button', { name: /^хуки, /u })).toBeNull();
    expect(screen.getByText('Removed the "Hook" insert. Ctrl+Z (⌘Z) brings it back.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    await waitFor(() => expect(exported).toHaveBeenCalledTimes(1));
    expect(exported.mock.calls[0]![0]).toMatchObject({ hook: null, captionTrack: null });

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(hookBlock()).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Export/u }));
    await waitFor(() => expect(exported).toHaveBeenCalledTimes(2));
    expect(exported.mock.calls[1]![0].hook).toEqual({
      clipKey: 'h0',
      durationMs: 2_000,
      offsetMs: 0,
      volume: 0
    });
    // The hook's line shows over the hook's own seconds.
    const [cues] = buildCaptions.mock.calls[0] as unknown as [
      { kind: string; startMs: number; endMs: number }[]
    ];
    expect(cues).toEqual([expect.objectContaining({ kind: 'hook', startMs: 0, endMs: 2_000 })]);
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
    expect(screen.getByText('Rendering on this computer and saving to the space…')).toBeTruthy();
    rerender(<InsertsEditor {...props} exportStatus={{ state: 'done', name: 'cut-1.mp4' }} />);
    expect(screen.getByText('Saved: cut-1.mp4')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Saved: cut-1.mp4' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Export again' })).toBeTruthy();
    expect(screen.queryByText(/Changed since the export/u)).toBeNull();
    fireEvent.keyDown(inserts()[0]!, { key: 'ArrowRight' });
    expect(screen.getByText(/Changed since the export/u)).toBeTruthy();
    // Where it was saved, one press away.
    rerender(
      <InsertsEditor
        {...props}
        exportStatus={{ state: 'done', name: 'cut-1.mp4', href: '/team/s/explorer?folder=f' }}
      />
    );
    expect(screen.getByRole('link', { name: 'Saved: cut-1.mp4' }).getAttribute('href')).toBe(
      '/team/s/explorer?folder=f'
    );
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

  it('has no volume slider: the volumes are lines on the clips, and what does not apply is hidden', () => {
    editor({ initial: { ...initial, captions: 'none', voiceVolume: 1.5 } });
    expect(screen.queryByText(/Voice volume/u)).toBeNull();
    const lines = screen.getAllByRole('slider', { name: 'Clip volume' });
    expect(lines.some(line => line.getAttribute('aria-valuenow') === '150')).toBe(true);
    expect(screen.queryByText('Caption size')).toBeNull();
  });

  it('moves a volume line by keys and puts it back to 100% on a double click', () => {
    editor();
    const line = screen.getAllByRole('slider', { name: 'Clip volume' })[0]!;
    expect(line.getAttribute('aria-valuenow')).toBe('100');
    fireEvent.keyDown(line, { key: 'ArrowUp' });
    expect(line.getAttribute('aria-valuenow')).toBe('105');
    fireEvent.doubleClick(line);
    expect(line.getAttribute('aria-valuenow')).toBe('100');
  });
});
