/**
 * Auto b-roll inserts ("Вставки"): the pure half of the feature, with no I/O.
 *
 * A voiceover video comes in with its word timings, plus folders of short clips named by theme
 * ("гроші", "ліки", "лабораторія"). What is here is the vocabulary everything else shares: the
 * settings, the clips with their notes, the choice of a clip and of a piece of it, and the
 * edits the timeline makes. Where the inserts stand is `inserts-plan.ts`; what is asked of the
 * AI is `inserts-ask.ts`; the order to render is `inserts-run.ts`.
 */

import type { PlacedZoom } from './inserts-zoom.js';

/** Folders one plan may name; a picked folder brings every subfolder that holds clips. */
export const INSERTS_MAX_FOLDERS = 60;
/** A folder's name in the plan: its path from the picked folder, "Природа / Гори". */
export const INSERTS_FOLDER_NAME_MAX_CHARS = 120;
/** Phrases one plan may ask about, and inserts one video may have. */
export const INSERTS_MAX_SLOTS = 400;
/** How many inserts one video may have: three hours of three-second ones back to back. */
export const INSERTS_MAX_PLACEMENTS = 3_600;
/** An insert's number is below this; numbers are not used again while a montage is edited. */
export const INSERTS_SLOT_LIMIT = INSERTS_MAX_PLACEMENTS * 4;
/** The shortest insert a hand may leave on the timeline; a planned one is far longer. */
export const INSERTS_MIN_SLOT_MS = 600;
/**
 * What is laid by itself is on screen for 3 to 7 seconds, the inserts and the video between
 * them alike: anything shorter blinks past before it is understood (the owner, 2026-12-16).
 */
export const INSERT_SHOWN_MIN_MS = 3000;
export const INSERT_SHOWN_MAX_MS = 7000;

/**
 * `fixed`: the speaker is seen between the inserts; `full`: the inserts follow one another;
 * `auto`: there is an insert only where the words name what the folders have.
 */
export type InsertTimingMode = 'fixed' | 'full' | 'auto';
export type InsertZoom = 'in' | 'out' | 'alternate' | 'combo' | 'none';
export type InsertCaptionStyle = 'none' | 'classic' | 'bold' | 'karaoke';

/** The rhythm of the inserts where the words name nothing the folders have. */
export interface InsertTimingSettings {
  mode: InsertTimingMode;
  /** A new insert begins about this often. */
  everySeconds: number;
  /**
   * With it a new insert begins from `everySeconds` to this long after the one before it, each
   * time as chance has it. Absent when the two are the same.
   */
  untilSeconds?: number;
  /** `auto`: the least time between the starts of two inserts. Absent, it is the default. */
  apartSeconds?: number;
  /** The speaker is seen this long before the first insert: from the start, or after the hook. */
  leadInSeconds: number;
}

export const DEFAULT_INSERT_TIMING: InsertTimingSettings = {
  mode: 'fixed',
  everySeconds: 6,
  leadInSeconds: 3
};
/** How close two inserts of `auto` may begin when nothing else was asked for. */
export const DEFAULT_INSERT_APART_SECONDS = 3;

/**
 * The hook: the first seconds of the video, chosen separately from the inserts.
 *
 * It is an insert like the others, only first: its picture covers the first seconds of the
 * voiceover while the voiceover's sound plays on, and the inserts start after it. A hook
 * folder gives each variation a different hook, which is how hooks get tested against each
 * other. `text` is an optional line written over the hook ("Ось що буде далі").
 */
export interface InsertHookSettings {
  source: 'none' | 'folder';
  durationSeconds: number;
  text: string;
}

/** How long a hook may be asked to be; like everything laid by itself, long enough to be seen. */
export const INSERT_HOOK_MIN_SECONDS = INSERT_SHOWN_MIN_MS / 1000;
export const INSERT_HOOK_MAX_SECONDS = 10;
/** The shortest hook a hand, or a short file, may leave. */
export const INSERT_HOOK_MIN_MS = 500;

export const DEFAULT_INSERT_HOOK: InsertHookSettings = {
  source: 'none',
  durationSeconds: 3,
  text: ''
};

export const INSERT_VOLUME_MAX = 2;

/** The gain a clip plays at when its volume was never set. */
export const DEFAULT_CLIP_VOLUME = 1;

/** A clip's gain with the missing and the damaged read as unchanged. */
export function clipVolume(volume: number | undefined): number {
  return clampVolume(volume ?? DEFAULT_CLIP_VOLUME, DEFAULT_CLIP_VOLUME);
}

/** Where an insert stands in the picture: absent, it fills the frame. */
export interface InsertFrame {
  /** The box's side against the frame's: 1 fills it. */
  scale: number;
  /** The box's centre off the frame's centre, in frame widths and heights. */
  x: number;
  y: number;
}

export const INSERT_FRAME_SCALE_MIN = 0.2;
export const INSERT_FRAME_SCALE_MAX = 3;
const INSERT_FRAME_OFFSET_MAX = 0.5;

const fourDigits = (value: number) => Math.round(value * 1e4) / 1e4;

/** A frame the render can trust; null when it is the whole picture (nothing to store). */
export function insertFrame(value: unknown): InsertFrame | null {
  if (!value || typeof value !== 'object') return null;
  const { scale, x, y } = value as Record<string, unknown>;
  if (
    typeof scale !== 'number' ||
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    !Number.isFinite(scale) ||
    !Number.isFinite(x) ||
    !Number.isFinite(y)
  )
    return null;
  const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
  const frame = {
    scale: fourDigits(clamp(scale, INSERT_FRAME_SCALE_MIN, INSERT_FRAME_SCALE_MAX)),
    x: fourDigits(clamp(x, -INSERT_FRAME_OFFSET_MAX, INSERT_FRAME_OFFSET_MAX)),
    y: fourDigits(clamp(y, -INSERT_FRAME_OFFSET_MAX, INSERT_FRAME_OFFSET_MAX))
  };
  // -0 rounds to 0 in the comparison, but must not reach a stored document as -0.
  if (frame.x === 0) frame.x = 0;
  if (frame.y === 0) frame.y = 0;
  return frame.scale === 1 && frame.x === 0 && frame.y === 0 ? null : frame;
}

/**
 * The gain of the voiceover and of the music under it, where a montage begins: the music, looped
 * when it is shorter than the video, must never drown the voice.
 */
export const DEFAULT_VOICE_VOLUME = 1;
export const DEFAULT_MUSIC_VOLUME = 0.2;

/** A volume the render can trust: finite, not negative, not past `INSERT_VOLUME_MAX`. */
export function clampVolume(value: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(INSERT_VOLUME_MAX, Math.max(0, value));
}

/**
 * Where the captions sit and how big they are, as the timeline sets them.
 *
 * `y` is the line's bottom edge as a share of the frame height from the top (0.9 = near the
 * bottom); `null` keeps the style's own place. `scale` multiplies the style's font size.
 */
export interface InsertCaptionLayout {
  y: number | null;
  scale: number;
}

export const INSERT_CAPTION_SCALE_RANGE: [number, number] = [0.5, 2];

export const DEFAULT_INSERT_CAPTION_LAYOUT: InsertCaptionLayout = { y: null, scale: 1 };
export const DEFAULT_INSERT_CAPTIONS: Exclude<InsertCaptionStyle, 'none'> = 'karaoke';
export const DEFAULT_INSERT_ZOOM: InsertZoom = 'combo';
/** How many differently cut videos one voiceover may give. */
export const INSERTS_MAX_VARIATIONS = 10;

/** A word with its time in the voiceover; the shape whisper's sidecar already carries. */
export interface InsertWord {
  text: string;
  startMs: number;
  endMs: number;
  /** The mark written after it, when there is one: "," or "!". It is not part of the caption. */
  after?: string;
  /**
   * The words of one line the person wrote over the recognised one carry the same number:
   * `captionLines` never splits such a line and never joins it to another.
   */
  line?: number;
}

const OPENS_WORD = /^(?:["'«»„“”‘’()[\]{}<>¿¡….,!?;:–—。！？、，；：「」『』《》（）]|-(?!\d))+/u;
const CLOSES_WORD = /["'«»„“”‘’()[\]{}<>….,!?;:–—。！？、，；：「」『』《》（）-]+$/u;

/**
 * What stands between two spaces, as it is shown and the mark after it: «Так!» is "Так" and "!".
 * What belongs to the word stays with it: "здоров'я", "3.5", "$50", "50%". Null without a word.
 */
export function writtenWord(token: string): Pick<InsertWord, 'text' | 'after'> | null {
  const tail = CLOSES_WORD.exec(token)?.[0] ?? '';
  const text = token.slice(0, token.length - tail.length).replace(OPENS_WORD, '');
  const after = /[….,!?;:–—。！？、，；：]+/u.exec(tail)?.[0];
  return text ? { text, ...(after ? { after } : {}) } : null;
}

// ---------------------------------------------------------------- random numbers

/**
 * A small seeded generator (mulberry32).
 *
 * Every random choice here goes through one, so the same seed rebuilds the same video and a
 * test can pin a result. Variation N of a job uses `seed + N`.
 */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------- folders

export interface InsertFolder {
  /** The folder's own name, as the user sees it; also the key the AI answers with. */
  name: string;
  /** Optional one-line description that helps the AI ("жінки 40+, кухня"). */
  description?: string;
  /** What its clips are called (`clipLabels`): the AI does not see them. */
  clips?: string[];
}

export type InsertAssignmentKind = 'theme' | 'wish' | 'fill';

/**
 * Why a clip stands under these words: they are about it (`words`), it only has something to do
 * with them (`near`), the person's wish asked for it (`wish`), or nothing in the folders shows
 * what is said (`none`). Absent where nobody compared the clips with the words, and where the
 * person chose the clip.
 */
export type InsertMatch = 'words' | 'near' | 'wish' | 'none';

/** A folder name as its path: "Природа / Гори" is ["Природа", "Гори"]. */
export const folderPath = (name: string) =>
  name
    .normalize('NFKC')
    .split('/')
    .map(part => part.trim())
    .filter(Boolean);
// Read for every clip of every insert, so each name is split once.
const split = new Map<string, string[]>();
/** The same path as it is compared: in lower case. */
export const folderSegments = (name: string) => {
  let found = split.get(name);
  if (!found) split.set(name, (found = folderPath(name.toLocaleLowerCase())));
  return found;
};

/**
 * Where `name` sits inside the path `folder`, or -1. A name means that folder and everything
 * under it, so "Природа" (or "Природа / Гори") covers "Природа / Гори / Світанок": a wish or
 * an AI answer that names a parent draws from all its subfolders as one pool.
 */
export function folderRun(folder: string, name: string): number {
  const outer = folderSegments(folder);
  const inner = folderSegments(name);
  if (!inner.length) return -1;
  for (let at = 0; at + inner.length <= outer.length; at += 1)
    if (inner.every((part, index) => part === outer[at + index])) return at;
  return -1;
}

export const folderCovers = (name: string, folder: string) => folderRun(folder, name) >= 0;

/** Where an insert takes its clip from: the folder that shows it best, and those that show it too. */
export interface InsertPool {
  folder: string;
  also?: readonly string[];
}

/**
 * A pool of clips that is a theme inside a folder (`themePools`), and where it turns to when it has
 * no clip to show: to the themes closest to it first, then to the whole folder.
 */
export interface ThemePool {
  name: string;
  /** What is in it, in a few words the plan reads. */
  about?: string;
  /** The pool that holds it together with the themes closest to it. */
  family?: string;
  /** The folder the theme is in. */
  inside?: string;
}

/** The folders of a pool, the best first. */
export const poolFolders = ({ folder, also }: InsertPool): readonly string[] =>
  also?.length ? [folder, ...also] : [folder];

// ---------------------------------------------------------------- clips

export interface InsertClip {
  /** Stable key for memory: the clip's path relative to its folder root. */
  key: string;
  folder: string;
  durationMs: number;
  /** Read from the clip's note; absent means "any part, once per video". */
  hints?: InsertClipHints;
}

// ---------------------------------------------------------------- notes as hints

/**
 * What a note on a clip (or on its folder) tells the picker.
 *
 * Notes are the buyer's own words, written in SOTY's "attach a note" for the team's files:
 * "брати після 6 сек", "найкращий хук", "можна по декілька разів". They are read here by
 * plain rules, not by the AI, so a library of a thousand clips costs no tokens and the same
 * note always means the same thing.
 */
export interface InsertClipHints {
  /** Use the clip from here on ("після 6 сек", "skip first 6s"). */
  startMs?: number;
  /** Use the clip only up to here ("до 20 сек", "until 0:20"). */
  endMs?: number;
  /** A long clip that may be cut several times, from different spots, in one video. */
  reusable?: boolean;
  /** Good as an opening hook; joins the hook pool wherever its folder is. */
  hook?: boolean;
  /** "Не використовувати": left out unless its folder has nothing else. */
  avoid?: boolean;
}

const SECONDS = String.raw`(\d{1,2}:\d{2}|\d+(?:[.,]\d+)?)\s*(?:с|сек[а-яіїєґ]*|сєк[а-яіїєґ]*|s|sec[a-z]*)?`;

function noteSeconds(value: string): number {
  if (value.includes(':')) {
    const [m, s] = value.split(':').map(Number);
    return ((m ?? 0) * 60 + (s ?? 0)) * 1000;
  }
  return Math.round(Number(value.replace(',', '.')) * 1000);
}

export function parseClipNote(note: string | null | undefined): InsertClipHints | undefined {
  if (!note) return undefined;
  const text = note.toLocaleLowerCase('uk').replace(/\s+/g, ' ');
  const hints: InsertClipHints = {};
  const start =
    new RegExp(
      String.raw`(?:після|после|починаючи з|починати з|брати з|from|after|start(?:ing)? at)\s*${SECONDS}`
    ).exec(text) ??
    new RegExp(
      String.raw`(?:не брати|пропуст[а-яіїєґ]*|skip|без)\s*(?:перш[а-яіїєґ]*|first)\s*${SECONDS}`
    ).exec(text);
  if (start?.[1]) hints.startMs = noteSeconds(start[1]);
  const end = new RegExp(
    String.raw`(?:^|[^а-яіїєґa-z])(?:до|until|up to|before)\s*${SECONDS}`
  ).exec(text);
  if (end?.[1]) {
    const endMs = noteSeconds(end[1]);
    if (endMs > (hints.startMs ?? 0)) hints.endMs = endMs;
  }
  if (/хук|hook/.test(text) && !/не (?:для |як )?хук|not (?:a |for )?hook/.test(text))
    hints.hook = true;
  if (
    /(?:декільк|кільк|багато|несколько|много|several|multiple|many)[а-яіїєґa-z]* ?(?:раз|times)|повтор|reuse|різних місць|разных мест/.test(
      text
    )
  ) {
    hints.reusable = true;
  }
  if (
    /не використов|не брати\s*$|не брати(?!\s*(?:перш|first))|don'?t use|do not use|не использ/.test(
      text
    )
  ) {
    if (hints.startMs === undefined) hints.avoid = true;
  }
  return Object.keys(hints).length ? hints : undefined;
}

/** The part of a clip its hints allow, never shorter than one slot needs to be shown. */
export function usableWindow(clip: InsertClip): { startMs: number; endMs: number } {
  const startMs = Math.min(Math.max(0, clip.hints?.startMs ?? 0), clip.durationMs);
  const endMs = Math.min(clip.durationMs, Math.max(startMs, clip.hints?.endMs ?? clip.durationMs));
  if (endMs - startMs < INSERTS_MIN_SLOT_MS) return { startMs: 0, endMs: clip.durationMs };
  return { startMs, endMs };
}

/** How long an insert may show this clip for. */
export function clipRoomMs(clip: InsertClip): number {
  const { startMs, endMs } = usableWindow(clip);
  return endMs - startMs;
}

/**
 * The clips these folders offer, with everything under them (null: all there are), but for those
 * of the folders `without` names. One whose note rules it out is offered only when there are no
 * others.
 */
export function clipsOffered(
  clips: readonly InsertClip[],
  folders: readonly string[] | null,
  without: readonly string[] = []
): InsertClip[] {
  const inside = clips.filter(
    clip =>
      (folders === null || folders.some(name => folderCovers(name, clip.folder))) &&
      !without.some(name => folderCovers(name, clip.folder))
  );
  const allowed = inside.filter(clip => !clip.hints?.avoid);
  return allowed.length ? allowed : inside;
}

/** An insert that has its place and its folders, and not yet its clip. */
export interface InsertPlace extends InsertPool {
  index: number;
  startMs: number;
  endMs: number;
  /** Folders inside them the wish keeps out of here. */
  without?: readonly string[];
  /** Folders as close, for when every clip of its own has been shown in this video. */
  close?: readonly string[];
  kind: InsertAssignmentKind;
  match?: InsertMatch;
  about?: string;
}

/** One past use of a piece of a clip. */
export interface InsertClipUse {
  key: string;
  startMs: number;
  endMs: number;
  /** Monotonic: larger means more recent (a timestamp in the journal, a counter in a job). */
  usedAt: number;
}

export interface InsertPlacement extends InsertPool {
  slotIndex: number;
  startMs: number;
  endMs: number;
  kind: InsertAssignmentKind;
  clipKey: string;
  /** Where inside the clip the insert starts. */
  clipOffsetMs: number;
  /** The clip is shorter than any insert may be, and is looped to fill it. */
  loop: boolean;
  /** This piece, or this clip, was already used before; shown to the buyer for review. */
  reused: boolean;
  zoom: PlacedZoom;
  /** The clip's own sound, as plain gain (1 when absent); the inserts lane's mute multiplies it. */
  volume?: number;
  /** Where the clip stands in the picture; absent, it fills the frame. */
  frame?: InsertFrame;
  /** How blurred it is, a whole percent from 1 to 100 (see `insertBlurShare`); absent, it is not. */
  blur?: number;
  /** How much of it stays without the words of the wish (see `Blurred`); absent, all of it. */
  blurOwn?: number;
  /** The person moved it, or chose something of it: another rhythm lays the others around it. */
  byHand?: true;
  match?: InsertMatch;
  /** What is spoken of here, in a few words, as the plan put it. */
  about?: string;
}

/**
 * The longest part of [startMs, endMs) free of the `own` inserts, in their order; null when an
 * insert laid there would be too short to be seen.
 */
export function besideOwn(
  { startMs, endMs }: { startMs: number; endMs: number },
  own: readonly { startMs: number; endMs: number }[]
): { startMs: number; endMs: number } | null {
  let best = { startMs: 0, endMs: 0 };
  let from = startMs;
  const offer = (to: number) => {
    if (to - from > best.endMs - best.startMs) best = { startMs: from, endMs: to };
  };
  for (const mine of own) {
    if (mine.endMs <= from || mine.startMs >= endMs) continue;
    offer(mine.startMs);
    from = Math.max(from, mine.endMs);
  }
  offer(endMs);
  const whole = best.startMs === startMs && best.endMs === endMs;
  return whole || best.endMs - best.startMs >= INSERT_SHOWN_MIN_MS ? best : null;
}

export interface PickClipsOptions {
  seed: number;
  zoom: InsertZoom;
  /** Earlier uses to avoid (a job's other variations, or the global journal). */
  history: readonly InsertClipUse[];
  /** Used as `usedAt` for this variation's own uses. */
  now: number;
  /**
   * Clips to put others in the place of: they come after every clip as good, and before one that
   * an earlier job used. They are not a use: what replaces them is no repeat of them.
   */
  avoid?: ReadonlySet<string>;
  /** Pieces that are in this video already, whatever is picked now. */
  shown?: readonly InsertClipUse[];
  /** The piece the video opens with (its hook): shown in it already. */
  opening?: { key: string; startMs: number; endMs: number } | null;
  /**
   * Every insert is as long as its place, to the millisecond. A clip whose usable part covers
   * the place is preferred; when none does, the longest one is taken and the insert is still
   * the place's length (the clip is held on its last frame, never looped).
   */
  keepLength?: boolean;
}

const overlaps = (a: { startMs: number; endMs: number }, b: { startMs: number; endMs: number }) =>
  a.startMs < b.endMs && b.startMs < a.endMs;

/**
 * Chooses a clip and a piece of it for every place.
 *
 * Of the clips long enough to fill the place: one never used (by history or earlier in this
 * video), then one used before but not in this video, at a piece that does not overlap its old
 * uses, then the one seen longest ago; among equals, one from the folder named first. A clip
 * already in this video comes back only when its folders have nothing else, and never right
 * after itself while there is another. When no clip is long enough the insert ends with its
 * clip; it is never looped.
 *
 * Clips as good as each other go in one order per seed, so the same video cut anew, by another
 * rhythm, keeps mostly the same clips: those are read already, and the person has seen them.
 */
export function pickInsertClips(
  places: readonly InsertPlace[],
  clips: readonly InsertClip[],
  options: PickClipsOptions
): { placements: InsertPlacement[]; uses: InsertClipUse[] } {
  const random = seededRandom(options.seed);
  const order = new Map(clips.map(clip => [clip.key, random()]));
  const past = new Map<string, InsertClipUse[]>();
  const keep = (map: Map<string, InsertClipUse[]>, use: InsertClipUse) => {
    const list = map.get(use.key);
    if (list) list.push(use);
    else map.set(use.key, [use]);
  };
  for (const use of options.history) keep(past, use);
  const usedAt = new Map(
    [...past].map(([key, list]) => [key, Math.max(...list.map(use => use.usedAt))])
  );
  /** The uses in this video, and the turn each clip was last shown at. */
  const here = new Map<string, InsertClipUse[]>();
  const turns = new Map<string, number>();
  if (options.opening) {
    keep(here, { ...options.opening, usedAt: options.now });
    turns.set(options.opening.key, 0);
  }
  for (const use of options.shown ?? []) {
    keep(here, use);
    turns.set(use.key, 0);
  }
  const offers = new Map<string, InsertClip[]>();
  const offeredFrom = (folders: readonly string[], without: readonly string[] = []) => {
    const offer = [folders.join('\n'), ...without].join('\n\n');
    let offered = offers.get(offer);
    if (!offered) offers.set(offer, (offered = clipsOffered(clips, folders, without)));
    return offered;
  };
  /** Shown in this video already, and not marked as one that may come back. */
  const spent = (clip: InsertClip) => here.has(clip.key) && !clip.hints?.reusable;
  const uses: InsertClipUse[] = [];
  const placements: InsertPlacement[] = [];
  let zoomTurn = 0;

  for (const place of places) {
    const folders = poolFolders(place);
    const offered = offeredFrom(folders, place.without);
    const wanted = place.endMs - place.startMs;
    const enough = (clip: InsertClip) => clipRoomMs(clip) >= wanted;
    let long = offered.filter(enough);
    if (place.close?.length && long.every(spent)) {
      const fresh = offeredFrom(place.close, place.without).filter(
        clip => enough(clip) && !spent(clip)
      );
      if (fresh.length) long = fresh;
    }
    const longest = options.keepLength ? Math.max(...offered.map(clipRoomMs)) : 0;
    const pool = long.length
      ? long
      : options.keepLength
        ? offered.filter(clip => clipRoomMs(clip) === longest)
        : offered;
    if (!pool.length) continue;

    const { clip } = pool
      .map(entry => ({
        clip: entry,
        // A clip marked reusable may come back in the same video, from another spot.
        tier: here.has(entry.key)
          ? entry.hints?.reusable
            ? 1
            : 2
          : past.has(entry.key)
            ? 1
            : options.avoid?.has(entry.key)
              ? 0.5
              : 0,
        turn: turns.get(entry.key) ?? -1,
        rank: folders.findIndex(name => folderCovers(name, entry.folder)),
        usedAt: usedAt.get(entry.key) ?? -Infinity,
        order: order.get(entry.key) ?? 0
      }))
      .reduce((best, entry) =>
        (entry.tier - best.tier ||
          entry.turn - best.turn ||
          entry.rank - best.rank ||
          entry.usedAt - best.usedAt ||
          entry.order - best.order) < 0
          ? entry
          : best
      );

    const window = usableWindow(clip);
    const usable = window.endMs - window.startMs;
    // A kept length is the place's; the piece taken from the clip is as much of it as there is.
    const length = options.keepLength
      ? Math.min(wanted, usable)
      : Math.max(INSERTS_MIN_SLOT_MS, Math.min(wanted, usable));
    const loop = !options.keepLength && usable < length;
    const room = Math.max(0, usable - length);

    // A piece that has not been shown yet, when the clip is long enough to have one.
    const shown = here.has(clip.key);
    const previous = [...(past.get(clip.key) ?? []), ...(here.get(clip.key) ?? [])];
    let offset = window.startMs;
    let fresh = previous.length === 0;
    if (!loop && room > 0) {
      const tries = 12;
      offset = window.startMs + Math.round(random() * room);
      for (let attempt = 0; attempt < tries; attempt += 1) {
        const candidate = window.startMs + Math.round(random() * room);
        if (
          !previous.some(use => overlaps(use, { startMs: candidate, endMs: candidate + length }))
        ) {
          offset = candidate;
          fresh = true;
          break;
        }
      }
    }

    let zoom: InsertPlacement['zoom'] = 'none';
    if (options.zoom === 'in' || options.zoom === 'out' || options.zoom === 'combo')
      zoom = options.zoom;
    else if (options.zoom === 'alternate') zoom = zoomTurn++ % 2 === 0 ? 'in' : 'out';

    const use = { key: clip.key, startMs: offset, endMs: offset + length, usedAt: options.now };
    uses.push(use);
    keep(here, use);
    turns.set(clip.key, uses.length);
    placements.push({
      slotIndex: place.index,
      startMs: place.startMs,
      endMs: options.keepLength ? place.endMs : place.startMs + length,
      folder: place.folder,
      ...(place.also?.length ? { also: place.also } : {}),
      kind: place.kind,
      ...(place.match ? { match: place.match } : {}),
      ...(place.about ? { about: place.about } : {}),
      clipKey: clip.key,
      clipOffsetMs: loop ? window.startMs : offset,
      loop,
      reused: previous.length > 0 && (!fresh || shown),
      zoom
    });
  }
  return { placements, uses };
}

/**
 * The hook for one variation: the least used hook first, so N variations show N different
 * hooks while the folder has them.
 */
export function pickHookClip(
  hooks: readonly InsertClip[],
  history: readonly InsertClipUse[],
  seed: number
): { clip: InsertClip; reused: boolean } | null {
  if (!hooks.length) return null;
  const random = seededRandom(seed ^ 0x5bd1e995);
  const count = (key: string) => history.filter(use => use.key === key).length;
  const last = (key: string) =>
    Math.max(-Infinity, ...history.filter(use => use.key === key).map(use => use.usedAt));
  const ranked = hooks
    .map(clip => ({ clip, jitter: random() }))
    .sort(
      (a, b) =>
        Math.min(1, count(a.clip.key)) - Math.min(1, count(b.clip.key)) ||
        last(a.clip.key) - last(b.clip.key) ||
        a.jitter - b.jitter
    );
  return { clip: ranked[0].clip, reused: count(ranked[0].clip.key) > 0 };
}

/** Every hook a job may open with: the hooks folder, and clips whose note calls them a hook. */
export function insertHookPool(
  hooks: readonly InsertClip[],
  clips: readonly InsertClip[]
): InsertClip[] {
  return [
    ...hooks,
    ...clips.filter(clip => clip.hints?.hook && !hooks.some(hook => hook.key === clip.key))
  ];
}

// ---------------------------------------------------------------- timeline edits

/**
 * The edits the timeline makes before export. Each one returns a new list and leaves the
 * others untouched, so the screen can undo by keeping the old list. Nothing is rendered
 * until Export: these only move numbers.
 */

/**
 * Puts another clip from the same folders in one insert's place ("оновити").
 *
 * Same slot, same length, same zoom; a different clip when the folders have one, otherwise a
 * different piece of the same clip. The rest of the video counts as already used, so the
 * new pick does not repeat a neighbour.
 */
export function rerollInsertPlacement(
  placements: readonly InsertPlacement[],
  slotIndex: number,
  clips: readonly InsertClip[],
  options: { seed: number; history?: readonly InsertClipUse[]; now: number }
): InsertPlacement[] {
  const current = placements.find(placement => placement.slotIndex === slotIndex);
  if (!current) return [...placements];
  const folders = poolFolders(current);
  const inside = clips.filter(clip => folders.some(name => folderCovers(name, clip.folder)));
  const others = inside.filter(clip => clip.key !== current.clipKey);
  const pool = others.some(clip => !clip.hints?.avoid) ? others : inside;
  const length = current.endMs - current.startMs;
  const history: InsertClipUse[] = [
    ...(options.history ?? []),
    ...placements.map(placement => ({
      key: placement.clipKey,
      startMs: placement.clipOffsetMs,
      endMs: placement.clipOffsetMs + (placement.endMs - placement.startMs),
      usedAt: options.now
    }))
  ];
  const { placements: picked } = pickInsertClips(
    [
      {
        index: slotIndex,
        startMs: current.startMs,
        endMs: current.endMs,
        folder: current.folder,
        also: current.also,
        kind: current.kind
      }
    ],
    pool,
    { seed: options.seed, zoom: current.zoom, history, now: options.now }
  );
  const next = picked[0];
  if (!next || next.endMs - next.startMs !== length) return [...placements];
  return placements.map(placement => (placement.slotIndex === slotIndex ? next : placement));
}

/**
 * Moves or stretches one insert to `startMs`..`endMs`, as far as allowed.
 *
 * It stays between its neighbours, inside the video and after `floorMs` (the hook), keeps at least
 * `INSERTS_MIN_SLOT_MS`, and a clip that is not looped grows only as far as its usable part
 * goes ("якщо дозволяє розмір"). Returns the list unchanged when nothing fits.
 */
export function adjustInsertPlacement(
  placements: readonly InsertPlacement[],
  slotIndex: number,
  range: { startMs: number; endMs: number },
  context: { videoMs: number; clip: InsertClip | null; floorMs?: number }
): InsertPlacement[] {
  const ordered = [...placements].sort((a, b) => a.startMs - b.startMs);
  const position = ordered.findIndex(placement => placement.slotIndex === slotIndex);
  if (position < 0) return [...placements];
  const current = ordered[position];
  const floor = Math.max(context.floorMs ?? 0, ordered[position - 1]?.endMs ?? 0);
  const ceiling = Math.min(ordered[position + 1]?.startMs ?? Infinity, context.videoMs);
  const clipRoom =
    current.loop || !context.clip
      ? Infinity
      : usableWindow(context.clip).endMs - current.clipOffsetMs;

  const wanted = Math.round(range.endMs - range.startMs);
  let start: number;
  let end: number;
  if (wanted === current.endMs - current.startMs) {
    // A move keeps its length and stops at whatever it runs into.
    const length = Math.min(wanted, ceiling - floor);
    start = Math.round(Math.max(floor, Math.min(range.startMs, ceiling - length)));
    end = start + length;
  } else {
    start = Math.round(Math.max(floor, Math.min(range.startMs, ceiling - INSERTS_MIN_SLOT_MS)));
    end = Math.round(Math.min(ceiling, range.endMs, start + clipRoom));
  }
  if (end - start < INSERTS_MIN_SLOT_MS || end - start > clipRoom) return [...placements];
  return placements.map(placement =>
    placement.slotIndex === slotIndex ? { ...placement, startMs: start, endMs: end } : placement
  );
}
