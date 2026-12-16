/**
 * Auto b-roll inserts ("Вставки"): the pure half of the feature.
 *
 * A voiceover video comes in with its word timings (whisper), plus folders of short clips
 * named by theme ("гроші", "ліки", "лабораторія"). This module decides, with no I/O:
 *
 *  1. where inserts go (`buildInsertSlots`): on a fixed or random rhythm, snapped to the
 *     nearest pause between words so the picture never changes in the middle of a word;
 *  2. which folder fills each slot (`allocateInsertFolders`): slots the user's wish places
 *     ("Інтро на початку") and the AI's thematic picks are kept, and every slot the AI
 *     marked as plain filler is shared out between the wished folders in exactly the
 *     requested proportions ("місто 70 / природа 30");
 *  3. which clip, and which piece of it (`pickInsertClips`): no clip twice in one video,
 *     unused clips first across variations, and a different piece of an already used clip
 *     before falling back to the least recently used one.
 *
 * The agent renders the result; the Edge Function asks Claude for the thematic picks. Both
 * import from here, so the contract between them is one file.
 */

import type { PlacedZoom } from './inserts-zoom.js';

/** Folders one plan may name; a picked folder brings every subfolder that holds clips. */
export const INSERTS_MAX_FOLDERS = 60;
/** A folder's name in the plan: its path from the picked folder, "Природа / Гори". */
export const INSERTS_FOLDER_NAME_MAX_CHARS = 120;
export const INSERTS_MAX_SLOTS = 400;
export const INSERTS_MIN_SLOT_MS = 600;
/** How far a slot edge may move to land in a pause between words. */
export const INSERTS_SNAP_WINDOW_MS = 800;
/** The voiceover a slot is described by reaches this far before and after it. */
export const INSERTS_PHRASE_CONTEXT_MS = 1200;

export type InsertTimingMode = 'fixed' | 'random' | 'full';
export type InsertZoom = 'in' | 'out' | 'alternate' | 'combo' | 'none';
export type InsertMemoryScope = 'off' | 'job' | 'global';
export type InsertCaptionStyle = 'none' | 'classic' | 'bold' | 'karaoke';

export interface InsertTimingSettings {
  mode: InsertTimingMode;
  /** Fixed and full modes: one insert starts every this many seconds. */
  everySeconds: number;
  /** Fixed mode: each insert lasts this long. */
  durationSeconds: number;
  /** Random mode: the gap between inserts, inclusive bounds. */
  randomGapSeconds: [number, number];
  /** Random mode: the length of an insert, inclusive bounds. */
  randomDurationSeconds: [number, number];
  /** No insert before this point, so the hook of the video stays on the speaker. */
  leadInSeconds: number;
}

export const DEFAULT_INSERT_TIMING: InsertTimingSettings = {
  mode: 'fixed',
  everySeconds: 5,
  durationSeconds: 3,
  randomGapSeconds: [2, 6],
  randomDurationSeconds: [2, 4],
  leadInSeconds: 1
};

/**
 * The hook: the first seconds of the video, chosen separately from the inserts.
 *
 * It is an insert like the others, only first: its picture covers the first seconds of the
 * voiceover while the voiceover's sound plays on, and the inserts start after it. A hook
 * folder gives each variation a different hook, which is how hooks get tested against each
 * other. `text` is an optional line written over the hook ("Ось що буде далі").
 */
export interface InsertHookSettings {
  source: 'none' | 'file' | 'folder';
  /** `file`: the hook video; `folder`: the folder hooks are drawn from. */
  path: string | null;
  durationSeconds: number;
  text: string;
}

export const INSERT_HOOK_MAX_SECONDS = 10;
/** A hook shorter than this is no hook. */
export const INSERT_HOOK_MIN_MS = 500;

export const DEFAULT_INSERT_HOOK: InsertHookSettings = {
  source: 'none',
  path: null,
  durationSeconds: 3,
  text: ''
};

/**
 * Background music under the whole video.
 *
 * Tracks come from a music folder; each variation takes the least used one. A track shorter
 * than the video is looped straight away. The two volumes are what the timeline's sliders
 * set, so the music never drowns the voice: `voiceVolume` scales the voiceover,
 * `musicVolume` the music, both as plain gain (1 = unchanged).
 */
export interface InsertMusicSettings {
  enabled: boolean;
  /** The folder tracks are drawn from. */
  path: string | null;
  voiceVolume: number;
  musicVolume: number;
}

export const INSERT_VOLUME_MAX = 2;

/** The gain a clip plays at when its volume was never set. */
export const DEFAULT_CLIP_VOLUME = 1;

/** A clip's gain with the missing and the damaged read as unchanged. */
export function clipVolume(volume: number | undefined): number {
  return clampVolume(volume ?? DEFAULT_CLIP_VOLUME, DEFAULT_CLIP_VOLUME);
}

export const DEFAULT_INSERT_MUSIC: InsertMusicSettings = {
  enabled: false,
  path: null,
  voiceVolume: 1,
  musicVolume: 0.2
};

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

/** A word with its time in the voiceover; the shape whisper's sidecar already carries. */
export interface InsertWord {
  text: string;
  startMs: number;
  endMs: number;
  /**
   * The words of one line the person wrote over the recognised one carry the same number:
   * `captionLines` never splits such a line and never joins it to another.
   */
  line?: number;
}

export interface InsertSlot {
  index: number;
  startMs: number;
  endMs: number;
  /** What is being said around this slot; the AI reads this, never the video. */
  phrase: string;
  /** Full mode: the slot may shrink to the clip's own length. */
  fitToClip: boolean;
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

const between = (random: () => number, [low, high]: [number, number]) =>
  low + (Math.max(low, high) - low) * random();

// ---------------------------------------------------------------- 1. slots

/**
 * The pauses between words, as candidate cut points (ms).
 *
 * The start and the end of every word are both acceptable: a cut at the end of a word is
 * in the pause after it.
 */
function cutPoints(words: readonly InsertWord[]): number[] {
  const points: number[] = [];
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index];
    const next = words[index + 1];
    if (!next) {
      points.push(word.endMs);
      continue;
    }
    // The middle of the gap is the least noticeable place; a zero gap is still a boundary.
    points.push(Math.round((word.endMs + Math.max(word.endMs, next.startMs)) / 2));
  }
  if (words.length) points.unshift(words[0].startMs);
  return points;
}

function snap(value: number, points: readonly number[]): number {
  let best = value;
  let distance = INSERTS_SNAP_WINDOW_MS + 1;
  for (const point of points) {
    const gap = Math.abs(point - value);
    if (gap < distance) {
      best = point;
      distance = gap;
    }
  }
  return distance <= INSERTS_SNAP_WINDOW_MS ? best : value;
}

export function phraseAround(
  words: readonly InsertWord[],
  startMs: number,
  endMs: number,
  contextMs = INSERTS_PHRASE_CONTEXT_MS
): string {
  return words
    .filter(word => word.endMs > startMs - contextMs && word.startMs < endMs + contextMs)
    .map(word => word.text.trim())
    .filter(Boolean)
    .join(' ');
}

/**
 * Where the inserts go.
 *
 * The rhythm comes from the settings; each edge is then moved to the nearest pause between
 * words when one is within reach. Slots never overlap and never run past the video.
 */
export function buildInsertSlots(
  words: readonly InsertWord[],
  durationMs: number,
  settings: InsertTimingSettings,
  seed = 1
): InsertSlot[] {
  const random = seededRandom(seed);
  const points = cutPoints(words);
  const slots: InsertSlot[] = [];
  const every = Math.max(1, settings.everySeconds) * 1000;
  // The rhythm runs on raw beats, so snapping one slot never drifts the ones after it.
  let beat = Math.max(0, settings.leadInSeconds * 1000);

  while (beat < durationMs && slots.length < INSERTS_MAX_SLOTS) {
    let rawStart = beat;
    let rawLength: number;
    if (settings.mode === 'random') {
      if (slots.length > 0) rawStart = beat + between(random, settings.randomGapSeconds) * 1000;
      rawLength = between(random, settings.randomDurationSeconds) * 1000;
    } else if (settings.mode === 'full') {
      // Up to just before the next beat; the clip's own length may shorten it later.
      rawLength = Math.max(1000, every - 1000);
    } else {
      rawLength = Math.min(settings.durationSeconds * 1000, every);
    }

    const previousEnd = slots.at(-1)?.endMs ?? 0;
    const startMs = Math.max(previousEnd, Math.round(snap(rawStart, points)));
    const endMs = Math.min(durationMs, Math.round(snap(startMs + rawLength, points)));
    if (startMs >= durationMs) break;
    if (endMs - startMs >= INSERTS_MIN_SLOT_MS) {
      slots.push({
        index: slots.length,
        startMs,
        endMs,
        phrase: phraseAround(words, startMs, endMs),
        fitToClip: settings.mode === 'full'
      });
    }
    // Random mode measures its gap from the end of the last insert; the others keep a beat.
    beat =
      settings.mode === 'random'
        ? Math.max(endMs, rawStart + INSERTS_MIN_SLOT_MS)
        : rawStart + every;
  }
  return slots;
}

// ---------------------------------------------------------------- 2. folders

export interface InsertFolder {
  /** The folder's own name, as the user sees it; also the key the AI answers with. */
  name: string;
  /** Optional one-line description that helps the AI ("жінки 40+, кухня"). */
  description?: string;
}

/** What Claude answers, validated by `parseInsertsAiPlan` before anything trusts it. */
export interface InsertsAiPlan {
  /**
   * `placed`: the wish itself says what goes in this slot, or what must not ("Інтро на
   * початку", "без теки Б перші 5 с"); it wins over the phrase and over the shares.
   */
  slots: { index: number; folder: string; kind: 'theme' | 'placed' | 'fill' }[];
  /** The user's free-text wish, read into folder shares; empty when there was none. */
  wish: { folder: string; share: number }[];
}

export type InsertAssignmentKind = 'theme' | 'wish' | 'fill';

export interface InsertAssignment {
  slotIndex: number;
  folder: string;
  kind: InsertAssignmentKind;
}

/** A folder name as its path: "Природа / Гори" is ["Природа", "Гори"]. */
const parts = (name: string) =>
  name
    .normalize('NFKC')
    .split('/')
    .map(part => part.trim())
    .filter(Boolean);
// Read for every clip of every slot, so each name is split once.
const split = new Map<string, string[]>();
const segments = (name: string) => {
  let found = split.get(name);
  if (!found) split.set(name, (found = parts(name.toLocaleLowerCase())));
  return found;
};

/**
 * Where `name` sits inside the path `folder`, or -1. A name means that folder and everything
 * under it, so "Природа" (or "Природа / Гори") covers "Природа / Гори / Світанок": a wish or
 * an AI answer that names a parent draws from all its subfolders as one pool.
 */
function pathRun(folder: string, name: string): number {
  const outer = segments(folder);
  const inner = segments(name);
  if (!inner.length) return -1;
  for (let at = 0; at + inner.length <= outer.length; at += 1)
    if (inner.every((part, index) => part === outer[at + index])) return at;
  return -1;
}

export const folderCovers = (name: string, folder: string) => pathRun(folder, name) >= 0;

function resolveFolder(name: unknown, folders: readonly InsertFolder[]): string | null {
  if (typeof name !== 'string') return null;
  const key = segments(name).join('/');
  const exact = folders.find(folder => segments(folder.name).join('/') === key);
  if (exact) return exact.name;
  // A parent: spelled as the first folder under it spells it.
  for (const folder of folders) {
    const at = pathRun(folder.name, name);
    if (at >= 0)
      return parts(folder.name)
        .slice(at, at + segments(name).length)
        .join(' / ');
  }
  return null;
}

/**
 * Reads the model's JSON defensively.
 *
 * A folder the user does not have, a slot that does not exist, a negative share: each is
 * dropped rather than trusted, so a confused answer degrades to "fill evenly" instead of a
 * crash or a missing clip.
 */
export function parseInsertsAiPlan(
  value: unknown,
  folders: readonly InsertFolder[],
  slotCount: number
): InsertsAiPlan {
  const record = (value ?? {}) as Record<string, unknown>;
  const slots: InsertsAiPlan['slots'] = [];
  const seen = new Set<number>();
  for (const raw of Array.isArray(record.slots) ? record.slots : []) {
    const item = (raw ?? {}) as Record<string, unknown>;
    const index = typeof item.index === 'number' ? Math.trunc(item.index) : -1;
    if (index < 0 || index >= slotCount || seen.has(index)) continue;
    const folder = resolveFolder(item.folder, folders);
    const kind = folder && (item.kind === 'theme' || item.kind === 'placed') ? item.kind : 'fill';
    seen.add(index);
    slots.push({ index, folder: folder ?? '', kind });
  }
  const wish: InsertsAiPlan['wish'] = [];
  for (const raw of Array.isArray(record.wish) ? record.wish : []) {
    const item = (raw ?? {}) as Record<string, unknown>;
    const folder = resolveFolder(item.folder, folders);
    const share = typeof item.share === 'number' && Number.isFinite(item.share) ? item.share : 0;
    if (!folder || share <= 0) continue;
    const existing = wish.find(entry => entry.folder === folder);
    if (existing) existing.share += share;
    else wish.push({ folder, share });
  }
  return { slots: slots.sort((a, b) => a.index - b.index), wish };
}

/**
 * Whole counts for each share that add up to `total` exactly (largest remainder).
 *
 * This is why "70 / 30" over 10 filler slots is 7 and 3, not "about" that.
 */
export function apportion(shares: readonly number[], total: number): number[] {
  const sum = shares.reduce((acc, share) => acc + Math.max(0, share), 0);
  if (total <= 0 || sum <= 0) return shares.map(() => 0);
  const exact = shares.map(share => (Math.max(0, share) / sum) * total);
  const counts = exact.map(Math.floor);
  let left = total - counts.reduce((acc, count) => acc + count, 0);
  const order = exact
    .map((value, index) => ({ index, remainder: value - Math.floor(value) }))
    .sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  for (const { index } of order) {
    if (left <= 0) break;
    counts[index] += 1;
    left -= 1;
  }
  return counts;
}

/**
 * Spreads counts evenly over a sequence (smooth weighted round-robin), so 7×A and 3×B come
 * out as A A B A A B A A B A rather than seven A's in a row.
 */
export function interleave<T>(items: readonly { value: T; count: number }[]): T[] {
  const total = items.reduce((acc, item) => acc + item.count, 0);
  const remaining = items.map(item => item.count);
  const credit = items.map(() => 0);
  const out: T[] = [];
  for (let step = 0; step < total; step += 1) {
    let best = -1;
    for (let index = 0; index < items.length; index += 1) {
      if (remaining[index] <= 0) continue;
      credit[index] += items[index].count;
      if (best < 0 || credit[index] > credit[best]) best = index;
    }
    credit[best] -= total;
    remaining[best] -= 1;
    out.push(items[best].value);
  }
  return out;
}

/**
 * The folder for every slot.
 *
 * - A slot the wish placed, or the AI tied to a theme, keeps its folder.
 * - Every other slot is filler. With a wish, filler slots are shared between the wished
 *   folders in exactly the wished proportions, spread evenly through the video. Without
 *   one, the AI's own suggestion is used, and failing that the folders take turns.
 */
export function allocateInsertFolders(
  slots: readonly InsertSlot[],
  plan: InsertsAiPlan,
  folders: readonly InsertFolder[]
): InsertAssignment[] {
  const byIndex = new Map(plan.slots.map(slot => [slot.index, slot]));
  const assignments: InsertAssignment[] = [];
  const filler: number[] = [];
  for (const slot of slots) {
    const pick = byIndex.get(slot.index);
    if (pick && pick.kind !== 'fill' && pick.folder) {
      const kind = pick.kind === 'placed' ? 'wish' : 'theme';
      assignments.push({ slotIndex: slot.index, folder: pick.folder, kind });
    } else {
      filler.push(slot.index);
    }
  }

  if (filler.length && plan.wish.length) {
    const counts = apportion(
      plan.wish.map(entry => entry.share),
      filler.length
    );
    const order = interleave(
      plan.wish.map((entry, index) => ({ value: entry.folder, count: counts[index] }))
    );
    filler.forEach((slotIndex, position) =>
      assignments.push({ slotIndex, folder: order[position], kind: 'wish' })
    );
  } else {
    filler.forEach((slotIndex, position) => {
      const suggested = byIndex.get(slotIndex)?.folder;
      const folder = suggested || folders[position % Math.max(1, folders.length)]?.name;
      if (folder) assignments.push({ slotIndex, folder, kind: 'fill' });
    });
  }
  return assignments.sort((a, b) => a.slotIndex - b.slotIndex);
}

// ---------------------------------------------------------------- 3. clips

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

/** Folder hints apply to every clip in it; the clip's own note wins where both speak. */
export function mergeClipHints(
  folder: InsertClipHints | undefined,
  clip: InsertClipHints | undefined
): InsertClipHints | undefined {
  const merged = { ...folder, ...clip };
  return Object.keys(merged).length ? merged : undefined;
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

/** One past use of a piece of a clip. */
export interface InsertClipUse {
  key: string;
  startMs: number;
  endMs: number;
  /** Monotonic: larger means more recent (a timestamp in the journal, a counter in a job). */
  usedAt: number;
}

export interface InsertPlacement {
  slotIndex: number;
  startMs: number;
  endMs: number;
  folder: string;
  kind: InsertAssignmentKind;
  clipKey: string;
  /** Where inside the clip the insert starts. */
  clipOffsetMs: number;
  /** The clip is shorter than the slot and is looped to fill it. */
  loop: boolean;
  /** This piece, or this clip, was already used before; shown to the buyer for review. */
  reused: boolean;
  zoom: PlacedZoom;
  /** The clip's own sound, as plain gain (1 when absent); the inserts lane's mute multiplies it. */
  volume?: number;
}

export interface PickClipsOptions {
  seed: number;
  zoom: InsertZoom | 'combo';
  /** Earlier uses to avoid (a job's other variations, or the global journal). */
  history: readonly InsertClipUse[];
  /** Used as `usedAt` for this variation's own uses. */
  now: number;
}

const overlaps = (a: { startMs: number; endMs: number }, b: { startMs: number; endMs: number }) =>
  a.startMs < b.endMs && b.startMs < a.endMs;

/**
 * Chooses a clip and a piece of it for every assigned slot.
 *
 * Preference order for each slot: a clip never used (by history or earlier in this video),
 * then a clip used before but not in this video, at a piece that does not overlap its old
 * uses, then the least recently used clip. A clip already in this video is reused only when
 * its folder has nothing else.
 */
export function pickInsertClips(
  slots: readonly InsertSlot[],
  assignments: readonly InsertAssignment[],
  clips: readonly InsertClip[],
  options: PickClipsOptions
): { placements: InsertPlacement[]; uses: InsertClipUse[] } {
  const random = seededRandom(options.seed);
  const slotByIndex = new Map(slots.map(slot => [slot.index, slot]));
  const uses: InsertClipUse[] = [];
  const history = [...options.history];
  const placements: InsertPlacement[] = [];
  let zoomTurn = 0;

  for (const assignment of assignments) {
    const slot = slotByIndex.get(assignment.slotIndex);
    if (!slot) continue;
    const inFolder = clips.filter(clip => folderCovers(assignment.folder, clip.folder));
    const preferred = inFolder.filter(clip => !clip.hints?.avoid);
    const pool = preferred.length ? preferred : inFolder;
    if (!pool.length) continue;

    const inThisVideo = new Set(uses.map(use => use.key));
    const pastUses = (key: string) => history.filter(use => use.key === key);
    const lastUsed = (key: string) => Math.max(-Infinity, ...pastUses(key).map(use => use.usedAt));
    const ranked = pool
      .map(clip => ({ clip, jitter: random() }))
      .sort((a, b) => {
        // A clip marked reusable may come back in the same video, from another spot.
        const tier = (clip: InsertClip) =>
          inThisVideo.has(clip.key)
            ? clip.hints?.reusable
              ? 1
              : 2
            : pastUses(clip.key).length
              ? 1
              : 0;
        return (
          tier(a.clip) - tier(b.clip) ||
          lastUsed(a.clip.key) - lastUsed(b.clip.key) ||
          a.jitter - b.jitter
        );
      });
    const clip = ranked[0].clip;

    const window = usableWindow(clip);
    const usable = window.endMs - window.startMs;
    let length = slot.endMs - slot.startMs;
    // A clip shorter than its slot ends the insert with the clip; it is never looped.
    length = Math.max(INSERTS_MIN_SLOT_MS, Math.min(length, usable));
    const loop = usable < length;
    const room = Math.max(0, usable - length);

    // A piece that has not been shown yet, when the clip is long enough to have one.
    const previous = [...pastUses(clip.key), ...uses.filter(use => use.key === clip.key)];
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
    placements.push({
      slotIndex: slot.index,
      startMs: slot.startMs,
      endMs: slot.startMs + length,
      folder: assignment.folder,
      kind: assignment.kind,
      clipKey: clip.key,
      clipOffsetMs: loop ? window.startMs : offset,
      loop,
      reused: previous.length > 0 && (!fresh || inThisVideo.has(clip.key)),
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

// ---------------------------------------------------------------- one job

export interface InsertsJobSettings {
  timing: InsertTimingSettings;
  zoom: InsertZoom;
  memory: InsertMemoryScope;
  captions: InsertCaptionStyle;
  captionLayout: InsertCaptionLayout;
  hook: InsertHookSettings;
  music: InsertMusicSettings;
  /** Free text, e.g. "місто 70%, природа 30%". */
  wish: string;
  /** How many differently cut videos to make from one voiceover. */
  variations: number;
  /** x264 CRF of the final file; the compressor's default quality. */
  crf: number;
  seed: number;
}

export const INSERTS_MAX_VARIATIONS = 10;

export const DEFAULT_INSERTS_SETTINGS: InsertsJobSettings = {
  timing: DEFAULT_INSERT_TIMING,
  zoom: 'combo',
  memory: 'job',
  captions: 'karaoke',
  captionLayout: DEFAULT_INSERT_CAPTION_LAYOUT,
  hook: DEFAULT_INSERT_HOOK,
  music: DEFAULT_INSERT_MUSIC,
  wish: '',
  variations: 1,
  crf: 23,
  seed: 1
};

export interface InsertsVariationPlan {
  variation: number;
  placements: InsertPlacement[];
  /** `offsetMs`: where in the hook clip to start, from its note ("після 2 сек"). */
  hook: { clipKey: string; reused: boolean; offsetMs: number } | null;
  /** The background track; looped by the render when shorter than the video. */
  music: { clipKey: string; reused: boolean; offsetMs: number } | null;
  uses: InsertClipUse[];
}

/**
 * Every variation of one job, from one AI answer.
 *
 * The text and the folders are decided once; each variation then takes its own clips and
 * pieces, seeing the uses of the variations before it (and the global journal when memory
 * is on), so variation 2 does not repeat variation 1.
 */
export function planInsertsVariations(input: {
  slots: readonly InsertSlot[];
  assignments: readonly InsertAssignment[];
  clips: readonly InsertClip[];
  hooks: readonly InsertClip[];
  /** Tracks of the music folder; empty or absent when music is off. */
  music?: readonly InsertClip[];
  settings: InsertsJobSettings;
  /** The persisted journal; ignored unless memory is `global`. */
  journal: readonly InsertClipUse[];
  now: number;
  /**
   * What opens each variation and plays under it already, by variation. It was chosen on the
   * timeline, so it stays while its folder still has it, and the inserts are planned around it.
   */
  standing?: readonly {
    hook: { clipKey: string; offsetMs: number } | null;
    music: { clipKey: string; offsetMs: number } | null;
  }[];
}): InsertsVariationPlan[] {
  const { settings } = input;
  const count = Math.min(INSERTS_MAX_VARIATIONS, Math.max(1, Math.trunc(settings.variations)));
  let history: InsertClipUse[] = settings.memory === 'global' ? [...input.journal] : [];
  /** The one that stands when the pool has it, else the least used. */
  const opening = (
    pool: readonly InsertClip[],
    stands: { clipKey: string; offsetMs: number } | null | undefined,
    seed: number
  ) => {
    const kept = stands && pool.find(clip => clip.key === stands.clipKey);
    const pick = kept
      ? { clip: kept, reused: history.some(use => use.key === kept.key) }
      : pickHookClip(pool, history, seed);
    return (
      pick && {
        clipKey: pick.clip.key,
        reused: pick.reused,
        offsetMs: kept ? stands.offsetMs : usableWindow(pick.clip).startMs
      }
    );
  };
  const plans: InsertsVariationPlan[] = [];
  for (let variation = 0; variation < count; variation += 1) {
    const seed = settings.seed + variation * 7919;
    // The hook first; the one chosen opens this video instead of also appearing inside it.
    const stands = input.standing?.[variation];
    const hookPool = insertHookPool(input.hooks, input.clips);
    const hook = settings.hook.source === 'folder' ? opening(hookPool, stands?.hook, seed) : null;
    const clips = hook
      ? input.clips.map(clip =>
          clip.key === hook.clipKey ? { ...clip, hints: { ...clip.hints, avoid: true } } : clip
        )
      : input.clips;
    const { placements, uses } = pickInsertClips(input.slots, input.assignments, clips, {
      seed,
      zoom: settings.zoom,
      history,
      now: input.now + variation
    });
    // Music rotates like hooks: each variation gets the least used track.
    const music =
      settings.music?.enabled && input.music?.length
        ? opening(input.music, stands?.music, seed ^ 0x2545f491)
        : null;
    const hookUse: InsertClipUse[] = [hook, music].flatMap(pick =>
      pick ? [{ key: pick.clipKey, startMs: 0, endMs: 1, usedAt: input.now + variation }] : []
    );
    plans.push({ variation, placements, hook, music, uses: [...uses, ...hookUse] });
    // `off` still avoids repeats inside each video; it just forgets between them.
    if (settings.memory !== 'off') history = [...history, ...uses, ...hookUse];
  }
  return plans;
}

// ---------------------------------------------------------------- timeline edits

/**
 * The edits the timeline makes before export. Each one returns a new list and leaves the
 * others untouched, so the screen can undo by keeping the old list. Nothing is rendered
 * until Export: these only move numbers.
 */

/** Takes one insert out; the voiceover shows through where it was. */
export function removeInsertPlacement(
  placements: readonly InsertPlacement[],
  slotIndex: number
): InsertPlacement[] {
  return placements.filter(placement => placement.slotIndex !== slotIndex);
}

/**
 * Puts another clip from the same folder in one insert's place ("оновити").
 *
 * Same slot, same length, same zoom; a different clip when the folder has one, otherwise a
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
  const inFolder = clips.filter(clip => folderCovers(current.folder, clip.folder));
  const others = inFolder.filter(clip => clip.key !== current.clipKey);
  const pool = others.some(clip => !clip.hints?.avoid) ? others : inFolder;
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
        phrase: '',
        fitToClip: false
      }
    ],
    [{ slotIndex, folder: current.folder, kind: current.kind }],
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

// ---------------------------------------------------------------- the AI request

/** What the web sends to the Edge Function; small, text only, no media. */
export interface InsertsPlanRequest {
  folders: InsertFolder[];
  /** `atSeconds`: where the slot starts in the voiceover, so the wish can say "first 5 s". */
  slots: { index: number; phrase: string; atSeconds?: number }[];
  /** Free text, e.g. "місто 70%, природа 30%". */
  wish: string;
  language?: string;
}

export const INSERTS_WISH_MAX_CHARS = 400;
export const INSERTS_PHRASE_MAX_CHARS = 400;

/**
 * JSON Schema for the model's answer (structured outputs).
 *
 * A folder is answered by its number in the list the message gives (`insertsPlanChoices`), not
 * by its name: a name may be a 120-character path, and 400 slots of names would not fit the
 * answer's token limit. `insertsAnswerFolderNames` turns the numbers back into names.
 */
export const INSERTS_AI_PLAN_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['slots', 'wish'],
  properties: {
    slots: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['index', 'folder', 'kind'],
        properties: {
          index: { type: 'integer' },
          folder: { type: 'integer' },
          kind: { type: 'string', enum: ['theme', 'placed', 'fill'] }
        }
      }
    },
    wish: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['folder', 'share'],
        properties: {
          folder: { type: 'integer' },
          share: { type: 'number' }
        }
      }
    }
  }
} as const;

export const INSERTS_SYSTEM_PROMPT = `You choose b-roll folders for a short advertising video.

You get the numbered list of clip folders (each a number in brackets and a name, sometimes with a
one-line description), each insert slot with the second of the voiceover where it starts and the
phrase heard around it, and the editor's optional wish in their own words.

Always answer a folder by its number from the list, never by its name.

For each slot:
- If the wish says what should, or should not, be in this slot (by time, by order, by what is
  being said: "Інтро на початку", "без теки Б перші 5 с", "в кінці тека Фінал"), answer the
  folder that follows the wish with kind "placed". The wish wins over the phrase.
- Otherwise, if the phrase clearly talks about something one folder shows (a place, an object,
  people, an action...), answer that folder with kind "theme", unless the wish rules
  that folder out.
- Otherwise answer kind "fill" and the folder you would use as a neutral filler, following any
  preference in the wish.
A name may be a path of folders inside folders, joined by " / "; a folder marked "(everything
under it)" is a parent: it stands for all the listed folders under it as one pool. When the wish
or the phrase fits a parent ("Місто" for "Місто / Ніч" and "Місто / День"), answer the parent.
Judge meaning, not shared words, in any language. Never answer a folder the wish rules out for
that slot.

Also read the wish into shares of folders when it gives a mix, e.g. "місто 70%, природа 30%"
with місто as [2] and природа as [5] becomes [{"folder":2,"share":0.7},{"folder":5,"share":0.3}].
Map loose wording to the closest listed folder. With no wish, or a wish that gives no mix of
listed folders, answer an empty list. Do not invent shares the editor did not ask for.`;

/** One folder name as the model reads it: its path parts joined by " / ". */
const spelled = (name: string) => parts(name).join(' / ');

/**
 * The folders the model may answer, by number: every folder of the request in its order, then
 * every parent of a path that is not itself a folder of the request ("Місто" for "Місто / Ніч"),
 * so an answer that means "anything under it" still fits in one integer.
 */
export function insertsPlanChoices(
  folders: readonly InsertFolder[]
): { name: string; description?: string; parent: boolean }[] {
  const listed = folders.slice(0, INSERTS_MAX_FOLDERS);
  const seen = new Set<string>();
  const choices: { name: string; description?: string; parent: boolean }[] = [];
  for (const folder of listed) {
    const key = segments(folder.name).join('/');
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const description = folder.description?.trim().slice(0, 160);
    choices.push({
      name: spelled(folder.name),
      ...(description ? { description } : {}),
      parent: false
    });
  }
  for (const folder of listed) {
    const path = parts(folder.name);
    for (let depth = 1; depth < path.length; depth += 1) {
      const name = path.slice(0, depth).join(' / ');
      const key = segments(name).join('/');
      if (seen.has(key)) continue;
      seen.add(key);
      choices.push({ name, parent: true });
    }
  }
  return choices;
}

/**
 * The model's answer with each folder number turned back into its name, ready for
 * `parseInsertsAiPlan`. A number outside the list becomes no folder (the slot is filler, the
 * share is dropped); anything that is not an object is passed on for the parser to reject.
 */
export function insertsAnswerFolderNames(
  value: unknown,
  folders: readonly InsertFolder[]
): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const choices = insertsPlanChoices(folders);
  const name = (folder: unknown) =>
    typeof folder === 'number' && Number.isInteger(folder) && folder >= 0 && folder < choices.length
      ? choices[folder].name
      : null;
  const named = (list: unknown) =>
    Array.isArray(list)
      ? list.map(item =>
          item && typeof item === 'object'
            ? {
                ...(item as Record<string, unknown>),
                folder: name((item as { folder?: unknown }).folder)
              }
            : item
        )
      : list;
  const record = value as Record<string, unknown>;
  return { ...record, slots: named(record.slots), wish: named(record.wish) };
}

/** The user message: data only, every field bounded. */
export function insertsPlanUserMessage(request: InsertsPlanRequest): string {
  const folders = insertsPlanChoices(request.folders)
    .map((choice, number) => {
      const tail = choice.parent
        ? ' (everything under it)'
        : choice.description
          ? `: ${choice.description}`
          : '';
      return `[${number}] ${choice.name}${tail}`;
    })
    .join('\n');
  const slots = request.slots
    .slice(0, INSERTS_MAX_SLOTS)
    .map(slot => {
      const at = typeof slot.atSeconds === 'number' ? ` (${slot.atSeconds} s)` : '';
      return `${slot.index}${at}: ${slot.phrase.slice(0, INSERTS_PHRASE_MAX_CHARS)}`;
    })
    .join('\n');
  const wish = request.wish.trim().slice(0, INSERTS_WISH_MAX_CHARS);
  return `<folders>\n${folders}\n</folders>\n\n<slots>\n${slots}\n</slots>\n\n<wish>${wish}</wish>`;
}
