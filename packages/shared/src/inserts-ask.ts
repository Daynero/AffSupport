/**
 * What the AI is asked about the inserts, and how its answer is read (087).
 *
 * The voiceover goes to it in phrases, the folders as a numbered list, the wish in the person's
 * own words; it answers which folder shows what each phrase is about. Where the inserts then
 * stand, and for how long, is decided in code (`inserts-plan.ts`). The Edge Function sends this
 * and the web reads it, so the contract between them is one file.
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
}

/** What Claude answers, validated by `parseInsertsAiPlan` before anything trusts it. */
export interface InsertsAiPlan {
  /**
   * `theme`: the folder shows what is being talked about. `placed`: the wish itself says what is
   * shown here ("Інтро на початку"); it wins over the words and over the shares. `fill`: nothing
   * fits; the folder is only what would do.
   */
  phrases: { index: number; folder: string; kind: 'theme' | 'placed' | 'fill' }[];
  /** The mix the wish asks for, read into folder shares; empty when it asks for none. */
  wish: { folder: string; share: number }[];
  /** What the wish keeps out, from one phrase to another, both counted in. */
  without: { folder: string; first: number; last: number }[];
}

export const INSERTS_WISH_MAX_CHARS = 400;
export const INSERTS_PHRASE_MAX_CHARS = 400;

/**
 * JSON Schema for the model's answer (structured outputs).
 *
 * A folder is answered by its number in the list the message gives (`insertsPlanChoices`), not
 * by its name: a name may be a 120-character path, and 400 phrases of names would not fit the
 * answer's token limit. `insertsAnswerFolderNames` turns the numbers back into names.
 */
export const INSERTS_AI_PLAN_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['wish', 'without', 'phrases'],
  properties: {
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
    },
    without: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['folder', 'first', 'last'],
        properties: {
          folder: { type: 'integer' },
          first: { type: 'integer' },
          last: { type: 'integer' }
        }
      }
    },
    phrases: {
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
    }
  }
} as const;

export const INSERTS_SYSTEM_PROMPT = `You choose the b-roll of a short advertising video: which folder of clips is on screen while
each phrase of the voiceover is heard.

You get the numbered list of clip folders (each a number in brackets and a name, sometimes with a
one-line description), the whole voiceover cut into phrases in the order they are spoken (each
with its number and the second it starts at), and the editor's optional wish in their own words.

Always answer a folder by its number from the list, never by its name. A name may be a path of
folders inside folders, joined by " / "; a folder marked "(everything under it)" is a parent: it
stands for all the listed folders under it as one pool. When the wish or the words fit a parent
("Місто" for "Місто / Ніч" and "Місто / День"), answer the parent. Judge meaning, not shared
words, in any language.

"wish": the mix the editor asks for, as shares of folders. "місто 70%, природа 30%" with місто
as [2] and природа as [5] becomes [{"folder":2,"share":0.7},{"folder":5,"share":0.3}]. Map loose
wording to the closest listed folder. Without a wish, or when it asks for no mix, answer an empty
list. Do not invent shares the editor did not ask for.

"without": the folders the wish keeps out, each from the first phrase it is kept out of to the
last one. "без еротики" keeps it out from phrase 0 to the last phrase; "без теки Б перші 5 с"
from phrase 0 to the last phrase that starts before the 5th second. Otherwise an empty list.

"phrases": read the whole voiceover first and see what it talks about and where it moves from one
subject to the next; a subject usually lasts several phrases. Then answer every phrase once, in
order:
- If the wish says what to show here (by time, by order, by what is being said: "Інтро на
  початку", "в кінці тека Фінал"), answer that folder with kind "placed". It wins over the words.
- Otherwise, if one folder shows what is being talked about at that moment (a place, an object,
  people, an action, a state...), answer that folder with kind "theme". A phrase that only carries
  the same thought on ("and that is not all", "in just one month") belongs to the subject around
  it and keeps its folder: the picture stays with the talk and does not jump at single words.
  Change the folder when the talk moves on to something another folder shows.
- Otherwise answer kind "fill" and the folder you would use as a neutral filler. Do not call a
  folder a theme when it only could stand there.
Never answer a folder for a phrase the wish keeps it out of.`;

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
): { name: string; description?: string; parent: boolean }[] {
  const listed = folders.slice(0, INSERTS_MAX_FOLDERS);
  const seen = new Set<string>();
  const choices: { name: string; description?: string; parent: boolean }[] = [];
  for (const folder of listed) {
    const key = keyOf(folder.name);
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
    const path = folderPath(folder.name);
    for (let depth = 1; depth < path.length; depth += 1) {
      const name = path.slice(0, depth).join(' / ');
      const key = keyOf(name);
      if (seen.has(key)) continue;
      seen.add(key);
      choices.push({ name, parent: true });
    }
  }
  return choices;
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
  const phrases = request.phrases
    .slice(0, INSERTS_MAX_SLOTS)
    .map(
      ({ text, atSeconds }, index) =>
        `${index} (${atSeconds} s): ${text.slice(0, INSERTS_PHRASE_MAX_CHARS)}`
    )
    .join('\n');
  const wish = request.wish.trim().slice(0, INSERTS_WISH_MAX_CHARS);
  return `<folders>\n${folders}\n</folders>\n\n<voiceover>\n${phrases}\n</voiceover>\n\n<wish>${wish}</wish>`;
}

// ---------------------------------------------------------------- the answer

const rowsOf = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value)
    ? value.map(row => (row && typeof row === 'object' ? (row as Record<string, unknown>) : {}))
    : [];

/**
 * The model's answer with each folder number turned back into its name, ready for
 * `parseInsertsAiPlan`. A number outside the list becomes no folder (the phrase is filler, the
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
  const { phrases, wish, without } = value as Record<string, unknown>;
  return { phrases: named(phrases), wish: named(wish), without: named(without) };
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
 * A folder the person does not have, a phrase that does not exist, a negative share: each is
 * dropped rather than trusted, so a confused answer degrades to the rhythm and an even mix
 * instead of a crash or a missing clip.
 */
export function parseInsertsAiPlan(
  value: unknown,
  folders: readonly InsertFolder[],
  phraseCount: number
): InsertsAiPlan {
  const record = (value ?? {}) as Record<string, unknown>;
  const whole = (entry: unknown) =>
    typeof entry === 'number' && Number.isFinite(entry) ? Math.trunc(entry) : -1;

  const phrases: InsertsAiPlan['phrases'] = [];
  const seen = new Set<number>();
  for (const row of rowsOf(record.phrases)) {
    const index = whole(row.index);
    if (index < 0 || index >= phraseCount || seen.has(index)) continue;
    const folder = resolveFolder(row.folder, folders);
    const kind = folder && (row.kind === 'theme' || row.kind === 'placed') ? row.kind : 'fill';
    seen.add(index);
    phrases.push({ index, folder: folder ?? '', kind });
  }

  const shares = new Map<string, number>();
  for (const row of rowsOf(record.wish)) {
    const folder = resolveFolder(row.folder, folders);
    const share = typeof row.share === 'number' && Number.isFinite(row.share) ? row.share : 0;
    if (folder && share > 0) shares.set(folder, (shares.get(folder) ?? 0) + share);
  }

  const without: InsertsAiPlan['without'] = [];
  for (const row of rowsOf(record.without)) {
    const folder = resolveFolder(row.folder, folders);
    const first = Math.max(0, whole(row.first));
    const last = Math.min(phraseCount - 1, whole(row.last));
    if (folder && first <= last) without.push({ folder, first, last });
  }

  return {
    phrases: phrases.sort((a, b) => a.index - b.index),
    wish: [...shares].map(([folder, share]) => ({ folder, share })),
    without
  };
}
