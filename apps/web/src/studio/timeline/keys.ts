/**
 * What a key does to the montage, as a pure function of the event and what is selected, so it
 * can be tested without a page. One listener on `window` (Timeline.tsx) runs it, and only while
 * the editor is on screen and no field, slider, menu or dialog has the keys.
 *
 * Letters go by `event.code`, the key's place on the keyboard, so R is R on a Ukrainian layout
 * too (where it types «к»).
 */

import type { MontageSelection } from '../montage/types';
import { FRAME_MS } from './view';

/** A key press moves an insert by this much; with Shift, by a second. */
export const NUDGE_MS = 100;
export const NUDGE_LARGE_MS = 1_000;

export type TimelineKey =
  | { kind: 'play' }
  /** The selected insert's edge moves; the hook's end moves whichever edge is asked. */
  | { kind: 'nudge'; edge: 'move' | 'end'; deltaMs: number }
  | { kind: 'step'; deltaMs: number }
  | { kind: 'join'; direction: -1 | 1 }
  | { kind: 'seek'; to: 'start' | 'end' }
  | { kind: 'remove' }
  | { kind: 'reroll' }
  | { kind: 'split' }
  | { kind: 'duplicate' }
  | { kind: 'undo' }
  | { kind: 'redo' }
  | { kind: 'zoom'; direction: -1 | 1 }
  | { kind: 'fit' }
  | { kind: 'deselect' }
  | { kind: 'all' }
  /** One more block after the selected ones, or one less. */
  | { kind: 'extend'; direction: -1 | 1 }
  | { kind: 'mute' };

export interface KeyLike {
  code: string;
  key?: string;
  shiftKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
  ctrlKey?: boolean;
}

/** An insert or the hook: the things a key nudges, rerolls and removes. */
const isBlock = (selection: MontageSelection): selection is number | 'hook' =>
  typeof selection === 'number' || selection === 'hook';

export function timelineKey(event: KeyLike, selection: MontageSelection): TimelineKey | null {
  const mod = Boolean(event.metaKey || event.ctrlKey);
  const { code } = event;
  if (mod) {
    if (code === 'KeyZ') return { kind: event.shiftKey ? 'redo' : 'undo' };
    if (code === 'KeyY') return { kind: 'redo' };
    if (code === 'KeyB') return { kind: 'split' };
    if (code === 'KeyD') return { kind: 'duplicate' };
    if (code === 'KeyA') return { kind: 'all' };
    return null;
  }
  switch (code) {
    case 'Space':
      return { kind: 'play' };
    case 'ArrowLeft':
    case 'ArrowRight': {
      const sign = code === 'ArrowLeft' ? -1 : 1;
      if (isBlock(selection))
        return {
          kind: 'nudge',
          edge: event.altKey || selection === 'hook' ? 'end' : 'move',
          deltaMs: sign * (event.shiftKey ? NUDGE_LARGE_MS : NUDGE_MS)
        };
      return { kind: 'step', deltaMs: sign * (event.shiftKey ? NUDGE_LARGE_MS : FRAME_MS) };
    }
    case 'ArrowUp':
    case 'ArrowDown': {
      const direction = code === 'ArrowUp' ? -1 : 1;
      return { kind: event.shiftKey && isBlock(selection) ? 'extend' : 'join', direction };
    }
    case 'Home':
      return { kind: 'seek', to: 'start' };
    case 'End':
      return { kind: 'seek', to: 'end' };
    case 'Delete':
    case 'Backspace':
      return isBlock(selection) || selection === 'music' ? { kind: 'remove' } : null;
    case 'KeyR':
      return isBlock(selection) || selection === 'music' ? { kind: 'reroll' } : null;
    case 'KeyS':
      return event.shiftKey || event.altKey ? null : { kind: 'split' };
    case 'KeyM':
      return { kind: 'mute' };
    case 'Equal':
    case 'NumpadAdd':
      return { kind: 'zoom', direction: 1 };
    case 'Minus':
    case 'NumpadSubtract':
      return { kind: 'zoom', direction: -1 };
    case 'Digit0':
    case 'Numpad0':
      return { kind: 'fit' };
    case 'Escape':
      return selection === null ? null : { kind: 'deselect' };
    default:
      return null;
  }
}

/** Where every key is typing or choosing, and none is the editor's. */
const FIELD =
  'input:not([type=radio],[type=checkbox],[type=range]),textarea,select,[contenteditable="true"],[contenteditable=""],[role=menu],[role=listbox]';
/** What the arrows move: they are its own, and every other key is still the editor's. */
const STEPPER = 'input[type=radio],input[type=range],[role=radio],[role=slider]';
const STEPS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End']);
/** What Space presses. */
const PRESSED = 'button,a,input[type=checkbox],[role=button],[role=tab]';
/** Anything open over the editor; the editor's own window is a dialog too, and is not it. */
const OVERLAY = '[role=dialog]:not(.montage),[role=alertdialog],dialog[open]';
/** The playhead is a slider too, but its keys are the editor's own. */
const PLAYHEAD = '.montage-ruler';
/** The lanes: what is focused there is what the editor's keys are about. */
export const STRIP = '.montage-strip';

/**
 * Whether a key pressed on `target` is left to the page.
 *
 * Space plays, whatever was clicked last, as in every editor: a button keeps it only for a
 * person who `walked` to it with Tab, and the strip's own blocks never do. (`:focus-visible`
 * cannot tell the two apart here: the library moves focus to a clicked button by script.)
 */
export function keyIsTheirs(target: EventTarget | null, code: string, walked = false): boolean {
  if (typeof document !== 'undefined' && document.querySelector(OVERLAY)) return true;
  if (!(target instanceof Element) || target.closest(PLAYHEAD)) return false;
  if (target.closest(FIELD)) return true;
  if (target.closest(STEPPER)) return STEPS.has(code);
  return walked && code === 'Space' && !target.closest(STRIP) && target.closest(PRESSED) !== null;
}

/** Every moment where one thing on the strip gives way to another: the places Up and Down go. */
export function joinsOf(
  placements: readonly { startMs: number; endMs: number }[],
  hookMs: number,
  totalMs: number
): number[] {
  const moments = new Set<number>([0, totalMs]);
  if (hookMs > 0) moments.add(hookMs);
  for (const item of placements) {
    moments.add(item.startMs);
    moments.add(item.endMs);
  }
  return [...moments].filter(ms => ms >= 0 && ms <= totalMs).sort((a, b) => a - b);
}

/** The join before or after a moment; null when there is none that way. */
export function neighbourJoin(joins: readonly number[], nowMs: number, direction: -1 | 1) {
  const slack = 1;
  return direction < 0
    ? ([...joins].reverse().find(ms => ms < nowMs - slack) ?? null)
    : (joins.find(ms => ms > nowMs + slack) ?? null);
}
