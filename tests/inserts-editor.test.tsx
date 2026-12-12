// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InsertClip, InsertPlacement } from '@video-compressor/shared';
import {
  InsertsEditor,
  type InsertsEditorExport,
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
  return screen.getAllByRole('button', { name: /гроші, from/u });
}

describe('inserts editor', () => {
  it('draws the voice, the inserts and the music lanes, one block per insert', () => {
    render(<InsertsEditor source={source()} initial={initial} onExport={() => undefined} />);
    expect(screen.getByText('Voice')).toBeTruthy();
    expect(screen.getByText('No music')).toBeTruthy();
    expect(inserts()).toHaveLength(2);
    expect(inserts()[0].getAttribute('aria-label')).toBe('гроші, from 0:01.0, 2.0 s');
    expect(screen.getByText('Inserts: 2')).toBeTruthy();
  });

  it('moves, removes and undoes from the keyboard', () => {
    render(<InsertsEditor source={source()} initial={initial} onExport={() => undefined} />);
    const first = inserts()[0];
    fireEvent.focus(first);
    fireEvent.keyDown(first, { key: 'ArrowRight', shiftKey: true });
    expect(inserts()[0].getAttribute('aria-label')).toBe('гроші, from 0:02.0, 2.0 s');
    fireEvent.keyDown(inserts()[0], { key: 'ArrowRight', altKey: true });
    expect(inserts()[0].getAttribute('aria-label')).toBe('гроші, from 0:02.0, 2.1 s');

    fireEvent.keyDown(inserts()[0], { key: 'Delete' });
    expect(inserts()).toHaveLength(1);
    expect(screen.getByText('Inserts: 1')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(inserts()).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(inserts()[0].getAttribute('aria-label')).toBe('гроші, from 0:01.0, 2.0 s');
  });

  it('drags an insert by the share of the strip the pointer travelled', () => {
    render(<InsertsEditor source={source()} initial={initial} onExport={() => undefined} />);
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
    const first = inserts()[0];
    fireEvent.pointerDown(first, { pointerId: 1, button: 0, clientX: 150 });
    fireEvent.pointerMove(first, { pointerId: 1, clientX: 250 });
    fireEvent.pointerUp(first, { pointerId: 1, clientX: 250 });
    // 100 px of 1000 is a tenth of 10 s.
    expect(inserts()[0].getAttribute('aria-label')).toBe('гроші, from 0:02.0, 2.0 s');
  });

  it('swaps the selected insert for another clip of its folder', () => {
    const exported = vi.fn<(result: InsertsEditorExport) => void>();
    render(
      <InsertsEditor
        source={source()}
        initial={initial}
        onExport={exported}
        buildCaptions={() => ({ frames: [], segments: [] })}
      />
    );
    fireEvent.focus(inserts()[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Another clip' }));
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    const result = exported.mock.calls[0]![0];
    expect(result.placements[0]!.clipKey).not.toBe('a0');
    expect(result.placements[0]).toMatchObject({ startMs: 1_000, endMs: 3_000 });
  });

  it('exports the list, the volumes and the caption pictures that were on screen', () => {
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
    fireEvent.keyDown(inserts()[1], { key: 'Delete' });
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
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

  it('exports no caption pictures when captions are off and there is no hook line', () => {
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
    expect(inserts()[0].getAttribute('aria-label')).toBe('гроші, from 0:03.0, 2.0 s');
  });
});
