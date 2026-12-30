/**
 * Where the inserts stand (087): under the words they are about.
 *
 * The voiceover is cut into phrases (`speechPhrases`). The AI says of each which folder shows
 * what is being talked about (`inserts-ask.ts`). `layInserts` turns that into inserts: while the
 * talk stays on one thing that thing is on screen, one clip after another when it takes several;
 * where the words name nothing the folders have, an insert comes by the rhythm (in the `auto`
 * mode, none does: the video is seen).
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
  aboutTrade,
  apportion,
  bodily,
  inShare,
  interleave,
  seatShares,
  shareCounts,
  type InsertShare,
  type MixSeat
} from './inserts-mix.js';
import {
  besideOwn,
  clipRoomMs,
  clipsOffered,
  DEFAULT_INSERT_APART_SECONDS,
  DEFAULT_INSERT_TIMING,
  folderCovers,
  INSERT_HOOK_MIN_MS,
  INSERT_SHOWN_MAX_MS,
  INSERT_SHOWN_MIN_MS,
  INSERTS_MAX_PLACEMENTS,
  INSERTS_MAX_SLOTS,
  INSERTS_MAX_VARIATIONS,
  pickHookClip,
  pickInsertClips,
  poolFolders,
  seededRandom,
  usableWindow,
  type ThemePool,
  type InsertClip,
  type InsertClipUse,
  type InsertMatch,
  type InsertPlace,
  type InsertPlacement,
  type InsertPool,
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
export const INSERT_EVERY_SECONDS: Readonly<
  Record<Exclude<InsertTimingMode, 'auto'>, readonly [number, number]>
> = {
  fixed: [INSERT_SHOWN_MIN_MS / 1000 + 1, 60],
  full: [INSERT_SHOWN_MIN_MS / 1000, INSERT_SHOWN_MAX_MS / 1000]
};
/** The quickest a range may begin with: some of its inserts follow one another in every mode. */
export const INSERT_RANGE_FROM_SECONDS = INSERT_SHOWN_MIN_MS / 1000;
/** How far apart the inserts of `auto` may be asked to begin. */
export const INSERT_APART_SECONDS: readonly [number, number] = [INSERT_SHOWN_MIN_MS / 1000, 60];
/** The gap before the first insert: none at all, or within these. */
export const INSERT_LEAD_IN_SECONDS: readonly [number, number] = [INSERT_SHOWN_MIN_MS / 1000, 30];

const secondsOr = (value: unknown, fallback: number) =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;

/**
 * A rhythm brought inside the rules: one typed in, and one saved before they were made. The ends
 * of a range come in order, and one that has no length is the single number it was before ranges.
 */
export function steadyTiming(
  timing: Partial<Record<keyof InsertTimingSettings, unknown>> | null | undefined
): InsertTimingSettings {
  const mode: InsertTimingMode =
    timing?.mode === 'full' || timing?.mode === 'auto' ? timing.mode : 'fixed';
  // `auto` has no use for the numbers of the other two, and keeps them for when one is back.
  const [least, most] =
    mode === 'auto'
      ? [INSERT_RANGE_FROM_SECONDS, INSERT_EVERY_SECONDS.fixed[1]]
      : INSERT_EVERY_SECONDS[mode];
  const every = secondsOr(timing?.everySeconds, DEFAULT_INSERT_TIMING.everySeconds);
  const until = secondsOr(timing?.untilSeconds, every);
  const from = clamp(Math.min(every, until), INSERT_RANGE_FROM_SECONDS, most);
  const to = clamp(Math.max(every, until), least, most);
  const ranges = until !== every && from < to;
  const apart = clamp(
    secondsOr(timing?.apartSeconds, DEFAULT_INSERT_APART_SECONDS),
    ...INSERT_APART_SECONDS
  );
  const leadIn = secondsOr(timing?.leadInSeconds, DEFAULT_INSERT_TIMING.leadInSeconds);
  return {
    mode,
    everySeconds: ranges ? from : to,
    ...(ranges ? { untilSeconds: to } : {}),
    ...(apart === DEFAULT_INSERT_APART_SECONDS ? {} : { apartSeconds: apart }),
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

/** A pause this long ends a sentence; after a longer one the picture does not belong to it. */
const PHRASE_PAUSE_MS = 350;
const SILENCE_MS = 1000;
/** How long a phrase is at the least and at the most where its sentences let it be, and ever. */
const PHRASE_SHORT_MS = 1200;
const PHRASE_LONG_MS = 4000;
const PHRASE_MAX_MS = 6000;
/** The picture changes this much before the next word is heard, when the pause allows. */
const BEFORE_WORD_MS = 200;

/** Where the picture may change between two words: in the pause, just before the next one. */
const cutBetween = (before: InsertWord, after: InsertWord) => {
  const pause = Math.max(0, after.startMs - before.endMs);
  return Math.round(Math.max(before.endMs, after.startMs - Math.min(BEFORE_WORD_MS, pause / 2)));
};

/** What it costs to end a phrase after a word: least where a sentence ends, then at a comma. */
const endCost = (word: InsertWord, next: InsertWord | undefined) =>
  !next || next.startMs - word.endMs >= PHRASE_PAUSE_MS || /[.!?…。！？]/u.test(word.after ?? '')
    ? 0
    : word.after
      ? 1
      : 4;

/** The words in phrases: the cheapest cut of all, so a sentence is not left with its tail cut off. */
function phraseGroups(words: readonly InsertWord[]): InsertWord[][] {
  // The best cut of the words before each one, and where its last phrase begins.
  const best = [{ cost: 0, from: 0 }];
  for (const [at, last] of words.entries()) {
    let found = { cost: Infinity, from: at };
    let inside = 0;
    for (let from = at; from >= 0; from -= 1) {
      const ms = last.endMs - words[from].startMs;
      if (from < at) {
        const pause = words[from + 1].startMs - words[from].endMs;
        if (pause >= SILENCE_MS || ms > PHRASE_MAX_MS) break;
        if (endCost(words[from], words[from + 1]) === 0) inside += 3;
      }
      const over = Math.max(0, ms - PHRASE_LONG_MS) / 1000;
      const under = Math.max(0, PHRASE_SHORT_MS - ms) / PHRASE_SHORT_MS;
      const cost = best[from].cost + 1 + inside + 4 * over ** 2 + 4 * under;
      if (cost < found.cost) found = { cost, from };
    }
    best.push({ ...found, cost: found.cost + endCost(last, words[at + 1]) });
  }
  const groups: InsertWord[][] = [];
  for (let end = words.length; end > 0; end = best[end].from)
    groups.unshift(words.slice(best[end].from, end));
  return groups;
}

/**
 * The voiceover in phrases of a few seconds, cut at sentences, commas and pauses. Each begins
 * where the one before it ended (the first, where the video begins) unless there is silence
 * before it. There are at most `limit`: a long talk is cut into longer pieces.
 */
export function speechPhrases(
  words: readonly InsertWord[],
  limit = INSERTS_MAX_SLOTS
): SpokenPhrase[] {
  let groups = phraseGroups(words.filter(word => word.text.trim()));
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
      text: group.map(word => word.text.trim() + (word.after ?? '')).join(' ')
    };
  });
}

// ---------------------------------------------------------------- the answer

/** What is being talked about while a phrase is heard, as the folders that show it. */
export interface PhraseTheme extends InsertPool {
  startMs: number;
  endMs: number;
  /**
   * `placed`: the person's wish says what is shown here, whatever the words are. `near`: the
   * folder only has something to do with it. `fill`: nothing has, and it is only what would do.
   */
  kind: 'theme' | 'placed' | 'near' | 'fill';
  /** What is spoken of, in a few words. Absent in an answer kept before it was read. */
  about?: string;
}

/** The AI's answer with the times it was said of: everything another rhythm is laid from. */
export interface InsertsAnswer {
  themes: PhraseTheme[];
  /**
   * The mix the wish asks for. Of all the inserts, when it says whether a number was `exact`; an
   * answer kept before that shares out only the places where the words name nothing.
   */
  wish: InsertsAiPlan['wish'];
  /** The folders the wish keeps out, and when. */
  without: { folder: string; startMs: number; endMs: number }[];
  /**
   * The folders it was asked with, when some of them are themes (`clip-looks.ts`). Kept with the
   * answer, which names them: themes added later do not change what was paid for.
   */
  pools?: ThemePool[];
}

export function insertsAnswerOf(
  plan: InsertsAiPlan,
  phrases: readonly SpokenPhrase[],
  durationMs: number
): InsertsAnswer {
  return {
    themes: phrases.map(({ index, startMs, endMs }) => {
      const part = plan.parts.find(({ first, last }) => first <= index && index <= last);
      const { folder = '', also, kind = 'fill', about } = part ?? {};
      return {
        startMs,
        endMs,
        folder,
        ...(also ? { also } : {}),
        kind,
        ...(about ? { about } : {})
      };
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

/** An insert that has its place; `pool` is null for one that came by the rhythm. */
export interface LaidInsert {
  startMs: number;
  endMs: number;
  pool: InsertPool | null;
  kind: 'theme' | 'placed' | 'fill';
}

/** What the clips of a pool can show: the longest insert, and how much footage there is in all. */
interface PoolRoom {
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
  /** What a pool can show while the folders `without` names are kept out. */
  room: (pool: InsertPool, without: readonly string[]) => PoolRoom;
  /** The longest insert by the rhythm: every folder it may come from has clips that long. */
  longestFillMs: number;
  seed: number;
}

/*
 * What a layout is worth, in milliseconds of speech: the right picture under a word is worth
 * the word, a wrong one costs it. The rest only chooses between layouts that are as right.
 */
const WISHED = 1.5;
/** A folder that shows the words as well, beside the one that shows them best. */
const AS_WELL = 0.7;
/**
 * A clip a second longer on screen than its words, squared: a moment after them is a soft cut,
 * a whole sentence is a picture of something else. One that comes before its words tells them.
 */
const STAYS_ON = 150;
const COMES_SOON = 1;
/** An insert by the rhythm over words that a folder at least has something to do with. */
const NEARBY = 0.2;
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
/** A picture that comes, or goes, in the middle of a phrase. */
const MID_PHRASE = 120;
/** Without pauses the video is seen only where no clip can be. */
const VIDEO_IN_FULL = 3;
/** The speaker back before as many inserts have gone as a quick rhythm asks for. */
const BACK_EARLY = 300;
/**
 * With a range every insert has a gap of its own to the start of the next one. How far from it
 * the next one may begin, a second of it squared; and what each second outside the range costs,
 * more than the words under it are worth.
 */
const OFF_GAP = 400;
const OUT_OF_RANGE = 4000;
/** The longest the speaker is left for while there is a clip to show. */
const LONGEST_VIDEO_MS = 60_000;
/** How long one thing is best shown for, and how long inserts go on before the speaker is back. */
const SUBJECT_MS = 5000;
const RUN_MAX_MS = 21_000;

const NOTHING: readonly string[] = [];

/** Pools are compared by their folders: those of one part of the talk are the same. */
const poolKey = (pool: InsertPool) => poolFolders(pool).join('\n');
/** How right any clip of `pool` is under words that the folders of `about` show; -1 is wrong. */
function rightness(about: InsertPool, pool: InsertPool): number {
  const shown = poolFolders(about);
  if (poolFolders(pool).some(folder => !shown.some(name => folderCovers(name, folder)))) return -1;
  return folderCovers(about.folder, pool.folder) ? 1 : AS_WELL;
}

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

/** What is said between each cut and the next. What no clip is long enough to show says nothing. */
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
    const { longestMs } = room(theme, keptOut(without, ms, next));
    return longestMs >= INSERT_SHOWN_MIN_MS ? theme : null;
  });
}

/** The best way found to stand at a cut: what it is worth, and the step that led here. */
interface Standing {
  value: number;
  before: Standing | null;
  insert: LaidInsert | null;
  /** How long inserts have gone on without the speaker by now, and those of the last pool. */
  runMs: number;
  poolMs: number;
  /** With a range: how many inserts there are by now, how many of them since the speaker. */
  count: number;
  run: number;
  /** With a range the gap after an insert is paid for with it, so what comes next is settled. */
  next?: 'insert' | 'video';
}

const bestOf = (standings: readonly Standing[]) =>
  standings.reduce<Standing | null>(
    (found, entry) => (entry.value > (found?.value ?? -Infinity) ? entry : found),
    null
  );

/**
 * Adds a way to stand at a cut. One worth less is kept too while its inserts have gone on for
 * less: the speaker seen a little sooner may spare a better picture later.
 */
function offer(list: Standing[][], at: number, standing: Standing, apart = false): void {
  const { value, next } = standing;
  // With the speaker next, how long the inserts went on is of no matter any more.
  const ran = (one: Standing) => (one.next === 'video' ? 0 : one.runMs);
  // In `auto` one whose insert began sooner is kept too: another may begin sooner after it.
  const began = ({ insert }: Standing) => (apart && insert ? insert.startMs : 0);
  const runMs = ran(standing);
  const start = began(standing);
  const beaten = list[at].some(
    held => held.next === next && held.value >= value && ran(held) <= runMs && began(held) <= start
  );
  if (beaten) return;
  list[at] = [
    ...list[at].filter(
      held => held.next !== next || held.value > value || ran(held) < runMs || began(held) < start
    ),
    standing
  ];
}

/** The gaps of a range: how long after each insert the next one begins, and what a miss costs. */
interface Gaps {
  /** The gap the insert of this number was drawn. */
  of(count: number): number;
  /** An insert with another right after it, which is where the next begins. */
  joined(count: number, insertMs: number, longestMs: number, free: boolean): number;
  /** How long an insert is best seen when the speaker comes after it, and what a miss costs. */
  before(count: number, insertMs: number): number;
  /** From the start of an insert to the end of the speaker after it. */
  paused(count: number, gapMs: number, last: boolean): number;
  /** How many inserts go one after another before the speaker is back. */
  turns: number;
}

function gapsOf(timing: InsertTimingSettings, seed: number): Gaps | null {
  const { mode, everySeconds, untilSeconds } = timing;
  if (mode === 'auto' || untilSeconds === undefined) return null;
  const least = everySeconds * 1000;
  const most = untilSeconds * 1000;
  // Numbers of its own: those that cut the words stay as they were.
  const random = seededRandom(seed ^ 0x51ed270b);
  const drawn: number[] = [];
  const of = (count: number) => {
    while (drawn.length <= count) drawn.push(least + (most - least) * random());
    return drawn[count];
  };
  // Of a long gap a second is less than of a short one.
  const missed = (ms: number, wanted: number) =>
    OFF_GAP * Math.min(1, 6000 / wanted) * ((ms - wanted) / 1000) ** 2;
  const outside = (ms: number, from: number, to: number) =>
    (OUT_OF_RANGE * Math.max(0, from - ms, ms - to)) / 1000;
  // An insert and the speaker after it take this long at the least.
  const both = 2 * INSERT_SHOWN_MIN_MS;
  const mean = (least + most) / 2;
  return {
    of,
    joined(count, insertMs, longestMs, free) {
      // Without pauses no gap is longer than a clip can be.
      const reach = mode === 'full' ? longestMs : Infinity;
      const wanted = Math.min(of(count), reach);
      return (
        missed(insertMs, wanted) + (free ? 0 : outside(insertMs, Math.min(least, reach), most))
      );
    },
    before: (count, insertMs) =>
      missed(insertMs, clamp(of(count) * 0.45, INSERT_SHOWN_MIN_MS, SUBJECT_MS)),
    paused: (count, gapMs, last) =>
      last
        ? outside(gapMs, 0, Math.max(both, most))
        : missed(gapMs, of(count)) + outside(gapMs, least, Math.max(both, most)),
    turns: Math.max(
      least < both ? 2 : 1,
      Math.ceil(INSERT_SHOWN_MIN_MS / (mean - INSERT_SHOWN_MIN_MS))
    )
  };
}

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
  const auto = timing.mode === 'auto';
  const gaps = gapsOf(timing, input.seed);
  const apartMs = (timing.apartSeconds ?? DEFAULT_INSERT_APART_SECONDS) * 1000;
  const everyMs = timing.everySeconds * 1000;
  const firstMs = openMs + timing.leadInSeconds * 1000;
  // How many inserts by the rhythm go one after another before the speaker is seen.
  const turns = full ? Infinity : Math.ceil(INSERT_SHOWN_MIN_MS / (everyMs - INSERT_SHOWN_MIN_MS));
  const fillMs =
    turns > 1
      ? everyMs - INSERT_SHOWN_MIN_MS / turns
      : clamp(everyMs * 0.45, INSERT_SHOWN_MIN_MS, SUBJECT_MS);
  const goesOn = (standing: Standing) =>
    gaps ? full || standing.run < gaps.turns : !auto && standing.runMs < (turns - 0.5) * fillMs;
  /** How long the speaker is best seen after an insert this long: the next one keeps the time. */
  const pauseAfter = (insertMs: number) => Math.max(INSERT_SHOWN_MIN_MS, everyMs - insertMs);
  const joined =
    full || auto || gaps ? 0 : JOINED * ((pauseAfter(fillMs) - INSERT_SHOWN_MIN_MS) / 1000) ** 2;

  const cuts = cutsOf(input);
  const end = cuts.length - 1;
  const random = seededRandom(input.seed);
  const uneven = cuts.map(() => 0.7 + 0.6 * random());

  const said = saidBetween(cuts, input);
  const bounds = new Set(themes.flatMap(theme => [openMs, theme.startMs, theme.endMs]));
  const abrupt = (ms: number) => (!bounds.size || bounds.has(ms) ? 0 : MID_PHRASE);

  // The ways to stand at each cut: after an insert on a subject, one by the rhythm, the video.
  const subject = cuts.map((): Standing[] => []);
  const filler = cuts.map((): Standing[] => []);
  const video = cuts.map((): Standing[] => []);
  const none = { insert: null, runMs: 0, poolMs: 0, run: 0 };
  const opening: Standing = { ...none, value: 0, before: null, count: 0 };
  /** An insert on, one way to go on from it or, with a range, two: the gap is paid for here. */
  const insertAt = (list: Standing[][], at: number, standing: Standing, longestMs: number) => {
    const { insert, count } = standing;
    if (!gaps || !insert) return offer(list, at, standing, auto);
    const length = insert.endMs - insert.startMs;
    const value = (cost: number) => standing.value - cost;
    const free = insert.kind === 'placed' || at === end;
    const joins = gaps.joined(count - 1, length, longestMs, free);
    offer(list, at, { ...standing, value: value(joins), next: 'insert' });
    if (at === end) return;
    const pauses = full ? joins : gaps.before(count - 1, length);
    offer(list, at, { ...standing, value: value(pauses), next: 'video' });
  };

  for (let from = 0; from < end; from += 1) {
    const startMs = cuts[from];

    // The video goes on from here: to any cut far enough, or to the very end.
    const stood = from === 0 ? [opening] : [...subject[from], ...filler[from]];
    const best = gaps || auto ? null : bestOf(stood);
    if (auto) {
      // The speaker costs nothing here: once the next insert may begin, it may at any cut on.
      for (const standing of video[from]) offer(video, from + 1, standing);
      for (const standing of stood) {
        const began = standing.insert ? standing.insert.startMs + apartMs : 0;
        const seenMs = startMs + INSERT_SHOWN_MIN_MS;
        let to = from + 1;
        while (to < end && cuts[to] < Math.max(seenMs, began)) to += 1;
        if (cuts[to] >= seenMs)
          offer(video, to, { ...none, value: standing.value, before: standing, count: 0 });
      }
    }
    for (const shown of gaps ? stood.filter(({ next }) => next !== 'insert') : best ? [best] : [])
      for (let to = from + 1; to <= end; to += 1) {
        if (cuts[to] - startMs > LONGEST_VIDEO_MS) to = end;
        const length = cuts[to] - startMs;
        if (length < INSERT_SHOWN_MIN_MS) continue;
        const { insert } = shown;
        const wanted = pauseAfter(insert ? insert.endMs - insert.startMs : fillMs);
        const over = (length - wanted) / 1000;
        const cost = full
          ? VIDEO_IN_FULL * length
          : gaps && insert
            ? gaps.paused(shown.count - 1, cuts[to] - insert.startMs, to === end)
            : (over > 0 ? VIDEO_LONGER : VIDEO_SHORTER) * over * over +
              (!gaps && turns > 1 ? BACK_EARLY : 0);
        const value = shown.value - cost;
        offer(video, to, { ...none, value, before: shown, count: shown.count });
      }

    // An insert begins here, sooner than the rhythm lets one only where the wish puts it. One on
    // a subject may follow another; by the rhythm, only while it is quick.
    const early = startMs < firstMs;
    if (early && said[from]?.kind !== 'placed') continue;
    const afterVideo = from === 0 ? [opening] : video[from];
    const follows = ({ next }: Standing) => next !== 'video';
    const subjects = subject[from].filter(follows);
    const rhythms = filler[from].filter(standing => follows(standing) && goesOn(standing));
    const before = [...afterVideo, ...subjects, ...rhythms];
    // By the rhythm alone nothing comes in `auto`.
    const byRhythm = auto ? null : bestOf([...afterVideo, ...subjects.filter(goesOn), ...rhythms]);
    if (!before.length) continue;
    // What is said under it, by the pool that shows it: what that is worth, and whether the wish
    // placed any of it.
    const heard = new Map<string, { pool: InsertPool; worth: number; placed: boolean }>();
    let nearMs = 0;
    let silentMs = 0;
    let soonMs = 0;
    for (let to = from + 1; to <= end; to += 1) {
      const endMs = cuts[to];
      const length = endMs - startMs;
      if (length > INSERT_SHOWN_MAX_MS) break;
      const theme = said[to - 1];
      const ms = endMs - cuts[to - 1];
      if (theme?.kind === 'near') nearMs += ms;
      if (theme && theme.kind !== 'near') {
        const placed = theme.kind === 'placed';
        const key = poolKey(theme);
        const known = heard.get(key) ?? { pool: theme, worth: 0, placed: false };
        known.worth += placed ? WISHED * ms : ms;
        known.placed ||= placed;
        heard.set(key, known);
      } else if (heard.size) silentMs += ms;
      else soonMs += ms;
      if (length < INSERT_SHOWN_MIN_MS) continue;
      /** With a range, how long an insert is best seen comes from its gap (`insertAt`). */
      const offLength = (target: number | null) => {
        if (target === null) return abrupt(startMs) + abrupt(endMs);
        const wanted = clamp(target * uneven[from], INSERT_SHOWN_MIN_MS, INSERT_SHOWN_MAX_MS);
        return OFF_LENGTH * ((length - wanted) / 1000) ** 2 + abrupt(startMs) + abrupt(endMs);
      };
      /** What the words under it say of a clip from `pool`; null fits none of them. */
      const worth = (pool: InsertPool | null) => {
        let sum = 0;
        for (const about of heard.values())
          sum += about.worth * (pool ? rightness(about.pool, pool) : -1);
        return sum;
      };

      const out = keptOut(without, startMs, endMs);
      for (const [key, { pool, placed }] of heard) {
        if (early && !placed) continue;
        const { longestMs, footageMs } = input.room(pool, out);
        if (length > longestMs) continue;
        const stays = STAYS_ON * (silentMs / 1000) ** 2;
        // In `auto` a few words are enough for an insert: it is only as short as they are.
        const next = auto && length < SUBJECT_MS ? said[to] : null;
        const brief = auto && length < SUBJECT_MS && !(next && poolKey(next) === key);
        const wanted = gaps || brief ? null : full ? everyMs : SUBJECT_MS;
        const value = worth(pool) - stays - offLength(wanted);
        for (const standing of before) {
          const shown = standing.insert?.pool;
          const same = !!shown && poolKey(shown) === key;
          const soon = same ? STAYS_ON * (soonMs / 1000) ** 2 : COMES_SOON * soonMs;
          const runMs = standing.runMs + length;
          const poolMs = length + (same ? standing.poolMs : 0);
          // The speaker comes back after a while, and sooner when there is little to show.
          const enough = runMs > RUN_MAX_MS || poolMs > footageMs;
          if (!full && standing.insert && enough) continue;
          // Several on one thing are one place in `auto`; another thing waits for its time.
          const { insert } = standing;
          if (auto && insert && !same && startMs - insert.startMs < apartMs) continue;
          insertAt(
            subject,
            to,
            {
              value: standing.value + value - soon - (shown ? joined : 0),
              before: standing,
              insert: { startMs, endMs, pool, kind: placed ? 'placed' : 'theme' },
              runMs,
              poolMs,
              count: standing.count + 1,
              run: standing.run + 1
            },
            longestMs
          );
        }
      }

      if (byRhythm && !early && length <= input.longestFillMs)
        insertAt(
          filler,
          to,
          {
            value: byRhythm.value + worth(null) + NEARBY * nearMs - offLength(gaps ? null : fillMs),
            before: byRhythm,
            insert: { startMs, endMs, pool: null, kind: 'fill' },
            runMs: byRhythm.runMs + length,
            poolMs: 0,
            count: byRhythm.count + 1,
            run: byRhythm.run + 1
          },
          input.longestFillMs
        );
    }
  }

  const laid: LaidInsert[] = [];
  for (let at = bestOf([...subject[end], ...filler[end], ...video[end]]); at; at = at.before)
    if (at.insert) laid.push(at.insert);
  return laid.reverse().slice(0, INSERTS_MAX_PLACEMENTS);
}

// ---------------------------------------------------------------- the folders

/**
 * What clips can show. At least half of them are as long as the longest insert, so a place never
 * hangs on one clip; those too short to be seen do not count.
 */
function roomIn(clips: readonly InsertClip[]): PoolRoom {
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
  /** The folders that share out only the places the words leave (an answer of before `exact`). */
  wish: InsertsAnswer['wish'];
  longestFillMs: number;
  /** What is known of a folder that is a theme. */
  pools: ReadonlyMap<string, ThemePool>;
}

function libraryOf(
  clips: readonly InsertClip[],
  answer: InsertsAnswer,
  shares: readonly InsertShare[]
): Library {
  const rooms = new Map<string, PoolRoom>();
  const room = (pool: InsertPool, without: readonly string[]) => {
    const key = [poolKey(pool), ...without].join('\n\n');
    let found = rooms.get(key);
    if (!found) rooms.set(key, (found = roomIn(clipsOffered(clips, poolFolders(pool), without))));
    return found;
  };
  const wish = answer.wish.filter(
    entry => entry.exact === undefined && room(entry, NOTHING).longestMs >= INSERT_SHOWN_MIN_MS
  );
  // The wished folders all take part, so their inserts are as long as the shortest allows.
  const wished = [...wish, ...shares.filter(({ share }) => share !== 0).map(sharePool)]
    .map(pool => room(pool, NOTHING).longestMs)
    .filter(ms => ms >= INSERT_SHOWN_MIN_MS);
  return {
    room,
    names: [...new Set(clips.map(clip => clip.folder))],
    wish,
    pools: new Map((answer.pools ?? []).map(pool => [pool.name, pool])),
    longestFillMs: wished.length ? Math.min(...wished) : longestInsert(clips)
  };
}

/**
 * The answer with what the wish asks for and keeps out under the names the clips have now. Where
 * the themes are not known this time, or are joined into fewer pools, a theme is in what holds it:
 * what was kept out stays out, if with more than it, as long as anything is left to show. A theme
 * that only lost its clips keeps its name, and shows nothing.
 */
function nowNamed(answer: InsertsAnswer, clips: readonly InsertClip[]): InsertsAnswer {
  if (!answer.pools?.length) return answer;
  const pools = new Map(answer.pools.map(pool => [pool.name, pool]));
  const folders = new Set(clips.map(clip => clip.folder));
  const named = <T extends { folder: string }>(entry: T): T => {
    if ([...folders].some(folder => folderCovers(entry.folder, folder))) return entry;
    const { family, inside } = pools.get(entry.folder) ?? {};
    const holds = [family, inside].find(name => name !== undefined && folders.has(name));
    return holds === undefined ? entry : { ...entry, folder: holds };
  };
  const without = answer.without.map(named);
  const empty = [...folders].every(folder =>
    without.some(entry => folderCovers(entry.folder, folder))
  );
  return { ...answer, wish: answer.wish.map(named), without: empty ? answer.without : without };
}

/**
 * The answer with every theme that has no clip long enough to be seen turned to the closest one
 * that has: to its family, which shows the words nearly as well, else to its folder, which only
 * has something to do with them.
 */
function withinReach(answer: InsertsAnswer, { room, pools }: Library): InsertsAnswer {
  if (!pools.size) return answer;
  const seen = (pool: InsertPool) => room(pool, NOTHING).longestMs >= INSERT_SHOWN_MIN_MS;
  return {
    ...answer,
    themes: answer.themes.map((theme): PhraseTheme => {
      if (!theme.folder || seen(theme)) return theme;
      const { family, inside } = pools.get(theme.folder) ?? {};
      const rest = { ...theme };
      delete rest.also;
      if (family && seen({ folder: family })) return { ...rest, folder: family };
      if (!inside || !seen({ folder: inside })) return theme;
      return { ...rest, folder: inside, kind: theme.kind === 'theme' ? 'near' : theme.kind };
    })
  };
}

// ---------------------------------------------------------------- the shares of the wish

/** The folders of a share as one pool. */
const sharePool = ({ folders: [folder = '', ...also] }: InsertShare): InsertPool => ({
  folder,
  ...(also.length ? { also } : {})
});

/** Whether two shares speak of the same clips, in whole or in part. */
const sameClips = (a: readonly string[], b: readonly string[]) =>
  a.some(name => b.some(other => folderCovers(name, other) || folderCovers(other, name)));

/**
 * How much of ALL the inserts each folder is to take: what the wish was read to say (`said`), and
 * what only the AI could read in it. What was read by rules wins over the AI's number for the
 * same folder.
 */
export function insertShares(
  answer: Pick<InsertsAnswer, 'wish'> | null,
  said: readonly InsertShare[] = []
): InsertShare[] {
  const read = (answer?.wish ?? []).filter(
    ({ folder, exact }) =>
      exact !== undefined && !said.some(({ folders }) => sameClips(folders, [folder]))
  );
  const sum = read.reduce((all, { share, exact }) => all + (exact ? share : 0), 0);
  return [
    ...said,
    ...read.map(({ folder, share, exact }) => ({
      folders: [folder],
      share: exact ? share / Math.max(1, sum) : null
    }))
  ];
}

/** How a share came out: what the person asked for, and what is on the timeline. */
export interface ShareTally extends InsertShare {
  count: number;
  /** How many the share comes to; null for one that says no number. */
  wanted: number | null;
  total: number;
  /** The folders gave what they have, and it is fewer than the share asks for. */
  short: boolean;
  /** How many clips long enough to be seen they have; Infinity when one may come back. */
  clips: number;
}

/** The shares as the inserts of one variation keep them; a clip counts by the folder it is in. */
export function tallyShares(
  shares: readonly InsertShare[],
  placements: readonly Pick<InsertPlacement, 'folder' | 'clipKey'>[],
  clips: readonly InsertClip[]
): ShareTally[] {
  const folders = new Map(clips.map(clip => [clip.key, clip.folder]));
  const wanted = shareCounts(shares, placements.length);
  return shares.map((share, at) => {
    const count = placements.filter(({ clipKey, folder }) =>
      inShare(share, folders.get(clipKey) ?? folder)
    ).length;
    const most = wanted[at] ?? 0;
    const has = footage(clips, share);
    return {
      ...share,
      count,
      wanted: wanted[at] ?? null,
      total: placements.length,
      clips: has,
      // None of them there, and some to be had: they were not asked for yet.
      short: has < most && (count > 0 || has === 0)
    };
  });
}

/** How many clips the folders of a share have to show; one that may come back has no number. */
function footage(
  clips: readonly InsertClip[],
  { folders }: InsertShare,
  used?: ReadonlySet<string>
): number {
  const offered = clipsOffered(clips, folders).filter(
    clip => clipRoomMs(clip) >= INSERT_SHOWN_MIN_MS
  );
  if (offered.some(clip => clip.hints?.reusable)) return Infinity;
  return offered.filter(clip => !used?.has(clip.key)).length;
}

// ---------------------------------------------------------------- what is shown under what

const underOf = (themes: readonly PhraseTheme[], startMs: number, endMs: number) =>
  themes
    .filter(theme => theme.startMs < endMs && theme.endMs > startMs)
    .map(theme => ({
      theme,
      ms: Math.min(endMs, theme.endMs) - Math.max(startMs, theme.startMs)
    }));

/** The words under an insert are about its clip when they are for this much of it. */
const HEARD = 1 / 3;

/**
 * Why a clip of `folder` is there: what the most of the words under it say of the folder, when
 * the AI compared them. A place the wish gave is the wish's, unless the words are about it too.
 */
function matchOf(
  themes: readonly PhraseTheme[],
  pools: Library['pools'],
  { startMs, endMs }: { startMs: number; endMs: number },
  folder: string,
  wished: boolean
): Pick<InsertPlace, 'match' | 'about'> {
  if (!themes.length) return wished ? { match: 'wish' } : {};
  const under = underOf(themes, startMs, endMs);
  const heard: Record<InsertMatch, number> = { words: 0, near: 0, wish: 0, none: 0 };
  for (const { theme, ms } of under) {
    if (theme.kind === 'fill' || !theme.folder) continue;
    const { family, inside } = pools.get(theme.folder) ?? {};
    const shows =
      poolFolders(theme).some(name => folderCovers(name, folder)) || (family && family === folder);
    if (shows)
      heard[theme.kind === 'placed' ? 'wish' : theme.kind === 'near' ? 'near' : 'words'] += ms;
    else if (theme.kind !== 'placed' && inside === folder) heard.near += ms;
  }
  const enough = (endMs - startMs) * HEARD;
  if (heard.wish >= enough) return { match: 'wish' };
  if (heard.words >= enough) return { match: 'words' };
  if (wished) return { match: 'wish' };
  const match = heard.words + heard.near >= enough ? 'near' : 'none';
  const most = under.sort((a, b) => b.ms - a.ms).find(({ theme }) => theme.about)?.theme;
  // `about` of an insert under other words says that no folder shows them. One that does, and
  // stays away for its share or its clips, is not such.
  const has = match === 'none' && most?.kind === 'theme' && most.folder;
  return { match, ...(most?.about && !has ? { about: most.about } : {}) };
}

/** The words heard in each stretch, asked for in the video's order. */
function wordsUnder(words: readonly InsertWord[]) {
  let first = 0;
  return ({ startMs, endMs }: { startMs: number; endMs: number }): string => {
    while (first < words.length && words[first].endMs <= startMs) first += 1;
    let last = first;
    while (last < words.length && words[last].startMs < endMs) last += 1;
    return words
      .slice(first, last)
      .map(word => word.text)
      .join(' ');
  };
}

// ---------------------------------------------------------------- the folder of every insert

/** A place of the montage before its clip is chosen. */
interface Stand extends LaidInsert {
  /** The folder of the clip that is there; absent for a place that has none yet. */
  shown?: string;
  /** The person's own: it counts, and stays. */
  own?: boolean;
  /** A share of the wish put the clip there. */
  wished?: boolean;
}

interface Placed {
  /** Null for one that keeps the clip it has, and where there is nothing to show. */
  place: InsertPlace | null;
  wished: boolean;
}

interface PlacesInput {
  answer: InsertsAnswer;
  library: Library;
  shares: readonly InsertShare[];
  clips: readonly InsertClip[];
  words: readonly InsertWord[];
  /** Clips the person's own inserts show. */
  used: ReadonlySet<string>;
  /** The places are given: one stays even where no folder has a clip as long as it. */
  given: boolean;
}

/**
 * Where every insert takes its clip from, and whether a share of the wish gave it the place.
 *
 * The shares of the wish are of all the inserts, and take their places first (`seatShares`).
 * One on a subject knows its folder. Any other is what the AI would show under those words, or
 * what is closest to it, else the folder that was not seen for longest: one of a body or an
 * illness only comes under a phone, a site or a price when there is no other. A folder kept out
 * here, or over its share, gives its place to the next one; with none left the video is seen.
 */
function placesOf(
  stands: readonly Stand[],
  { answer, library, shares, clips, words, used, given }: PlacesInput
): Placed[] {
  const { room, names, wish, pools: themes } = library;
  const heard = wordsUnder(words);
  const seats = stands.map(stand => {
    const { startMs, endMs, pool } = stand;
    const without = keptOut(answer.without, startMs, endMs);
    /** What the AI would show under most of it; what only would do counts for half. */
    const best = underOf(answer.themes, startMs, endMs)
      .filter(({ theme }) => theme.folder)
      .map(({ theme, ms }) => ({ theme, worth: theme.kind === 'fill' ? ms / 2 : ms }))
      .sort((a, b) => b.worth - a.worth)[0]?.theme;
    const kind = stand.kind === 'placed' ? 'placed' : 'theme';
    const said: MixSeat['said'] = pool
      ? { folders: poolFolders(pool), kind }
      : best
        ? { folders: poolFolders(best), kind: best.kind }
        : null;
    const seat: MixSeat = {
      folders: stand.shown !== undefined ? [stand.shown] : pool ? [pool.folder] : [],
      said,
      trade: aboutTrade(heard(stand)),
      ...(stand.own ? { own: true } : {}),
      ...(stand.wished ? { wished: true } : {})
    };
    return { without, best, seat };
  });

  /** An insert may be shorter than its place, unless another one follows it at once. */
  const shorter = (at: number) => !given && stands[at + 1]?.startMs !== stands[at].endMs;
  const lengthOf = (at: number) => stands[at].endMs - stands[at].startMs;
  const seen = (pool: InsertPool, at: number) => room(pool, seats[at].without).longestMs;
  const taken = seatShares(
    seats.map(({ seat }) => seat),
    shares,
    {
      fits: (at, share) => {
        const longest = seen(sharePool(share), at);
        return given ? longest > 0 : longest >= (shorter(at) ? INSERT_SHOWN_MIN_MS : lengthOf(at));
      },
      capacity: share => footage(clips, share, used),
      folders: names.length
    }
  );

  /** The folders whose share of the inserts is full, but for the one this place belongs to. */
  const over = (at: number) => {
    const mine = shares[taken[at]]?.folders ?? [];
    return shares
      .filter(({ share, folders }) => share !== null && !sameClips(folders, mine))
      .flatMap(({ folders }) => folders);
  };
  const banned = shares.filter(({ share }) => share === 0).flatMap(({ folders }) => folders);

  /** The place shows a clip already, and nothing asks for another. */
  const stays = (at: number) => {
    const { shown, own, wished } = stands[at];
    if (shown === undefined) return false;
    if (own) return true;
    if (taken[at] >= 0) return inShare(shares[taken[at]], shown);
    if (seats[at].seat.said?.kind === 'placed') return true;
    return !wished && !inShare({ folders: over(at) }, shown);
  };

  const free = stands.flatMap(({ pool }, at) =>
    pool === null && taken[at] < 0 && !stays(at) ? [at] : []
  );
  const counts = apportion(
    wish.map(entry => entry.share),
    free.length
  );
  const mix = interleave(wish.map((entry, at) => ({ value: entry.folder, count: counts[at] })));
  const wished = new Map(free.map((at, turn) => [at, mix[turn]]));

  /** When each folder was on screen last: the one not seen for longest is next. */
  const last = new Map<string, number>();
  const turns = shares.map(() => 0);
  const placeAt = (stand: Stand, at: number): InsertPlace | null => {
    const { startMs, endMs } = stand;
    const { without, best, seat } = seats[at];
    const place = (
      { folder, also }: InsertPool,
      kept: readonly string[],
      kind: InsertPlace['kind'],
      byWish: boolean
    ): InsertPlace => {
      last.set(folder, at);
      const family = themes.get(folder)?.family;
      return {
        index: at,
        startMs,
        endMs,
        folder,
        ...(also?.length ? { also } : {}),
        ...(kept.length ? { without: kept } : {}),
        // The family is not where a share looks for clips: it would not count.
        ...(family && !byWish ? { close: [family] } : {}),
        kind,
        ...matchOf(answer.themes, themes, stand, folder, byWish)
      };
    };
    if (stays(at)) {
      last.set(stand.shown!, at);
      return null;
    }

    const others = over(at);
    if (taken[at] >= 0) {
      const share = shares[taken[at]];
      // The one of its folders the words are about, else each in its turn.
      const turn = turns[taken[at]]++;
      const inTurn = share.folders.map(
        (_, offset) => share.folders[(turn + offset) % share.folders.length]
      );
      const told = (seat.said?.kind === 'fill' ? [] : (seat.said?.folders ?? [])).filter(folder =>
        inShare(share, folder)
      );
      const folders = [...new Set([...told, ...inTurn])].filter(
        folder => room({ folder }, without).longestMs >= INSERT_SHOWN_MIN_MS
      );
      const [folder = inTurn[0], ...also] = folders;
      const laid = place({ folder, also }, [...without, ...others], 'wish', true);
      const longest = seen({ folder, also }, at);
      return shorter(at) && longest < endMs - startMs
        ? { ...laid, endMs: startMs + longest }
        : laid;
    }
    if (stand.pool && stand.kind === 'placed') return place(stand.pool, without, 'wish', false);

    const { family, inside } = themes.get(best?.folder ?? '') ?? {};
    /** Under a phone or a price one folder disturbs more than another. */
    const wrong = (folder: string) => (seat.trade && bodily(folder) ? 1 : 0);
    const inTurn = [...names].sort(
      (a, b) => wrong(a) - wrong(b) || (last.get(a) ?? -1) - (last.get(b) ?? -1)
    );
    const asked = wished.get(at);
    const pools: InsertPool[] = [
      ...(stand.pool ? [stand.pool] : []),
      ...(asked === undefined ? [] : [{ folder: asked }]),
      ...(best && !(best.kind === 'fill' && wrong(best.folder)) ? [best] : []),
      ...[family, inside].flatMap(folder => (folder && !wrong(folder) ? [{ folder }] : [])),
      ...inTurn.map(folder => ({ folder }))
    ];
    const found = (out: readonly string[]): InsertPlace | null => {
      const has = (pool: InsertPool) => room(pool, out).longestMs;
      const pool =
        // What the words are about is laid as long as its clips allow already.
        (stand.pool && has(stand.pool) > 0 ? stand.pool : undefined) ??
        pools.find(entry => has(entry) >= endMs - startMs) ??
        (given ? pools.find(entry => has(entry) > 0) : undefined);
      if (!pool) return null;
      const kind = pool === stand.pool ? 'theme' : asked === pool.folder ? 'wish' : 'fill';
      // The place is named after a folder it may show.
      const open = poolFolders(pool).filter(folder => has({ folder }) > 0);
      const [folder = pool.folder, ...also] = out.length ? open : poolFolders(pool);
      return place({ folder, also }, out, kind, kind === 'wish');
    };
    // A folder over its share comes back only when there is nothing else at all to show.
    return (
      found([...without, ...others]) ??
      (others.length ? found([...without, ...banned]) : null) ??
      (given && pools[0] ? place(pools[0], [...without, ...banned], 'fill', false) : null)
    );
  };
  return stands.map((stand, at) => ({ place: placeAt(stand, at), wished: taken[at] >= 0 }));
}

// ---------------------------------------------------------------- the inserts of every variation

/**
 * Given places as laid inserts. A place takes the folders of the phrase that is said most under
 * it, when that says what to show; any other place is left to the folders in turn.
 */
function laidOnFixed(
  fixed: NonNullable<InsertsCut['fixed']>,
  answer: Pick<InsertsAnswer, 'themes'>
): LaidInsert[] {
  return fixed.map(({ startMs, endMs }): LaidInsert => {
    const best = answer.themes
      .filter(
        theme =>
          theme.folder && theme.kind !== 'fill' && theme.startMs < endMs && theme.endMs > startMs
      )
      .map(theme => ({
        theme,
        ms: Math.min(endMs, theme.endMs) - Math.max(startMs, theme.startMs)
      }))
      .sort((a, b) => b.ms - a.ms)[0]?.theme;
    if (!best || best.kind === 'near') return { startMs, endMs, pool: null, kind: 'fill' };
    return {
      startMs,
      endMs,
      pool: { folder: best.folder, ...(best.also ? { also: best.also } : {}) },
      kind: best.kind === 'placed' ? 'placed' : 'theme'
    };
  });
}

/** The hook of one variation, laid over the voiceover's first `durationMs`. */
export interface InsertHook {
  clipKey: string;
  /** Where in its clip it starts. */
  offsetMs: number;
  durationMs: number;
}

/** What the inserts of a montage are cut from. The same input gives the same inserts. */
export type OwnInsert = Pick<
  InsertPlacement,
  'startMs' | 'endMs' | 'folder' | 'clipKey' | 'clipOffsetMs'
>;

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
  /**
   * Places that are given, not laid by the rhythm (a replaced video's old inserts). Each insert
   * stands exactly on one, and is as long as it: the clip is held on its last frame when it is
   * shorter.
   */
  fixed?: readonly { startMs: number; endMs: number }[];
  /** What the wish was read to want of the folders, of all the inserts (`insertShares`). */
  shares?: readonly InsertShare[];
  /**
   * For each of `hooks`, the inserts the person has made their own: the others are laid around
   * them, and they count for the shares.
   */
  own?: readonly (readonly OwnInsert[])[];
  /** Clips that others are wanted in the place of. */
  avoid?: ReadonlySet<string>;
  /**
   * Which variation the first of `hooks` is: 0 when absent. The variations before it stand, and
   * what they show is in `history`.
   */
  from?: number;
}

/** A seed of its own for every variation. */
const seedOf = (at: number, variation: number) => (at % 1_000_000) + variation * 7919;

/** Where inserts would stand by the rhythm alone: before anything was asked about the words. */
export const insertsByRhythm = (
  input: Pick<LayInsertsInput, 'openMs' | 'durationMs' | 'words' | 'timing' | 'longestFillMs'> & {
    fixed?: InsertsCut['fixed'];
  }
): LaidInsert[] =>
  input.fixed
    ? input.fixed.map(({ startMs, endMs }) => ({ startMs, endMs, pool: null, kind: 'fill' }))
    : layInserts({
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
  { answer: made, words, durationMs, clips, timing, zoom, at, ...cut }: InsertsCut,
  hooks: readonly (InsertHook | null)[]
): InsertPlacement[][] {
  let { history } = cut;
  const { fixed, avoid, from = 0 } = cut;
  const { answer, library, shares } = readingOf(made, clips, cut.shares);
  return hooks.map((hook, index) => {
    const variation = from + index;
    const seed = seedOf(at, variation);
    const own = cut.own?.[index] ?? [];
    const laid = fixed
      ? laidOnFixed(fixed, answer)
      : layInserts({
          openMs: hook?.durationMs ?? 0,
          durationMs,
          words,
          answer,
          timing,
          room: library.room,
          longestFillMs: library.longestFillMs,
          seed
        });
    const places = placesOf(standsAround(laid, own, clips), {
      answer,
      library,
      shares,
      clips,
      words,
      used: new Set(own.map(item => item.clipKey)),
      given: !!fixed
    }).flatMap(({ place }) => place ?? []);
    const { placements, uses } = pickInsertClips(places, clips, {
      seed,
      zoom,
      history,
      now: at + variation,
      ...(fixed ? { keepLength: true } : {}),
      ...(avoid ? { avoid } : {}),
      ...(own.length ? { shown: usesOf(own, at + variation) } : {}),
      opening: openingOf(hook)
    });
    history = [...history, ...uses];
    return placements;
  });
}

/** The answer and the shares under the names the clips have now. */
function readingOf(
  made: InsertsAnswer,
  clips: readonly InsertClip[],
  said: readonly InsertShare[] = []
) {
  const named = nowNamed(made, clips);
  const shares = insertShares(named, said);
  const wish = named.wish.filter(
    ({ folder, exact }) =>
      exact === undefined && !said.some(({ folders }) => sameClips(folders, [folder]))
  );
  const library = libraryOf(clips, { ...named, wish }, shares);
  return { answer: withinReach(named, library), library, shares };
}

const openingOf = (hook: InsertHook | null) =>
  hook && {
    key: hook.clipKey,
    startMs: hook.offsetMs,
    endMs: hook.offsetMs + hook.durationMs
  };

const usesOf = (
  shown: readonly Pick<OwnInsert, 'clipKey' | 'clipOffsetMs' | 'startMs' | 'endMs'>[],
  usedAt: number
): InsertClipUse[] =>
  shown.map(({ clipKey, clipOffsetMs, startMs, endMs }) => ({
    key: clipKey,
    startMs: clipOffsetMs,
    endMs: clipOffsetMs + endMs - startMs,
    usedAt
  }));

/** The places laid, beside the inserts that are the person's own, and these among them. */
function standsAround(
  laid: readonly LaidInsert[],
  own: readonly OwnInsert[],
  clips: readonly InsertClip[]
): Stand[] {
  if (!own.length) return [...laid];
  const folders = new Map(clips.map(clip => [clip.key, clip.folder]));
  const mine = [...own].sort((a, b) => a.startMs - b.startMs);
  return [
    ...laid.flatMap(insert => {
      const beside = besideOwn(insert, mine);
      return beside ? [{ ...insert, ...beside }] : [];
    }),
    ...mine.map(({ startMs, endMs, clipKey, folder }): Stand => ({
      startMs,
      endMs,
      pool: null,
      kind: 'fill',
      own: true,
      shown: folders.get(clipKey) ?? folder
    }))
  ].sort((a, b) => a.startMs - b.startMs);
}

/**
 * The inserts that stand, with the shares of the wish as they are now: only the places that go
 * from one folder to another get another clip, where they are and as long as they are. It asks
 * for nothing, so it can follow the words of the wish as they are typed. The same list where
 * nothing changes.
 */
export function reshareInserts(
  { answer: made, words, clips, at, ...cut }: Omit<InsertsCut, 'timing' | 'own' | 'from'>,
  docs: readonly { hook: InsertHook | null; placements: readonly InsertPlacement[] }[]
): (readonly InsertPlacement[])[] {
  const { answer, library, shares } = readingOf(made, clips, cut.shares);
  const folders = new Map(clips.map(clip => [clip.key, clip.folder]));
  const shownIn = docs.map((doc, index) => usesOf(doc.placements, at + index));
  return docs.map(({ hook, placements }, index) => {
    const standing = [...placements].sort((a, b) => a.startMs - b.startMs);
    const laid = laidOnFixed(standing, answer);
    const stands = standing.map((item, place): Stand => ({
      ...laid[place],
      shown: folders.get(item.clipKey) ?? item.folder,
      ...(item.byHand ? { own: true } : {}),
      ...(item.match === 'wish' && laid[place].kind !== 'placed' ? { wished: true } : {})
    }));
    const placed = placesOf(stands, {
      answer,
      library,
      shares,
      clips,
      words,
      used: new Set(placements.filter(item => item.byHand).map(item => item.clipKey)),
      given: !!cut.fixed
    });
    /** Another folder than the clip on screen is from. */
    const moves = ({ place }: Placed, at: number) =>
      place !== null && !inShare({ folders: poolFolders(place) }, stands[at].shown!);
    const moved = placed.flatMap((entry, at) => (moves(entry, at) ? [entry.place!] : []));
    const { placements: picked } = pickInsertClips(moved, clips, {
      seed: seedOf(at, index),
      zoom: cut.zoom,
      history: [...cut.history, ...shownIn.filter((_, other) => other !== index).flat()],
      now: at + index,
      ...(cut.fixed ? { keepLength: true } : {}),
      ...(cut.avoid ? { avoid: cut.avoid } : {}),
      shown: usesOf(
        standing.filter((_, place) => !moves(placed[place], place)),
        at + index
      ),
      opening: openingOf(hook)
    });
    const anew = new Map(
      standing.map((item, place): [InsertPlacement, InsertPlacement] => {
        const other = picked.find(({ slotIndex }) => slotIndex === place);
        if (other) return [item, { ...other, slotIndex: item.slotIndex, zoom: item.zoom }];
        if (item.byHand) return [item, item];
        // The clip stays, and may be there for another reason now.
        const { match, about, ...rest } = item;
        const { shown = item.folder } = stands[place];
        const why = matchOf(
          answer.themes,
          library.pools,
          item,
          folderCovers(item.folder, shown) ? item.folder : shown,
          placed[place].wished
        );
        const same = why.match === match && why.about === about;
        return [item, same ? item : { ...rest, ...why }];
      })
    );
    return placements.every(item => anew.get(item) === item)
      ? placements
      : placements.map(item => anew.get(item) ?? item);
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
