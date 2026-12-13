/**
 * Ukrainian numbers and places for every line Vady writes (the template line, the report, the fake
 * model, and the sentence handed to the real one). One place, so «3 об'єктів у 1 просторах» cannot
 * come back. Pure: no Deno, no database. The owner lines are made here, in the edge function; the
 * SQL checks write no counts (their `title_uk` is a title).
 */

/** The three forms of a noun: 1, 2–4, 5+ (and 11–14, which are 5+). */
export type Forms = readonly [one: string, few: string, many: string];

export const OBJECT: Forms = ["об'єкт", "об'єкти", "об'єктів"];
export const CATALOG: Forms = ['каталог', 'каталоги', 'каталогів'];

/** 1 → 0 (один), 2–4 → 1 (кілька), the rest, with 11–14, → 2 (багато). */
export function pluralIndex(n: number): 0 | 1 | 2 {
  const whole = Math.abs(Math.trunc(n));
  const tens = whole % 100;
  const units = whole % 10;
  if (units === 1 && tens !== 11) return 0;
  if (units >= 2 && units <= 4 && (tens < 12 || tens > 14)) return 1;
  return 2;
}

/** The noun in the form that goes with `n`: «об'єкт», «об'єкти», «об'єктів». */
export const pluralForm = (n: number, forms: Forms): string => forms[pluralIndex(n)];

/** «3 об'єкти». */
export const countOf = (n: number, forms: Forms): string => `${n} ${pluralForm(n, forms)}`;

/** «у 1 просторі», «у 2 просторах», «у 21 просторі», «у 11 просторах». */
export const inSpaces = (n: number): string =>
  `у ${n} ${pluralIndex(n) === 0 ? 'просторі' : 'просторах'}`;

/** Up to this many spaces are named; more are only counted. */
export const NAMED_SPACES = 3;

/** «Alpha», «Alpha і Beta», «Alpha, Beta і Gamma». */
export function listOf(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} і ${names.at(-1)}`;
}

export interface WhereSubject {
  space_name: string | null;
  /** A display name the evidence already carries; never an email. */
  person?: string | null;
}

export interface Where {
  /** Distinct space names known for the subjects shown. */
  spaces: string[];
  /** How many spaces the finding touches (the database's count). */
  teams: number;
  /** The subjects shown are all of them; false when the packet was cut. */
  complete: boolean;
}

/**
 * «3 об'єкти у просторі Alpha», «5 об'єктів у просторах Alpha і Beta», «8 об'єктів у 7 просторах».
 * Spaces are named only when there are at most three and every one of them is known; one concrete
 * person is «Андрій у Goor R2» (`people` are the pairs found, if every subject has one).
 */
export function scaleText(
  objects: number,
  where: Where,
  people: ReadonlyArray<{ person: string; space: string | null }> = [],
  forms: Forms = OBJECT
): string {
  const count = countOf(objects, forms);
  if (people.length > 0 && people.length <= NAMED_SPACES)
    return `${count}: ${people.map(p => (p.space ? `${p.person} у ${p.space}` : p.person)).join('; ')}`;
  const { teams, spaces } = where;
  if (teams <= 0) return count;
  if (teams <= NAMED_SPACES && where.complete && spaces.length === teams)
    return `${count} у ${teams === 1 ? 'просторі' : 'просторах'} ${listOf(spaces)}`;
  return `${count} ${inSpaces(teams)}`;
}

const EMAIL = /@/u;

/** Distinct space names, in order, and the person pairs when every subject carries a name. */
export function whereOf(
  subjects: readonly WhereSubject[],
  teams: number,
  more: number
): { where: Where; people: Array<{ person: string; space: string | null }> } {
  const spaces: string[] = [];
  for (const s of subjects) {
    const name = s.space_name?.trim();
    if (name && !spaces.includes(name)) spaces.push(name);
  }
  const pairs = new Map<string, { person: string; space: string | null }>();
  let everyone = subjects.length > 0 && more === 0;
  for (const s of subjects) {
    const person = s.person?.trim();
    if (!person || EMAIL.test(person)) {
      everyone = false;
      break;
    }
    const space = s.space_name?.trim() || null;
    pairs.set(`${person}\u0000${space ?? ''}`, { person, space });
  }
  return {
    where: { spaces, teams, complete: more === 0 },
    people: everyone ? [...pairs.values()] : []
  };
}
