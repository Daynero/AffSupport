/** One place a change touches; `before` and `after` are left out for a picture. */
export interface ReviewRow {
  id: string;
  page: string;
  /** The language of the words, when they have one. */
  language?: string | null;
  /** The person has put another file here already: not ticked until they say so. */
  replaced?: boolean;
  before?: string;
  after?: string;
}

/** What is about to be changed in several places at once, for the person to look over. */
export interface Review {
  title: string;
  rows: readonly ReviewRow[];
  /** `leaveOut`: the places the person unticked. */
  apply: (leaveOut: ReadonlySet<string>) => void;
  /** What the whole change costs, the same as on the button it began from. */
  cost?: string | undefined;
  /** The change in the one place it began from. */
  only?: () => void;
}

export interface Excerpt {
  lead: string;
  was: string;
  now: string;
  tail: string;
}

/** Characters kept around the change, and the most of the change itself. */
const AROUND = 32;
const INSIDE = 120;

const isLetter = (text: string | undefined) => text !== undefined && /[\p{L}\p{N}]/u.test(text);
const short = (text: string) =>
  text.length <= INSIDE
    ? text
    : `${text.slice(0, INSIDE / 2).trimEnd()} … ${text.slice(-INSIDE / 2).trimStart()}`;

/** The part of a text that changes, by whole words, with a few words around it. */
export function excerpt(before: string, after: string): Excerpt {
  const most = Math.min(before.length, after.length);
  let start = 0;
  while (start < most && before[start] === after[start]) start += 1;
  let end = 0;
  while (end < most - start && before[before.length - 1 - end] === after[after.length - 1 - end])
    end += 1;
  while (start > 0 && isLetter(before[start - 1])) start -= 1;
  while (end > 0 && isLetter(before[before.length - end])) end -= 1;
  const lead = before.slice(0, start);
  const tail = before.slice(before.length - end);
  return {
    lead: lead.length > AROUND ? `…${lead.slice(-AROUND)}` : lead,
    was: short(before.slice(start, before.length - end)),
    now: short(after.slice(start, after.length - end)),
    tail: tail.length > AROUND ? `${tail.slice(0, AROUND)}…` : tail
  };
}
