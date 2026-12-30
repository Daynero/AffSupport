/**
 * What the AI is asked about the inserts, and how its answer is read (087).
 *
 * The voiceover goes to it in phrases, the folders as a numbered list, the wish in the person's
 * own words; it cuts the talk into parts by what each is about and answers which folders show
 * that, or that none does. Where the inserts then stand, and for how long, is decided in code
 * (`inserts-plan.ts`). The Edge Function sends this and the web reads it, so the contract between
 * them is one file.
 */

import {
  folderPath,
  folderRun,
  folderSegments,
  INSERTS_MAX_FOLDERS,
  INSERTS_MAX_SLOTS,
  type InsertFolder
} from './inserts.js';

/** What the web sends to the Edge Function; small, text only, no media. */
export interface InsertsPlanRequest {
  folders: InsertFolder[];
  /**
   * Every phrase in the order they are spoken: its place in the list is its number. `atSeconds`
   * is where it starts, so a wish can say "the first 5 seconds".
   */
  phrases: { text: string; atSeconds: number }[];
  /** Free text, e.g. "місто 70%, природа 30%". */
  wish: string;
  language?: string;
  /** The language the person reads Soty in: what a part is about is written in it. */
  aboutIn?: string;
}

/** What Claude answers, validated by `parseInsertsAiPlan` before anything trusts it. */
export interface InsertsAiPlan {
  /**
   * The talk by what it is about: the phrases from `first` to `last`, both counted in, in order.
   * `theme`: the folder shows what is being said, and so do those in `also`. `placed`: the wish
   * itself says what is shown here ("Інтро на початку"); it wins over the words and over the
   * shares. `near`: the folder only has something to do with it. `fill`: nothing has, and the
   * folder is what would disturb least.
   */
  parts: {
    first: number;
    last: number;
    folder: string;
    also?: string[];
    kind: 'theme' | 'placed' | 'near' | 'fill';
    /** What is spoken of, in a few words. */
    about?: string;
  }[];
  /**
   * The mix the wish asks for, read into folder shares of all the inserts; empty when it asks for
   * none. `exact`: the wish says how much; false, it only wants more. Absent in answers of before.
   */
  wish: { folder: string; share: number; exact?: boolean }[];
  /** What the wish keeps out, from one phrase to another, both counted in. */
  without: { folder: string; first: number; last: number }[];
}

export const INSERTS_WISH_MAX_CHARS = 400;
export const INSERTS_PHRASE_MAX_CHARS = 400;
/** What the AI is told of the clips of one folder: so many names, each no longer than this. */
export const INSERTS_CLIP_LABELS = 8;
export const INSERTS_CLIP_LABEL_MAX_CHARS = 48;
/** What is spoken of in a part, kept no longer than this. */
const ABOUT_MAX_CHARS = 80;
/** How many folders besides the best one an insert may draw from. */
const ALSO_MAX = 2;

const integer = { type: 'integer' } as const;
const objectOf = <T extends Record<string, unknown>>(properties: T) =>
  ({
    type: 'object',
    additionalProperties: false,
    required: Object.keys(properties),
    properties
  }) as const;

/**
 * JSON Schema for the model's answer (structured outputs).
 *
 * A folder is answered by its number in the list the message gives (`insertsPlanChoices`), not
 * by its name: a name may be a 120-character path. `insertsAnswerFolderNames` turns the numbers
 * back into names. `about` is written before the folders and `fit` after them, so a part is put
 * into words before it is matched, and the match is judged once it is made.
 */
export const INSERTS_AI_PLAN_SCHEMA = objectOf({
  wish: {
    type: 'array',
    items: objectOf({ folder: integer, exact: { type: 'boolean' }, share: { type: 'number' } })
  },
  without: { type: 'array', items: objectOf({ folder: integer, first: integer, last: integer }) },
  parts: {
    type: 'array',
    items: objectOf({
      first: integer,
      last: integer,
      about: { type: 'string' },
      folders: { type: 'array', items: integer },
      fit: { type: 'string', enum: ['shows', 'near', 'nothing', 'wished'] }
    })
  }
});

export const INSERTS_SYSTEM_PROMPT = `You choose the b-roll of a short advertising video: which folder of clips is on screen while
each part of the voiceover is heard. The viewer should see what is being said at that moment.

You get the numbered list of clip folders (a number in brackets, the name, and sometimes a note
about the folder or what its clips are called), the whole voiceover cut into phrases in the order
they are spoken (each with its number and the second it starts at), and the editor's optional
wish in their own words. Any of it may be in any language: judge meaning, not shared words.

Always answer a folder by its number from the list, never by its name. A name may be a path of
folders inside folders, joined by " / "; a folder marked "(everything under it)" is a parent: it
stands for all the listed folders under it as one pool.

"wish": the mix the editor asks for, as shares of all the clips on screen. "місто 70%, природа
30%" with місто as [2] and природа as [5] becomes [{"folder":2,"exact":true,"share":0.7},
{"folder":5,"exact":true,"share":0.3}]; what the shares leave belongs to no folder, so "половина
місто" is [2] alone with share 0.5. "exact" is false when the wish only wants more of a folder and
says no number ("частіше природа"): then share is 1. Map loose wording to the closest listed
folder, or to the parent when it means everything under it. Without a wish, or when it asks for no
mix, answer an empty list. Do not invent shares the editor did not ask for.

"without": the folders the wish keeps out, each from the first phrase it is kept out of to the
last one. "без еротики" keeps it out from phrase 0 to the last phrase; "без теки Б перші 5 с"
from phrase 0 to the last phrase that starts before the 5th second. Otherwise an empty list.

"parts": read the whole voiceover first. Then go through it phrase by phrase, asking what the
viewer would want to see while it is heard, and begin a new part each time that changes: from a
kitchen to a street, from a price to a happy face, even if the new thing takes one phrase and
the story goes on. Phrases about the same thing are one part, and so are those that only carry
the same thought on ("and that is not all"): the picture does not jump at a single word. Every
phrase is in exactly one part. Of each part answer:
- "first", "last": the numbers of its first and its last phrase.
- "about": the thing that is spoken of there, in two to six words, in the language that
  <about-language> names; without it, in the language of the voiceover.
- "folders": the folder whose clips show it best, then up to two more whose clips show the same
  thing as well. When nothing shows it, one folder that would disturb the words least.
- "fit": how the clips of the first folder stand to the words.
  "shows": the thing that is spoken of is the thing they show: the object, place, people, body
    part, action or state, whatever is claimed about it. A car shows praise of the car, its
    faults and buying it.
  "near": the thing itself is not in them, only something that has to do with it.
  "nothing": no folder has anything to do with it. Greetings, doubts, promises and calls to act
    ("order now", "do not put it off") mostly are this. Of the folders that would do, a body, an
    illness or anything intimate is the last choice beside a phone, a site, an order or a price.
  "wished": the wish says what to show here, by time, by order or by what is being said ("Інтро
    на початку", "в кінці тека Фінал"). It wins over the words.
The speaker's own face is better than a picture of something else: money shows a price, a
discount, a refund or earnings, but not an order, a hurry or a promise.
Never answer a folder for a part the wish keeps it out of.`;

// ---------------------------------------------------------------- what the clips are called

/**
 * A few names of a folder's clips as words that tell what is in it. What every clip of the folder
 * is called ("compressed", the folder's own name) and numbers say nothing and are left out, so
 * "IMG_2031" gives no name at all.
 */
export function clipLabels(names: readonly string[]): string[] {
  const split = names.map(name =>
    name
      .replace(/\.[^.]+$/u, '')
      .split(/[\s_]+/u)
      .filter(
        part => /\p{L}{3}/u.test(part) && !/^(?:img|vid|video|mov|dsc|clip)\P{L}*$/iu.test(part)
      )
  );
  const common = (part: string) => split.length > 1 && split.every(parts => parts.includes(part));
  const labels = new Set<string>();
  for (const parts of split) {
    const label = parts.filter(part => !common(part)).join(' ');
    if (label) labels.add(label.slice(0, INSERTS_CLIP_LABEL_MAX_CHARS));
  }
  // Evenly through the folder: neighbours by name are often takes of one thing.
  const all = [...labels];
  const step = Math.max(1, all.length / INSERTS_CLIP_LABELS);
  return Array.from(
    { length: Math.min(all.length, INSERTS_CLIP_LABELS) },
    (_, at) => all[Math.floor(at * step)]
  );
}

// ---------------------------------------------------------------- the folders by number

/** One folder name as the model reads it: its path parts joined by " / ". */
const spelled = (name: string) => folderPath(name).join(' / ');
const keyOf = (name: string) => folderSegments(name).join('/');

/**
 * The folders the model may answer, by number: every folder of the request in its order, then
 * every parent of a path that is not itself a folder of the request ("Місто" for "Місто / Ніч"),
 * so an answer that means "anything under it" still fits in one integer.
 */
export function insertsPlanChoices(
  folders: readonly InsertFolder[]
): { name: string; note: string; parent: boolean }[] {
  const listed = folders.slice(0, INSERTS_MAX_FOLDERS);
  const seen = new Set<string>();
  const choices: { name: string; note: string; parent: boolean }[] = [];
  for (const folder of listed) {
    const key = keyOf(folder.name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const said = folder.description?.trim().slice(0, 160) ?? '';
    const clips = folder.clips?.length ? `clips: ${folder.clips.join(', ')}` : '';
    const note = [said, clips].filter(Boolean).join('; ');
    choices.push({ name: spelled(folder.name), note, parent: false });
  }
  for (const folder of listed) {
    const path = folderPath(folder.name);
    for (let depth = 1; depth < path.length; depth += 1) {
      const name = path.slice(0, depth).join(' / ');
      const key = keyOf(name);
      if (seen.has(key)) continue;
      seen.add(key);
      choices.push({ name, note: '', parent: true });
    }
  }
  return choices;
}

/** The languages Soty speaks, as the model is told of them. */
const ABOUT_LANGUAGES: ReadonlyMap<string, string> = new Map([
  ['en', 'English'],
  ['uk', 'Ukrainian']
]);

/** The user message: data only, every field bounded. */
export function insertsPlanUserMessage(request: InsertsPlanRequest): string {
  const folders = insertsPlanChoices(request.folders)
    .map((choice, number) => {
      const tail = choice.parent ? ' (everything under it)' : choice.note && `: ${choice.note}`;
      return `[${number}] ${choice.name}${tail}`;
    })
    .join('\n');
  const phrases = request.phrases
    .slice(0, INSERTS_MAX_SLOTS)
    .map(
      ({ text, atSeconds }, index) =>
        `${index} (${atSeconds} s): ${text.slice(0, INSERTS_PHRASE_MAX_CHARS)}`
    )
    .join('\n');
  const wish = request.wish.trim().slice(0, INSERTS_WISH_MAX_CHARS);
  const about = ABOUT_LANGUAGES.get(request.aboutIn ?? '');
  return `<folders>\n${folders}\n</folders>\n\n<voiceover>\n${phrases}\n</voiceover>\n\n<wish>${wish}</wish>${
    about ? `\n\n<about-language>${about}</about-language>` : ''
  }`;
}

// ---------------------------------------------------------------- the answer

const rowsOf = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value)
    ? value.map(row => (row && typeof row === 'object' ? (row as Record<string, unknown>) : {}))
    : [];

type Kind = InsertsAiPlan['parts'][number]['kind'];
const KINDS: Readonly<Record<string, Kind>> = {
  shows: 'theme',
  near: 'near',
  nothing: 'fill',
  wished: 'placed'
};
const KINDS_READ: readonly Kind[] = Object.values(KINDS);

/**
 * The model's answer with each folder number turned back into its name, ready for
 * `parseInsertsAiPlan`. A number outside the list becomes no folder (the part is filler, the
 * share is dropped); anything that is not an object is passed on for the parser to reject.
 */
export function insertsAnswerFolderNames(
  value: unknown,
  folders: readonly InsertFolder[]
): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const choices = insertsPlanChoices(folders);
  const name = (folder: unknown) =>
    typeof folder === 'number' && Number.isInteger(folder) ? (choices[folder]?.name ?? null) : null;
  const named = (rows: unknown) => rowsOf(rows).map(row => ({ ...row, folder: name(row.folder) }));
  const { parts, wish, without } = value as Record<string, unknown>;
  return {
    parts: rowsOf(parts).map(({ first, last, about, folders: numbers, fit }) => {
      const [folder, ...also] = Array.isArray(numbers) ? numbers.map(name) : [];
      return { first, last, about, folder, also, kind: KINDS[String(fit)] ?? 'fill' };
    }),
    wish: named(wish),
    without: named(without)
  };
}

function resolveFolder(name: unknown, folders: readonly InsertFolder[]): string | null {
  if (typeof name !== 'string') return null;
  const exact = folders.find(folder => keyOf(folder.name) === keyOf(name));
  if (exact) return exact.name;
  // A parent: spelled as the first folder under it spells it.
  for (const folder of folders) {
    const at = folderRun(folder.name, name);
    if (at >= 0)
      return folderPath(folder.name)
        .slice(at, at + folderSegments(name).length)
        .join(' / ');
  }
  return null;
}

/**
 * Reads the model's JSON defensively.
 *
 * A folder the person does not have, a phrase that does not exist or is answered already, a
 * negative share: each is dropped rather than trusted, so a confused answer degrades to the
 * rhythm and an even mix instead of a crash or a missing clip.
 */
export function parseInsertsAiPlan(
  value: unknown,
  folders: readonly InsertFolder[],
  phraseCount: number
): InsertsAiPlan {
  const record = (value ?? {}) as Record<string, unknown>;
  const whole = (entry: unknown) => (typeof entry === 'number' ? Math.trunc(entry) : NaN);
  /** The rows that speak of phrases there are, in their order. */
  const spans = (rows: unknown) =>
    rowsOf(rows)
      .map(row => ({
        row,
        first: Math.max(0, whole(row.first)),
        last: Math.min(phraseCount - 1, whole(row.last))
      }))
      .filter(({ first, last }) => first <= last)
      .sort((a, b) => a.first - b.first);

  const parts: InsertsAiPlan['parts'] = [];
  for (const { row, last, ...said } of spans(record.parts)) {
    const first = Math.max(said.first, (parts.at(-1)?.last ?? -1) + 1);
    if (first > last) continue;
    const named = (Array.isArray(row.also) ? row.also : []).map(name =>
      resolveFolder(name, folders)
    );
    const [folder = '', ...also] = new Set(
      [resolveFolder(row.folder, folders), ...named].filter(name => name !== null)
    );
    const kind = (folder && KINDS_READ.find(entry => entry === row.kind)) || 'fill';
    const about = typeof row.about === 'string' ? row.about.trim().slice(0, ABOUT_MAX_CHARS) : '';
    parts.push({
      first,
      last,
      folder,
      ...(also.length ? { also: also.slice(0, ALSO_MAX) } : {}),
      kind,
      ...(about ? { about } : {})
    });
  }

  const shares = new Map<string, InsertsAiPlan['wish'][number]>();
  for (const row of rowsOf(record.wish)) {
    const folder = resolveFolder(row.folder, folders);
    const share = typeof row.share === 'number' && Number.isFinite(row.share) ? row.share : 0;
    if (!folder || share <= 0) continue;
    const known = shares.get(folder);
    const exact = typeof row.exact === 'boolean' ? row.exact : known?.exact;
    shares.set(folder, {
      folder,
      share: (known?.share ?? 0) + share,
      ...(exact === undefined ? {} : { exact })
    });
  }

  const without: InsertsAiPlan['without'] = [];
  for (const { row, first, last } of spans(record.without)) {
    const folder = resolveFolder(row.folder, folders);
    if (folder) without.push({ folder, first, last });
  }

  return { parts, wish: [...shares.values()], without };
}
