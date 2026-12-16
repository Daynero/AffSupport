/**
 * Where the inserts stand (087): under the words they are about.
 *
 * The voiceover is cut into phrases (`speechPhrases`). The AI says of each which folder shows
 * what is being talked about (`inserts-ask.ts`). `layInserts` turns that into inserts: while the
 * talk stays on one thing that thing is on screen, one clip after another when it takes several;
 * where the words name nothing the folders have, an insert comes by the rhythm.
 *
 * Nothing on the picture blinks, whatever the answer, the rhythm and the clips are:
 * - an insert is seen for `INSERT_SHOWN_MIN_MS` to `INSERT_SHOWN_MAX_MS`;
 * - the video itself, before the first insert, between two and after the last one, is seen for
 *   at least `INSERT_SHOWN_MIN_MS` or not at all: inserts may follow one another.
 *
 * The answer is kept with the montage. Another rhythm is laid from the same answer, at once and
 * for nothing: only what was said about the words is paid for.
 */

import type { InsertsAiPlan } from './inserts-ask.js';
import {
  clipRoomMs,
  clipsOffered,
  DEFAULT_INSERT_TIMING,
  folderCovers,
  INSERT_HOOK_MIN_MS,
  INSERT_SHOWN_MAX_MS,
  INSERT_SHOWN_MIN_MS,
  INSERTS_MAX_SLOTS,
  INSERTS_MAX_VARIATIONS,
  pickHookClip,
  pickInsertClips,
  seededRandom,
  usableWindow,
  type InsertClip,
  type InsertClipUse,
  type InsertPlace,
  type InsertPlacement,
  type InsertTimingMode,
  type InsertTimingSettings,
  type InsertWord,
  type InsertZoom
} from './inserts.js';

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

// ---------------------------------------------------------------- the rhythm

/**
 * How often a new insert may begin. Quicker than an insert and the speaker can take turns, two
 * or three inserts go one after another before the speaker is back; without pauses it is as
 * long as an insert may be.
 */
export const INSERT_EVERY_SECONDS: Readonly<Record<InsertTimingMode, readonly [number, number]>> = {
  fixed: [INSERT_SHOWN_MIN_MS / 1000 + 1, 60],
  full: [INSERT_SHOWN_MIN_MS / 1000, INSERT_SHOWN_MAX_MS / 1000]
};
/** The gap before the first insert: none at all, or within these. */
export const INSERT_LEAD_IN_SECONDS: readonly [number, number] = [INSERT_SHOWN_MIN_MS / 1000, 30];

const secondsOr = (value: unknown, fallback: number) =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;

/** A rhythm brought inside the rules: one typed in, and one saved before they were made. */
export function steadyTiming(
  timing: Partial<Record<keyof InsertTimingSettings, unknown>> | null | undefined
): InsertTimingSettings {
  const mode: InsertTimingMode = timing?.mode === 'full' ? 'full' : 'fixed';
  const leadIn = secondsOr(timing?.leadInSeconds, DEFAULT_INSERT_TIMING.leadInSeconds);
  return {
    mode,
    everySeconds: clamp(
      secondsOr(timing?.everySeconds, DEFAULT_INSERT_TIMING.everySeconds),
      ...INSERT_EVERY_SECONDS[mode]
    ),
    leadInSeconds: leadIn > 0 ? clamp(leadIn, ...INSERT_LEAD_IN_SECONDS) : 0
  };
}

// ---------------------------------------------------------------- the phrases

/** A piece of the voiceover that is read as one thing. */
export interface SpokenPhrase {
  index: number;
  startMs: number;
  endMs: number;
  text: string;
}

/** A pause this long ends a phrase; after a longer one the picture does not belong to it. */
const PHRASE_PAUSE_MS = 350;
const SILENCE_MS = 1000;
/** A phrase ends at a mark once it is this long, and anywhere once it is that long. */
const PHRASE_SHORT_MS = 1200;
const PHRASE_LONG_MS = 4000;
/** The picture changes this much before the next word is heard, when the pause allows. */
const BEFORE_WORD_MS = 200;

/** A word that ends a sentence or a part of one, with whatever closes it: «…так!», "сто,". */
const ENDS_PART = /[.!?…。！？,;:–—]["'»”’)]*$/u;

/** Where the picture may change between two words: in the pause, just before the next one. */
const cutBetween = (before: InsertWord, after: InsertWord) => {
  const pause = Math.max(0, after.startMs - before.endMs);
  return Math.round(Math.max(before.endMs, after.startMs - Math.min(BEFORE_WORD_MS, pause / 2)));
};

/**
 * The voiceover in phrases of a few seconds, cut at sentences, commas and pauses. Each begins
 * where the one before it ended (the first, where the video begins) unless there is silence
 * before it. There are at most `limit`: a long talk is cut into longer pieces.
 */
export function speechPhrases(
  words: readonly InsertWord[],
  limit = INSERTS_MAX_SLOTS
): SpokenPhrase[] {
  const spoken = words.filter(word => word.text.trim());
  let groups: InsertWord[][] = [];
  let open: InsertWord[] = [];
  for (const [at, word] of spoken.entries()) {
    open.push(word);
    const next = spoken[at + 1];
    if (!next) break;
    const pause = next.startMs - word.endMs;
    const ended = pause >= PHRASE_PAUSE_MS || ENDS_PART.test(word.text.trim());
    if (
      pause >= SILENCE_MS ||
      (ended && word.endMs - open[0].startMs >= PHRASE_SHORT_MS) ||
      next.endMs - open[0].startMs > PHRASE_LONG_MS
    ) {
      groups.push(open);
      open = [];
    }
  }
  if (open.length) groups.push(open);
  while (groups.length > limit)
    groups = groups.flatMap((group, at) => (at % 2 ? [] : [[...group, ...(groups[at + 1] ?? [])]]));

  return groups.map((group, index) => {
    const before = groups[index - 1]?.at(-1) ?? { text: '', startMs: 0, endMs: 0 };
    const after = groups[index + 1]?.[0];
    const first = group[0];
    const last = group[group.length - 1];
    const silent = first.startMs - before.endMs >= SILENCE_MS;
    return {
      index,
      startMs: silent ? first.startMs - BEFORE_WORD_MS : index > 0 ? cutBetween(before, first) : 0,
      endMs:
        after && after.startMs - last.endMs < SILENCE_MS
          ? cutBetween(last, after)
          : last.endMs + BEFORE_WORD_MS,
      text: group.map(word => word.text.trim()).join(' ')
    };
  });
}

// ---------------------------------------------------------------- the answer

/** What is being talked about while a phrase is heard. */
export interface PhraseTheme {
  startMs: number;
  endMs: number;
  /** The folder that shows it; for `fill`, the one that would do while nothing fits. */
  folder: string;
  /** `placed`: the person's wish says what is shown here, whatever the words are. */
  kind: 'theme' | 'placed' | 'fill';
}

/** The AI's answer with the times it was said of: everything another rhythm is laid from. */
export interface InsertsAnswer {
  themes: PhraseTheme[];
  /** The mix the wish asks for where the words name nothing. */
  wish: InsertsAiPlan['wish'];
  /** The folders the wish keeps out, and when. */
  without: { folder: string; startMs: number; endMs: number }[];
}

export function insertsAnswerOf(
  plan: InsertsAiPlan,
  phrases: readonly SpokenPhrase[],
  durationMs: number
): InsertsAnswer {
  const picks = new Map(plan.phrases.map(pick => [pick.index, pick]));
  return {
    themes: phrases.map(({ index, startMs, endMs }) => {
      const pick = picks.get(index);
      return { startMs, endMs, folder: pick?.folder ?? '', kind: pick?.kind ?? 'fill' };
    }),
    wish: plan.wish,
    // From the first phrase is from the start, to the last one is to the end.
    without: plan.without.map(({ folder, first, last }) => ({
      folder,
      startMs: first === 0 ? 0 : phrases[first].startMs,
      endMs: last === phrases.length - 1 ? durationMs : phrases[last].endMs
    }))
  };
}

// ---------------------------------------------------------------- the places

/** An insert that has its place; `folder` is null for one that came by the rhythm. */
export interface LaidInsert {
  startMs: number;
  endMs: number;
  folder: string | null;
  kind: PhraseTheme['kind'];
}

/** What a folder can show: its longest insert, and how much footage it has in all. */
interface FolderRoom {
  longestMs: number;
  footageMs: number;
}

interface LayInsertsInput {
  /** Where the picture is free from: the hook's end, 0 without one. */
  openMs: number;
  durationMs: number;
  words: readonly InsertWord[];
  answer: Pick<InsertsAnswer, 'themes' | 'without'>;
  timing: InsertTimingSettings;
  /** What a folder can show while the folders `without` names are kept out. */
  room: (folder: string, without: readonly string[]) => FolderRoom;
  /** The longest insert by the rhythm: every folder it may come from has clips that long. */
  longestFillMs: number;
  seed: number;
}

/*
 * What a layout is worth, in milliseconds of speech: the right picture under a word is worth
 * the word, a wrong one costs it. The rest only chooses between layouts that are as right.
 */
const WISHED = 1.5;
/** A clip that stays on while the words name nothing, and one that comes before its words. */
const STAYS_ON = 0.25;
const COMES_SOON = 1;
/** An insert a second away from the length it would best have, squared. */
const OFF_LENGTH = 120;
/** The speaker a second longer on screen than the rhythm asks for, squared; and shorter. */
const VIDEO_LONGER = 120;
const VIDEO_SHORTER = 80;
/**
 * Two inserts with no speaker between them, by how much longer than the shortest the rhythm
 * would have the speaker there, squared. A quick rhythm covers a subject whole; with a slow one
 * even a long subject has an insert and then the speaker.
 */
const JOINED = 160;
/** A picture that changes in the middle of a phrase. */
const MID_PHRASE = 60;
/** Without pauses the video is seen only where no clip can be. */
const VIDEO_IN_FULL = 3;
/** The speaker back before as many inserts have gone as a quick rhythm asks for. */
const BACK_EARLY = 300;
/** The longest the speaker is left for while there is a clip to show. */
const LONGEST_VIDEO_MS = 60_000;
/** How long one thing is best shown for, and how long inserts go on before the speaker is back. */
const SUBJECT_MS = 5000;
const RUN_MAX_MS = 21_000;

const NOTHING: readonly string[] = [];

/** The folders kept out at any moment of a stretch. */
const keptOut = (
  without: InsertsAnswer['without'],
  startMs: number,
  endMs: number
): readonly string[] =>
  without.length
    ? without
        .filter(entry => entry.startMs < endMs && entry.endMs > startMs)
        .map(entry => entry.folder)
    : NOTHING;

/** Every place the picture may change: between words, and here and there in a long silence. */
function cutsOf({ words, answer, openMs, durationMs }: LayInsertsInput): number[] {
  const points = new Set<number>();
  const spoken = words.filter(word => word.text.trim());
  for (const [at, word] of spoken.entries())
    if (at > 0) points.add(cutBetween(spoken[at - 1], word));
  for (const theme of answer.themes) points.add(theme.startMs).add(theme.endMs);
  const inside = [...points].filter(ms => ms > openMs && ms < durationMs).sort((a, b) => a - b);
  const cuts = [openMs];
  for (const ms of [...inside, durationMs]) {
    const from = cuts[cuts.length - 1];
    const pieces = ms - from > SILENCE_MS ? Math.ceil((ms - from) / 500) : 1;
    for (let piece = 1; piece < pieces; piece += 1)
      cuts.push(Math.round(from + ((ms - from) * piece) / pieces));
    cuts.push(ms);
  }
  return cuts;
}

/** What is said between each cut and the next. A folder with no clip long enough says nothing. */
function saidBetween(
  cuts: readonly number[],
  { answer: { themes, without }, room }: LayInsertsInput
): (PhraseTheme | null)[] {
  let reading = 0;
  return cuts.slice(0, -1).map((ms, at) => {
    const next = cuts[at + 1];
    const middle = (ms + next) / 2;
    while (reading < themes.length && themes[reading].endMs <= middle) reading += 1;
    if (reading === themes.length) return null;
    const theme = themes[reading];
    if (theme.startMs > middle || theme.kind === 'fill' || !theme.folder) return null;
    const { longestMs } = room(theme.folder, keptOut(without, ms, next));
    return longestMs >= INSERT_SHOWN_MIN_MS ? theme : null;
  });
}

/** The best way found to stand at a cut: what it is worth, and the step that led here. */
interface Standing {
  value: number;
  before: Standing | null;
  insert: LaidInsert | null;
  /** How long inserts have gone on without the speaker by now, and those of the last folder. */
  runMs: number;
  folderMs: number;
}

const bestOf = (...standings: (Standing | null)[]) =>
  standings.reduce(
    (found, entry) => (entry && entry.value > (found?.value ?? -Infinity) ? entry : found),
    null
  );

/**
 * The places of the inserts of one video.
 *
 * A search over the cuts. From each the picture goes on as the video or as an insert, for as
 * long as the two rules allow and no other way, so no result can break them; among the rest the
 * worth of what is shown under the words decides. Two seeds cut the same talk differently.
 */
function layInserts(input: LayInsertsInput): LaidInsert[] {
  const { openMs } = input;
  const { themes, without } = input.answer;
  const timing = steadyTiming(input.timing);
  const full = timing.mode === 'full';
  const everyMs = timing.everySeconds * 1000;
  const firstMs = openMs + timing.leadInSeconds * 1000;
  // How many inserts by the rhythm go one after another before the speaker is seen.
  const turns = full ? Infinity : Math.ceil(INSERT_SHOWN_MIN_MS / (everyMs - INSERT_SHOWN_MIN_MS));
  const fillMs =
    turns > 1
      ? everyMs - INSERT_SHOWN_MIN_MS / turns
      : clamp(everyMs * 0.45, INSERT_SHOWN_MIN_MS, SUBJECT_MS);
  const goesOn = (standing: Standing | null) =>
    standing && standing.runMs < (turns - 0.5) * fillMs ? standing : null;
  /** How long the speaker is best seen after an insert this long: the next one keeps the time. */
  const pauseAfter = (insertMs: number) => Math.max(INSERT_SHOWN_MIN_MS, everyMs - insertMs);
  const joined = full ? 0 : JOINED * ((pauseAfter(fillMs) - INSERT_SHOWN_MIN_MS) / 1000) ** 2;

  const cuts = cutsOf(input);
  const end = cuts.length - 1;
  const random = seededRandom(input.seed);
  const uneven = cuts.map(() => 0.7 + 0.6 * random());

  const said = saidBetween(cuts, input);
  const bounds = new Set(themes.flatMap(theme => [openMs, theme.startMs, theme.endMs]));

  // The best standing at each cut that came by an insert on a subject, by the rhythm, the video.
  const subject: (Standing | null)[] = cuts.map(() => null);
  const filler: (Standing | null)[] = cuts.map(() => null);
  const video: (Standing | null)[] = cuts.map(() => null);
  const offer = (list: (Standing | null)[], at: number, standing: Standing) => {
    if (standing.value > (list[at]?.value ?? -Infinity)) list[at] = standing;
  };
  const opening: Standing = { value: 0, before: null, insert: null, runMs: 0, folderMs: 0 };

  for (let from = 0; from < end; from += 1) {
    const startMs = cuts[from];

    // The video goes on from here: to any cut far enough, or to the very end.
    const shown = from === 0 ? opening : bestOf(subject[from], filler[from]);
    if (shown)
      for (let to = from + 1; to <= end; to += 1) {
        if (cuts[to] - startMs > LONGEST_VIDEO_MS) to = end;
        const length = cuts[to] - startMs;
        if (length < INSERT_SHOWN_MIN_MS) continue;
        const { insert } = shown;
        const wanted = pauseAfter(insert ? insert.endMs - insert.startMs : fillMs);
        const over = (length - wanted) / 1000;
        const cost = full
          ? VIDEO_IN_FULL * length
          : (over > 0 ? VIDEO_LONGER : VIDEO_SHORTER) * over * over + (turns > 1 ? BACK_EARLY : 0);
        const value = shown.value - cost;
        offer(video, to, { value, before: shown, insert: null, runMs: 0, folderMs: 0 });
      }

    // An insert begins here, sooner than the rhythm lets one only where the wish puts it. One on
    // a subject may follow another; by the rhythm, only while it is quick.
    const early = startMs < firstMs;
    if (early && said[from]?.kind !== 'placed') continue;
    const afterVideo = from === 0 ? opening : video[from];
    const before: [Standing | null, number][] = [
      [afterVideo, 0],
      [subject[from], joined],
      [goesOn(filler[from]), 0]
    ];
    const byRhythm = bestOf(afterVideo, goesOn(subject[from]), goesOn(filler[from]));
    const abrupt = bounds.has(startMs) ? 0 : MID_PHRASE;
    // What is said under it, by the folder that shows it, and what of that the wish placed.
    const heard = new Map<string, number>();
    const placed = new Set<string>();
    let silentMs = 0;
    let soonMs = 0;
    for (let to = from + 1; to <= end; to += 1) {
      const endMs = cuts[to];
      const length = endMs - startMs;
      if (length > INSERT_SHOWN_MAX_MS) break;
      const theme = said[to - 1];
      const ms = endMs - cuts[to - 1];
      if (theme?.kind === 'placed') placed.add(theme.folder);
      if (theme)
        heard.set(
          theme.folder,
          (heard.get(theme.folder) ?? 0) + (theme.kind === 'placed' ? WISHED * ms : ms)
        );
      else if (heard.size) silentMs += ms;
      else soonMs += ms;
      if (length < INSERT_SHOWN_MIN_MS) continue;
      const offLength = (target: number) => {
        const wanted = clamp(target * uneven[from], INSERT_SHOWN_MIN_MS, INSERT_SHOWN_MAX_MS);
        return OFF_LENGTH * ((length - wanted) / 1000) ** 2 + abrupt;
      };
      /** What the words under it say of a clip from `folder`; null fits none of them. */
      const worth = (folder: string | null) => {
        let sum = 0;
        for (const [about, value] of heard)
          sum += folder !== null && folderCovers(about, folder) ? value : -value;
        return sum;
      };

      const out = keptOut(without, startMs, endMs);
      for (const folder of heard.keys()) {
        if (early && !placed.has(folder)) continue;
        const { longestMs, footageMs } = input.room(folder, out);
        if (length > longestMs) continue;
        const kind = placed.has(folder) ? 'placed' : 'theme';
        const value = worth(folder) - silentMs * STAYS_ON - offLength(full ? everyMs : SUBJECT_MS);
        for (const [standing, cost] of before) {
          if (!standing) continue;
          const same = standing.insert?.folder === folder;
          const soon = soonMs * (same ? STAYS_ON : COMES_SOON);
          const runMs = standing.runMs + length;
          const folderMs = length + (same ? standing.folderMs : 0);
          // The speaker comes back after a while, and sooner when the folder has little to show.
          const enough = runMs > RUN_MAX_MS || folderMs > footageMs;
          if (!full && standing.insert && enough) continue;
          offer(subject, to, {
            value: standing.value + value - soon - cost,
            before: standing,
            insert: { startMs, endMs, folder, kind },
            runMs,
            folderMs
          });
        }
      }

      if (byRhythm && !early && length <= input.longestFillMs)
        offer(filler, to, {
          value: byRhythm.value + worth(null) - offLength(fillMs),
          before: byRhythm,
          insert: { startMs, endMs, folder: null, kind: 'fill' },
          runMs: byRhythm.runMs + length,
          folderMs: 0
        });
    }
  }

  const laid: LaidInsert[] = [];
  for (let at = bestOf(subject[end], filler[end], video[end]); at; at = at.before)
    if (at.insert) laid.push(at.insert);
  return laid.reverse().slice(0, INSERTS_MAX_SLOTS);
}

// ---------------------------------------------------------------- the folders

/**
 * Whole counts for each share that add up to `total` exactly (largest remainder).
 *
 * This is why "70 / 30" over 10 inserts is 7 and 3, not "about" that.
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
 * out as A B A A A B A A B A rather than seven A's in a row.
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
 * What clips can show. At least half of them are as long as the longest insert, so a place never
 * hangs on one clip; those too short to be seen do not count.
 */
function roomIn(clips: readonly InsertClip[]): FolderRoom {
  const rooms = clips
    .map(clipRoomMs)
    .filter(ms => ms >= INSERT_SHOWN_MIN_MS)
    .sort((a, b) => b - a);
  return {
    longestMs: rooms.length
      ? Math.min(INSERT_SHOWN_MAX_MS, rooms[Math.floor((rooms.length - 1) / 2)])
      : 0,
    footageMs: rooms.reduce((sum, ms) => sum + ms, 0)
  };
}

/** The longest insert these clips make by the rhythm; 0 when every one is too short to be seen. */
export const longestInsert = (clips: readonly InsertClip[]): number =>
  roomIn(clipsOffered(clips, null)).longestMs;

/** The clips of a job as the layout asks about them. */
interface Library {
  room: LayInsertsInput['room'];
  /** Every folder that has clips of its own. */
  names: string[];
  /** The folders of the wish that have something to show. */
  wish: InsertsAnswer['wish'];
  longestFillMs: number;
}

function libraryOf(clips: readonly InsertClip[], answer: InsertsAnswer): Library {
  const rooms = new Map<string, FolderRoom>();
  const room = (folder: string, without: readonly string[]) => {
    const key = without.length ? [folder, ...without].join('\n') : folder;
    let found = rooms.get(key);
    if (!found) rooms.set(key, (found = roomIn(clipsOffered(clips, folder, without))));
    return found;
  };
  const wish = answer.wish.filter(
    entry => room(entry.folder, NOTHING).longestMs >= INSERT_SHOWN_MIN_MS
  );
  return {
    room,
    names: [...new Set(clips.map(clip => clip.folder))],
    wish,
    // The wished folders all take part, so their inserts are as long as the shortest allows.
    longestFillMs: wish.length
      ? Math.min(...wish.map(entry => room(entry.folder, NOTHING).longestMs))
      : longestInsert(clips)
  };
}

/**
 * The folder of every insert. One on a subject has it; those by the rhythm are shared between the
 * folders of the wish in exactly its proportions, spread evenly through the video. Without a
 * wish it is what the AI would show under those words, else the folders take turns. A folder
 * kept out here gives its place to the next one; with none left the video is seen.
 */
function placesOf(
  laid: readonly LaidInsert[],
  answer: InsertsAnswer,
  { room, names, wish }: Library
): InsertPlace[] {
  const counts = apportion(
    wish.map(entry => entry.share),
    laid.filter(insert => insert.folder === null).length
  );
  const wished = interleave(wish.map((entry, at) => ({ value: entry.folder, count: counts[at] })));
  /** What the AI would show under most of a stretch. */
  const suggested = (startMs: number, endMs: number) =>
    answer.themes
      .filter(theme => theme.folder && theme.startMs < endMs && theme.endMs > startMs)
      .map(theme => ({
        folder: theme.folder,
        ms: Math.min(endMs, theme.endMs) - Math.max(startMs, theme.startMs)
      }))
      .sort((a, b) => b.ms - a.ms)[0]?.folder;
  let turn = 0;
  return laid.flatMap((insert, index): InsertPlace[] => {
    const { startMs, endMs } = insert;
    const without = keptOut(answer.without, startMs, endMs);
    const place = { index, startMs, endMs, ...(without.length ? { without } : {}) };
    if (insert.folder !== null)
      return [
        { ...place, folder: insert.folder, kind: insert.kind === 'placed' ? 'wish' : 'theme' }
      ];
    const at = turn;
    turn += 1;
    const byTurns = names.map((_, offset) => names[(at + offset) % names.length]);
    const folder = [wished[at], suggested(startMs, endMs), ...byTurns].find(
      name => name && room(name, without).longestMs >= endMs - startMs
    );
    return folder ? [{ ...place, folder, kind: folder === wished[at] ? 'wish' : 'fill' }] : [];
  });
}

// ---------------------------------------------------------------- the inserts of every variation

/** The hook of one variation, laid over the voiceover's first `durationMs`. */
export interface InsertHook {
  clipKey: string;
  /** Where in its clip it starts. */
  offsetMs: number;
  durationMs: number;
}

/** What the inserts of a montage are cut from. The same input gives the same inserts. */
export interface InsertsCut {
  answer: InsertsAnswer;
  words: readonly InsertWord[];
  durationMs: number;
  clips: readonly InsertClip[];
  timing: InsertTimingSettings;
  zoom: InsertZoom;
  /** When the montage was composed. */
  at: number;
  /** Earlier uses to keep away from; empty when the montage is not to remember others. */
  history: readonly InsertClipUse[];
}

/** A seed of its own for every variation. */
const seedOf = (at: number, variation: number) => (at % 1_000_000) + variation * 7919;

/** Where inserts would stand by the rhythm alone: before anything was asked about the words. */
export const insertsByRhythm = (
  input: Pick<LayInsertsInput, 'openMs' | 'durationMs' | 'words' | 'timing' | 'longestFillMs'>
): LaidInsert[] =>
  layInserts({
    ...input,
    answer: { themes: [], without: [] },
    room: () => ({ longestMs: 0, footageMs: 0 }),
    seed: 0
  });

/**
 * The inserts of every variation of a montage, from one answer; `hooks` is what each opens with.
 *
 * What the words are about is decided once; each variation then cuts the talk its own way and
 * takes its own clips and pieces, seeing the uses of the variations before it, so variation 2
 * does not repeat variation 1.
 */
export function cutInserts(
  { answer, words, durationMs, clips, timing, zoom, at, ...cut }: InsertsCut,
  hooks: readonly (Pick<InsertHook, 'clipKey' | 'durationMs'> | null)[]
): InsertPlacement[][] {
  let { history } = cut;
  return hooks.map((hook, variation) => {
    const seed = seedOf(at, variation);
    // The clip that opens the video is not also shown inside it.
    const offered = hook
      ? clips.map(clip =>
          clip.key === hook.clipKey ? { ...clip, hints: { ...clip.hints, avoid: true } } : clip
        )
      : clips;
    const library = libraryOf(offered, answer);
    const laid = layInserts({
      openMs: hook?.durationMs ?? 0,
      durationMs,
      words,
      answer,
      timing,
      room: library.room,
      longestFillMs: library.longestFillMs,
      seed
    });
    const { placements, uses } = pickInsertClips(placesOf(laid, answer, library), offered, {
      seed,
      zoom,
      history,
      now: at + variation
    });
    history = [...history, ...uses];
    return placements;
  });
}

// ---------------------------------------------------------------- what opens and plays under it

/**
 * A clip as the hook: from its usable start, as long as asked and as the clip and the video
 * allow. Null when what is left is too short to be one.
 */
function hookFrom(clip: InsertClip, wantedSeconds: number, videoMs: number): InsertHook | null {
  const offsetMs = usableWindow(clip).startMs;
  const durationMs = Math.round(
    Math.min(wantedSeconds * 1000, clip.durationMs - offsetMs, videoMs)
  );
  return durationMs >= INSERT_HOOK_MIN_MS ? { clipKey: clip.key, offsetMs, durationMs } : null;
}

export interface InsertsOpening {
  hook: InsertHook | null;
  /** The background track; looped by the render when shorter than the video. */
  music: { clipKey: string; offsetMs: number } | null;
}

/**
 * The hook and the music of every variation. The least used come first, so N variations show N
 * different ones while the folders have them, and a hook too short to be seen only when there
 * are no others.
 */
export function pickOpenings(input: {
  /** Empty when the montage opens with no hook. */
  hooks: readonly InsertClip[];
  hookSeconds: number;
  /** Empty when there is no music. */
  music: readonly InsertClip[];
  durationMs: number;
  variations: number;
  at: number;
  history: readonly InsertClipUse[];
  /**
   * What each variation has already. It was chosen on the timeline, so it stays while its
   * folder still has it.
   */
  standing?: readonly InsertsOpening[];
}): InsertsOpening[] {
  const { durationMs, at } = input;
  const seen = input.hooks.filter(clip => clipRoomMs(clip) >= INSERT_SHOWN_MIN_MS);
  const hooks = seen.length ? seen : input.hooks;
  const has = (pool: readonly InsertClip[], { clipKey }: { clipKey: string }) =>
    pool.some(clip => clip.key === clipKey);
  const count = clamp(Math.trunc(input.variations), 1, INSERTS_MAX_VARIATIONS);
  let { history } = input;
  const openings: InsertsOpening[] = [];
  while (openings.length < count) {
    const variation = openings.length;
    const seed = seedOf(at, variation);
    let { hook = null, music = null } = input.standing?.[variation] ?? {};
    if (!hook || !has(input.hooks, hook) || hook.durationMs > durationMs) {
      const pick = pickHookClip(hooks, history, seed);
      hook = pick && hookFrom(pick.clip, input.hookSeconds, durationMs);
    }
    if (!music || !has(input.music, music)) {
      const pick = pickHookClip(input.music, history, seed ^ 0x2545f491);
      music = pick && { clipKey: pick.clip.key, offsetMs: usableWindow(pick.clip).startMs };
    }
    for (const pick of [hook, music])
      if (pick)
        history = [...history, { key: pick.clipKey, startMs: 0, endMs: 1, usedAt: at + variation }];
    openings.push({ hook, music });
  }
  return openings;
}
