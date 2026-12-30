/**
 * Videos dragged from the Finder or the Explorer into the open montage. The browser owns such a
 * drag and tells only its kind until the files are let go, so over the timeline it is handed to
 * the drag a clip of the panel makes (`clipDrag`): the same ghost, the same place, the same
 * rules. A file let go past every target does nothing: the browser must not open it instead of
 * the page.
 */

import { useEffect, useRef, type RefObject } from 'react';
import type { InsertClip } from '@video-compressor/shared';
import { warmUploadDialogs } from '../../team/explorer/lazyUploadDialogs';
import type { ClipDrag } from './clipDrag';

/** Stands for the files while they are held: nothing else is known of them yet. */
export const FILE_DRAG_KEY = 'files:held';
/** As long as an insert usually is: an hour takes any room. */
export const FILE_DRAG_CLIP: InsertClip = {
  key: FILE_DRAG_KEY,
  folder: '',
  durationMs: 3_600_000
};
/** A drag that left the window without a word (it was let go in another program). */
const LOST_DRAG_MS = 700;
/** The window the main video is chosen in: the only one that takes a file. */
const CHOOSER = '[aria-modal="true"]:has(.team-task-picker-dialog)';

type Zone = 'timeline' | 'panel' | 'stage' | 'main' | null;

export interface FileDropInput {
  /** Any element of the montage's window. */
  inside: RefObject<HTMLElement | null>;
  drag: ClipDrag;
  /** The montage is on screen; else the page behind it answers for its own drops. */
  active: boolean;
  /** A window of the tool's own is open over the montage: files are not for it. */
  covered: boolean;
  /** The main video is chosen: until then, that is what a file is. */
  chosen: boolean;
  /** Its length is known: clips can be put over it. */
  ready: boolean;
  /** Let go on the timeline: `drag.drop()` follows and says where. */
  onHeld(files: File[]): void;
  /** Let go on the lane where there is no room. */
  onBlocked(): void;
  onPanel(files: File[]): void;
  /** Let go on the picture: for what is seen there. */
  onStage(files: File[]): void;
  onMain(files: File[]): void;
}

export function useFileDrop(input: FileDropInput): void {
  const live = useRef(input);
  live.current = input;
  const { active, drag } = input;
  useEffect(() => {
    if (!active) return;
    let lost = 0;
    let over: HTMLElement | null = null;
    /** The drag of the timeline is this one, not a tile's. */
    let held = false;
    const carries = (event: DragEvent) =>
      Array.from(event.dataTransfer?.types ?? []).includes('Files');
    const frame = () => live.current.inside.current?.closest<HTMLElement>('.montage') ?? null;

    const zoneOf = (event: DragEvent): Zone => {
      const root = frame();
      const target = event.target instanceof Element ? event.target : null;
      if (!root || !target || live.current.covered) return null;
      // The window a video is chosen in stands over the montage: what falls there is chosen.
      if (!root.contains(target)) return target.closest(CHOOSER) ? 'main' : null;
      if (!live.current.chosen) return 'main';
      if (!live.current.ready) return null;
      if (target.closest('.montage-timeline')) return 'timeline';
      if (target.closest('.montage-stage')) return 'stage';
      return target.closest('.montage-panel') ? 'panel' : null;
    };
    const mark = (zone: Zone, event?: DragEvent) => {
      const chooser =
        event?.target instanceof Element && event.target.closest<HTMLElement>(CHOOSER);
      const place = zone === null || zone === 'timeline' ? null : chooser || frame();
      if (over && over !== place) delete over.dataset.files;
      over = place;
      if (place && zone) place.dataset.files = zone;
    };
    const blocked = () => Boolean(frame()?.querySelector('.montage-timeline[data-drop="blocked"]'));
    const end = () => {
      window.clearTimeout(lost);
      mark(null);
      if (held) drag.cancel();
      held = false;
    };
    const onOver = (event: DragEvent) => {
      if (!carries(event)) return;
      event.preventDefault();
      const zone = zoneOf(event);
      // Let go, they are asked about: the question is there by then.
      if (zone) warmUploadDialogs();
      mark(zone, event);
      const at = { x: event.clientX, y: event.clientY, alt: event.altKey };
      if (zone !== 'timeline') {
        if (held) drag.cancel();
        held = false;
      } else if (held) drag.move(at);
      else if (!drag.active()) {
        held = true;
        drag.start(FILE_DRAG_KEY, null, at);
      }
      // Past the lane the pointer promises nothing; where there is no room, letting go says so.
      const takes = zone === 'timeline' ? drag.placed() || blocked() : zone !== null;
      if (event.dataTransfer) event.dataTransfer.dropEffect = takes ? 'copy' : 'none';
      window.clearTimeout(lost);
      lost = window.setTimeout(end, LOST_DRAG_MS);
    };
    const onLeave = (event: DragEvent) => {
      // Out of the window, not from one element to the next.
      if (carries(event) && event.relatedTarget === null) end();
    };
    const onDrop = (event: DragEvent) => {
      if (!carries(event)) return;
      event.preventDefault();
      const zone = zoneOf(event);
      const files = Array.from(event.dataTransfer?.files ?? []);
      const now = live.current;
      if (zone === 'timeline' && held && files.length) {
        const full = blocked();
        now.onHeld(files);
        drag.drop();
        held = false;
        if (full) now.onBlocked();
      }
      end();
      if (!files.length) return;
      if (zone === 'panel') now.onPanel(files);
      else if (zone === 'stage') now.onStage(files);
      else if (zone === 'main') now.onMain(files);
    };
    window.addEventListener('dragenter', onOver);
    window.addEventListener('dragover', onOver);
    window.addEventListener('dragleave', onLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      end();
      window.removeEventListener('dragenter', onOver);
      window.removeEventListener('dragover', onOver);
      window.removeEventListener('dragleave', onLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, [active, drag]);
}
