/**
 * Shadow subtitles of the Studio: what is said in the video, in the language of the person who
 * edits it. They are read on screen and are part of nothing else — not of the project, not of the
 * export (docs/STUDIO.md).
 *
 * The page asks and the function `studio-translate` answers; both take the question, its price
 * and its bounds from here, so the number on the button is the number that is charged.
 */
import { captionLines, CAPTION_BRIDGE_MS, type CaptionFix } from './inserts-captions.js';
import type { InsertWord } from './inserts.js';
import { translationPrice } from './team/ai-credits.js';
import {
  isTranslationTargetLanguage,
  normalizeTranslationSegment,
  translationUnits,
  type TranslationTargetLanguage
} from './team/transcript-translation.js';

/** Something said as one thought, with its place in the video. */
export interface SpeechSentence {
  startMs: number;
  endMs: number;
  text: string;
}

const ENDS_SENTENCE = /[.!?…。！？؟।॥۔]["'»”’)\]]*$/u;
/** A pause this long ends a sentence nobody put a full stop after. */
const SENTENCE_PAUSE_MS = 1_200;
/** «Так.» and «Oh!» are read together with what follows: alone they are gone before they are seen. */
const SENTENCE_MIN_MS = 1_200;
/** Speech without a single full stop still gives sentences of readable size. */
const SENTENCE_MAX_CHARACTERS = 300;
const LINE_MAX_CHARACTERS = 1_000;

const squeeze = normalizeTranslationSegment;
const bounded = (text: string) => squeeze(squeeze(text).slice(0, LINE_MAX_CHARACTERS));

/**
 * The speech as whole sentences: words one by one translate into a word order nobody speaks.
 *
 * It is taken from what was said and not from what the captions show: a line taken off the screen
 * is still said, a line the person corrected is said the corrected way. Where a sentence ends is
 * told by the recognised words alone, so a correction changes its own sentence and no other: the
 * rest was paid for.
 */
export function speechSentences(
  words: readonly InsertWord[],
  fixes?: readonly CaptionFix[]
): SpeechSentence[] {
  const written = new Map((fixes ?? []).map(fix => [`${fix.startMs}:${fix.endMs}`, fix.text]));
  const lines = captionLines(words, fixes);
  const heard = lines.flat();
  const textOf = (word: InsertWord) => bounded(word.text + (word.after ?? ''));

  /** The number of the sentence each word is in. */
  const place: number[] = [];
  let sentence = 0;
  let from = 0;
  let length = 0;
  heard.forEach((word, at) => {
    const text = textOf(word);
    place.push(sentence);
    length += text.length + 1;
    const next = heard[at + 1];
    if (!next) return;
    const whole = ENDS_SENTENCE.test(text) && word.endMs - heard[from]!.startMs >= SENTENCE_MIN_MS;
    const full = length + textOf(next).length > SENTENCE_MAX_CHARACTERS;
    if (!whole && !full && next.startMs - word.endMs < SENTENCE_PAUSE_MS) return;
    sentence += 1;
    from = at + 1;
    length = 0;
  });

  const sentences: SpeechSentence[] = [];
  let open = -1;
  const say = (number: number, startMs: number, endMs: number, text: string) => {
    if (!text) return;
    const last = sentences.at(-1);
    if (last && open === number) {
      last.endMs = Math.max(last.endMs, endMs);
      last.text += ` ${text}`;
    } else sentences.push({ startMs, endMs, text });
    open = number;
  };
  let at = 0;
  for (const line of lines) {
    const first = line[0]!;
    const last = line.at(-1)!;
    const text = squeeze(written.get(`${first.startMs}:${last.endMs}`) ?? '');
    if (text) {
      const mark = /[\p{P}]$/u.test(text) ? '' : (last.after ?? '');
      say(place[at]!, first.startMs, last.endMs, bounded(text + mark));
    } else
      line.forEach((word, index) =>
        say(place[at + index]!, word.startMs, word.endMs, textOf(word))
      );
    at += line.length;
  }
  return sentences;
}

/**
 * The language of the speech when nobody told it, by letters that only it has; null when they do
 * not tell. A space transcript carries no language, and a video that is already in the reader's
 * own should not be offered for money.
 */
export function heardLanguage(sentences: readonly SpeechSentence[]): 'uk' | 'ru' | null {
  let text = '';
  for (const sentence of sentences) {
    if (text.length > 4_000) break;
    text += `${sentence.text.toLowerCase()} `;
  }
  const count = (letters: RegExp) => text.match(letters)?.length ?? 0;
  const letters = count(/\p{L}/gu);
  // Too little to tell by, mostly another script, or a letter of a neighbouring language.
  if (letters < 40 || count(/\p{Script=Cyrillic}/gu) < letters * 0.7) return null;
  if (count(/[ўәғқңөұүһјљњћђџѓќѕ]/gu) > 0) return null;
  const ukrainian = count(/[іїєґ]/gu);
  const russian = count(/[ыэъё]/gu);
  if (ukrainian >= letters * 0.02 && ukrainian > russian * 4) return 'uk';
  if (russian >= letters * 0.01 && russian > ukrainian * 4) return 'ru';
  return null;
}

// ---------------------------------------------------------------- the question

/**
 * How much is translated by one press: some ten minutes of speech, answered in one round of calls,
 * well within the time a function has. What is left keeps its own button.
 */
export const SHADOW_ASK_MAX_UNITS = 9_000;
const ASK_MAX_CHARACTERS = 24_000;
const ASK_MAX_LINES = 1_000;
/** How many sentences around a wanted one are sent for the model to understand it. */
const CONTEXT = 3;
const SOURCE = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/u;

export interface ShadowAsk {
  language: TranslationTargetLanguage;
  /** What the video is spoken in; null when it was not told. */
  source: string | null;
  /** The wanted sentences with those around them, in the order they are said. */
  lines: string[];
  /** Which of the lines are to be translated; only they are paid for. */
  wanted: number[];
}

/** The question about every sentence that `known` has no translation of; null when it has all. */
export function shadowAsk(
  sentences: readonly SpeechSentence[],
  known: (text: string) => boolean,
  source: string | null,
  language: TranslationTargetLanguage
): ShadowAsk | null {
  const wanted: number[] = [];
  const sent = new Set<number>();
  const seen = new Set<string>();
  let units = 0;
  let characters = 0;
  for (let at = 0; at < sentences.length; at += 1) {
    const { text } = sentences[at]!;
    if (!text || seen.has(text) || known(text)) continue;
    const more: number[] = [];
    for (
      let near = Math.max(0, at - CONTEXT);
      near <= Math.min(sentences.length - 1, at + CONTEXT);
      near += 1
    )
      if (!sent.has(near)) more.push(near);
    // As the price counts it: one space between sentences.
    const cost = [...text].length + (wanted.length ? 1 : 0);
    const weight = more.reduce((sum, near) => sum + sentences[near]!.text.length, 0);
    if (
      wanted.length > 0 &&
      (units + cost > SHADOW_ASK_MAX_UNITS ||
        characters + weight > ASK_MAX_CHARACTERS ||
        sent.size + more.length > ASK_MAX_LINES)
    )
      break;
    for (const near of more) sent.add(near);
    seen.add(text);
    wanted.push(at);
    units += cost;
    characters += weight;
  }
  if (!wanted.length) return null;
  const order = [...sent].sort((a, b) => a - b);
  const place = new Map(order.map((at, index) => [at, index]));
  return {
    language,
    source: source && SOURCE.test(source) ? source : null,
    lines: order.map(at => sentences[at]!.text),
    wanted: wanted.map(at => place.get(at)!)
  };
}

/** The question out of a request's body, every part of it bounded; null when it is not one. */
export function readShadowAsk(body: unknown): ShadowAsk | null {
  if (!body || typeof body !== 'object') return null;
  const { language, source, lines, wanted } = body as Record<string, unknown>;
  if (!isTranslationTargetLanguage(language)) return null;
  if (source !== null && (typeof source !== 'string' || source.length > 20 || !SOURCE.test(source)))
    return null;
  if (!Array.isArray(lines) || !lines.length || lines.length > ASK_MAX_LINES) return null;
  let characters = 0;
  for (const line of lines) {
    if (typeof line !== 'string' || !line || squeeze(line) !== line) return null;
    characters += line.length;
  }
  if (characters > ASK_MAX_CHARACTERS) return null;
  if (!Array.isArray(wanted) || !wanted.length || wanted.length > lines.length) return null;
  let last = -1;
  for (const at of wanted) {
    if (!Number.isInteger(at) || at <= last || at >= lines.length) return null;
    last = at as number;
  }
  const ask = { language, source, lines, wanted } as ShadowAsk;
  return askUnits(ask) > SHADOW_ASK_MAX_UNITS ? null : ask;
}

const askUnits = (ask: ShadowAsk) => translationUnits(ask.wanted.map(at => ask.lines[at]!));

/** What the wanted sentences cost: the price of any other transcript's translation. */
export const shadowAskPrice = (ask: ShadowAsk): number =>
  translationPrice(askUnits(ask), ask.language);

/** The answer: one text for every wanted sentence, in their order; null when it does not fit. */
export function readShadowAnswer(ask: ShadowAsk, value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length !== ask.wanted.length) return null;
  if (!value.every(text => typeof text === 'string')) return null;
  // A sentence left empty reads as it was said: a blank line looks like a fault.
  return value.map((text: string, index) => squeeze(text) || ask.lines[ask.wanted[index]!]!);
}

// ---------------------------------------------------------------- on screen

/** What stands under the picture, and when. */
export interface ShadowCue {
  startMs: number;
  endMs: number;
  text: string;
  /** Said as in the video: there is no translation of it yet. */
  original: boolean;
}

/** Two lines of some forty letters are read while they are said. */
const CUE_MAX_WIDTH = 84;
/** How long the last words stay when nothing is said after them. */
const CUE_HOLD_MS = 1_500;

const WIDE = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60]/u;
const widthOf = (text: string) =>
  [...text].reduce((sum, letter) => sum + (WIDE.test(letter) ? 2 : 1), 0);

/** Pieces a text may be cut between: its words, or the words inside one that has no spaces. */
function pieces(text: string): string[] {
  return text.split(/(?<=\s)/u).flatMap(word => {
    if (widthOf(word) <= CUE_MAX_WIDTH / 2) return [word];
    if (typeof Intl.Segmenter === 'function')
      return [...new Intl.Segmenter(undefined, { granularity: 'word' }).segment(word)].map(
        part => part.segment
      );
    return [...word];
  });
}

/** A long text in parts of a like length, cut at a comma where there is one near. */
export function readableParts(text: string): string[] {
  const whole = squeeze(text);
  const total = widthOf(whole);
  if (total <= CUE_MAX_WIDTH) return whole ? [whole] : [];
  const target = total / Math.ceil(total / CUE_MAX_WIDTH);
  const parts: string[] = [];
  let part = '';
  let width = 0;
  const close = () => {
    if (part.trim()) parts.push(part.trim());
    part = '';
    width = 0;
  };
  for (const piece of pieces(whole)) {
    const more = widthOf(piece);
    if (width && width + more > CUE_MAX_WIDTH + 1) close();
    part += piece;
    width += more;
    if (
      width >= target ||
      (width >= target * 0.7 && /[,;:—–、，；：.!?…。！？؟،؛]\s*$/u.test(part))
    )
      close();
  }
  close();
  // A word or two left over goes back to the line before it when there is room.
  const tail = parts.at(-1)!;
  const before = parts.at(-2);
  if (before && widthOf(before) + 1 + widthOf(tail) <= CUE_MAX_WIDTH)
    parts.splice(-2, 2, `${before} ${tail}`);
  return parts;
}

/**
 * What to read at every moment: the translation of each sentence, a long one in parts that share
 * its time by their length. A sentence with no translation yet stands as it was said.
 */
export function shadowCues(
  sentences: readonly SpeechSentence[],
  translated: (text: string) => string | undefined
): ShadowCue[] {
  return sentences.flatMap((sentence, at) => {
    const found = translated(sentence.text);
    const parts = readableParts(found ?? sentence.text);
    const next = sentences[at + 1]?.startMs ?? Infinity;
    const until = Math.max(
      sentence.endMs,
      next - sentence.endMs <= CAPTION_BRIDGE_MS
        ? next
        : Math.min(next, sentence.endMs + CUE_HOLD_MS)
    );
    const total = parts.reduce((sum, part) => sum + widthOf(part), 0) || 1;
    let used = 0;
    // The montage opens at nought, a breath before the first word: there is a line to read there.
    let from = at === 0 && sentence.startMs <= CUE_HOLD_MS ? 0 : sentence.startMs;
    return parts.map((text, index) => {
      used += widthOf(text);
      const spoken = sentence.startMs + ((sentence.endMs - sentence.startMs) * used) / total;
      const to = index === parts.length - 1 ? until : Math.round(spoken);
      const cue = { startMs: from, endMs: to, text, original: found === undefined };
      from = to;
      return cue;
    });
  });
}

/** Which cue stands at a moment; -1 for none. */
export function shadowCueAt(cues: readonly ShadowCue[], ms: number): number {
  let low = 0;
  let high = cues.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const cue = cues[middle]!;
    if (ms < cue.startMs) high = middle - 1;
    else if (ms >= cue.endMs) low = middle + 1;
    else return middle;
  }
  return -1;
}
