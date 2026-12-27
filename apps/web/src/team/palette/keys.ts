import type { TeamSection } from '../routes';

/**
 * The keys the whole space answers, and only those (092, FR-008).
 *
 * The space's shell listens for three things — ⌘K, ⌘/ and `G` then a letter — and it sits in
 * the chunk every space opens with, so what it needs to read a keystroke lives here, apart from
 * the registry the shortcut sheet and the palette draw (`shortcuts.ts`), which load with the
 * palette's own chunk.
 *
 * `mod` is ⌘ on a Mac and Ctrl everywhere else. A chord written with a space is a sequence: `g e`
 * is G, then E.
 */

export const PALETTE_KEYS = 'mod+k';
export const SHEET_KEYS = 'mod+/';

/** The letter after `G` for each section, by the key's place (Linear's `G` then a letter). */
export const SECTION_LETTERS: Readonly<Record<TeamSection, string>> = {
  explorer: 'e',
  tasks: 't',
  launches: 'l',
  studio: 's',
  uploads: 'u',
  accounts: 'a',
  members: 'm'
};

/**
 * What also answers `G` then a key without being a section (092): the catalog manager, the
 * space's settings and the Studio's landing editor. By the key's place too — `C`, and the comma, which is the Mac's own «Settings»
 * key (⌘,).
 */
export type SpaceSurfaceKey = 'catalogs' | 'settings' | 'landing-editor';
export const SURFACE_LETTERS: Readonly<Record<SpaceSurfaceKey, string>> = {
  catalogs: 'c',
  settings: ',',
  // The editor lives in the Studio and keeps the letter it had as a tab.
  'landing-editor': 'd'
};
const SURFACE_CODES: Readonly<Record<string, SpaceSurfaceKey>> = {
  KeyC: 'catalogs',
  Comma: 'settings',
  KeyD: 'landing-editor'
};

/** How long the second key of a `G` sequence is waited for. */
export const SEQUENCE_MS = 1_000;

/** ⌘ where the reader's keyboard has one, Ctrl where it does not. */
export function isApple(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /mac|iphone|ipad/iu.test(navigator.platform || navigator.userAgent);
}

const SYMBOL: Record<string, string> = {
  enter: '↵',
  escape: 'Esc',
  delete: '⌫',
  arrows: '↑ ↓ ← →',
  leftright: '← →',
  updown: '↑ ↓',
  shift: '⇧',
  alt: '⌥',
  space: '␣',
  left: '←',
  right: '→',
  up: '↑',
  down: '↓',
  home: 'Home',
  end: 'End',
  // The pointer's own arrow: a click is a key of the chord, and has no letter (090).
  click: '↖'
};

function formatChord(keys: string, apple: boolean): string {
  return keys
    .split('+')
    .map(part => {
      if (part === 'mod') return apple ? '⌘' : 'Ctrl';
      if (part === 'alt') return apple ? '⌥' : 'Alt';
      return SYMBOL[part] ?? part.toUpperCase();
    })
    .join(apple ? '' : '+');
}

/**
 * The chord as a person reads it, on the platform they read it on. Kept next to the bindings
 * because the menu, the tooltip and the sheet must all spell a key the same way.
 */
export function formatShortcut(keys: string, apple = isApple()): string {
  return keys
    .split(' ')
    .map(chord => formatChord(chord, apple))
    .join(' ');
}

/** Does this event match the chord? Written once so no call site re-derives it. */
export function matches(event: KeyboardEvent, keys: string): boolean {
  const parts = keys.split('+');
  const wantsMod = parts.includes('mod');
  const wantsShift = parts.includes('shift');
  const wantsAlt = parts.includes('alt');
  const key = parts[parts.length - 1]!;
  // Coerced, not compared raw: a synthetic event carries only the modifiers it
  // was given, and `undefined !== false` would refuse a chord that matched.
  if (wantsMod !== Boolean(event.metaKey || event.ctrlKey)) return false;
  if (wantsShift !== Boolean(event.shiftKey)) return false;
  if (wantsAlt !== Boolean(event.altKey)) return false;
  return (event.key ?? '').toLowerCase() === key;
}

/** Where a letter is typed, not pressed: a field, a text area, an editable block. */
const TYPING =
  'input:not([type=checkbox],[type=radio],[type=range],[type=button],[type=submit]),textarea,select,[contenteditable=""],[contenteditable="true"]';
/** Something open over the space that owns the keyboard while it is open. */
const OVER = '[role=dialog],[role=alertdialog],dialog[open],[role=menu]';

/** Whether a plain key pressed on `target` belongs to the page under it, not to a field or a layer. */
export function keyIsFree(target: EventTarget | null): boolean {
  if (target instanceof Element && target.closest(TYPING)) return false;
  return typeof document === 'undefined' || document.querySelector(OVER) === null;
}

/**
 * `?` opens the shortcut sheet as well as ⌘/ (090's review: the key every such sheet answers to).
 * A plain key, so only where a key is free; read by the character and by the key's place (Shift
 * with the slash key), so a layout that types something else there still has it.
 */
export function isSheetQuestion(event: KeyboardEvent): boolean {
  if (event.metaKey || event.ctrlKey || event.altKey || event.repeat) return false;
  if (event.key !== '?' && !(event.code === 'Slash' && event.shiftKey)) return false;
  return keyIsFree(event.target);
}

const SECTION_BY_CODE = new Map(
  (Object.entries(SECTION_LETTERS) as Array<[TeamSection, string]>).map(([section, letter]) => [
    `Key${letter.toUpperCase()}`,
    section
  ])
);

/**
 * Reads `G` then a section's letter, by the key's place on the keyboard (`event.code`), so `G T`
 * is the same two keys in a Ukrainian layout, where they type «п» and «е». Plain keys only, not in
 * a field and not under a dialog or a menu; the second key is waited for `SEQUENCE_MS`.
 *
 * Returns the section (or window) the sequence names when the event completes one — the caller then takes
 * the key from the page — and null for every other key, which it leaves alone.
 */
export function sectionSequence(now: () => number = Date.now) {
  let armedAt: number | null = null;
  return (event: KeyboardEvent): TeamSection | SpaceSurfaceKey | null => {
    const plain = !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey;
    if (!plain || event.repeat || !keyIsFree(event.target)) {
      armedAt = null;
      return null;
    }
    const armed = armedAt !== null && now() - armedAt <= SEQUENCE_MS;
    armedAt = null;
    if (armed) {
      const section = SECTION_BY_CODE.get(event.code);
      if (section) return section;
      const surface = SURFACE_CODES[event.code];
      if (surface) return surface;
    }
    if (event.code === 'KeyG') armedAt = now();
    return null;
  };
}
