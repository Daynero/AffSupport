// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClipDrag, type ClipDrag } from '../apps/web/src/studio/montage/clipDrag';
import {
  FILE_DRAG_KEY,
  useFileDrop,
  type FileDropInput
} from '../apps/web/src/studio/montage/fileDrop';

/** Files dragged from the system over the open montage: who takes them, and who never does. */

const video = new File(['x'], 'a.mp4', { type: 'video/mp4' });

function fire(type: string, target: Element, files: File[] = [video], types = ['Files']) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  const dataTransfer = { types, files, dropEffect: 'none' };
  Object.assign(event, {
    dataTransfer,
    clientX: 5,
    clientY: 6,
    altKey: false,
    relatedTarget: null
  });
  target.dispatchEvent(event);
  return { taken: event.defaultPrevented, effect: dataTransfer.dropEffect };
}

let drag: ClipDrag;
let calls: Record<
  'onHeld' | 'onBlocked' | 'onPanel' | 'onStage' | 'onMain',
  ReturnType<typeof vi.fn>
>;
const at = (selector: string) => document.querySelector(selector)!;

function mount(more: Partial<FileDropInput> = {}) {
  return renderHook(() =>
    useFileDrop({
      inside: { current: at('.montage-strip') as HTMLElement },
      drag,
      active: true,
      covered: false,
      chosen: true,
      ready: true,
      ...calls,
      ...more
    })
  );
}

beforeEach(() => {
  document.body.innerHTML = `
    <main id="page"></main>
    <div class="montage">
      <div class="montage-panel"><b></b></div>
      <div class="montage-stage"><b></b></div>
      <div class="montage-inspector"></div>
      <div class="montage-timeline"><div class="montage-strip"></div></div>
    </div>
    <div aria-modal="true" id="video"><div class="team-task-picker-dialog"><b></b></div></div>
    <div aria-modal="true" id="other"><b></b></div>`;
  drag = createClipDrag();
  calls = {
    onHeld: vi.fn(),
    onBlocked: vi.fn(),
    onPanel: vi.fn(),
    onStage: vi.fn(),
    onMain: vi.fn()
  };
});
afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
});
const none = () => Object.values(calls).forEach(call => expect(call).not.toHaveBeenCalled());

describe('files over the montage', () => {
  it.each(['#page', '.montage-inspector', '#other b'])(
    'let go past every place (%s) are not opened by the browser and do nothing',
    selector => {
      mount();
      expect(fire('dragover', at(selector))).toEqual({ taken: true, effect: 'none' });
      expect(fire('drop', at(selector)).taken).toBe(true);
      none();
    }
  );

  it.each([
    ['.montage-panel b', '.montage', 'panel', 'onPanel'],
    ['.montage-stage b', '.montage', 'stage', 'onStage'],
    ['#video b', '#video', 'main', 'onMain']
  ] as const)('%s lights up while they are over it and takes them', (selector, lit, name, call) => {
    mount();
    expect(fire('dragover', at(selector)).effect).toBe('copy');
    expect((at(lit) as HTMLElement).dataset.files).toBe(name);
    fire('drop', at(selector));
    expect(calls[call]).toHaveBeenCalledExactlyOnceWith([video]);
    expect(document.querySelector('[data-files]')).toBeNull();
  });

  it('are the main video while there is none', () => {
    mount({ chosen: false, ready: false });
    fire('drop', at('.montage-timeline'));
    expect(calls.onMain).toHaveBeenCalledOnce();
  });

  it('do not replace the main video while its length is not known yet', () => {
    mount({ ready: false });
    expect(fire('dragover', at('.montage-timeline')).effect).toBe('none');
    fire('drop', at('.montage-timeline'));
    none();
  });

  it('go along the timeline as a clip of the panel does', () => {
    const seen: string[] = [];
    drag.subscribe(event => {
      seen.push(`${event.type}:${event.key}`);
      if (event.type === 'move' && !event.placed) drag.place(true);
    });
    mount();
    fire('dragover', at('.montage-strip'));
    expect(fire('dragover', at('.montage-strip')).effect).toBe('copy');
    fire('drop', at('.montage-strip'));
    expect(calls.onHeld).toHaveBeenCalledExactlyOnceWith([video]);
    expect(seen[0]).toBe(`start:${FILE_DRAG_KEY}`);
    expect(seen.at(-1)).toBe(`drop:${FILE_DRAG_KEY}`);
    expect(drag.active()).toBe(false);
  });

  it('say so where there is no room', () => {
    mount();
    (at('.montage-timeline') as HTMLElement).dataset.drop = 'blocked';
    fire('dragover', at('.montage-strip'));
    fire('drop', at('.montage-strip'));
    expect(calls.onBlocked).toHaveBeenCalledOnce();
  });

  it('are let go of when they leave the window', () => {
    mount();
    fire('dragover', at('.montage-strip'));
    expect(drag.active()).toBe(true);
    fire('dragleave', at('.montage-strip'));
    expect(drag.active()).toBe(false);
  });

  it('are left to the page while the montage is behind it, and to another window over it', () => {
    const { unmount } = mount({ active: false });
    expect(fire('dragover', at('.montage-panel')).taken).toBe(false);
    unmount();
    mount({ covered: true });
    fire('drop', at('.montage-panel'));
    none();
  });

  it('do not touch a drag of something else', () => {
    mount();
    expect(fire('dragover', at('.montage-panel'), [], ['text/plain']).taken).toBe(false);
  });
});
