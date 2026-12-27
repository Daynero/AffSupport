import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * Names that cannot be written to every disk. A mirrored landing is full of them
 * (`style.css?ver=1.2`), so such a file takes a plain name, and the landing's own texts are told.
 */

const BAD = /[<>:"|?*\p{Cc}]/gu;
const RESERVED = /^(?:con|prn|aux|nul|com\d|lpt\d|conin\$|conout\$)(?:\.|$)/iu;
const KNOWN =
  /\.(?:css|m?js|html?|json|png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|otf|eot|mp4|webm|php)$/iu;
const TEXT = /\.(?:html?|css|m?js|json|xml|svg|php|txt|webmanifest)$/iu;
const MAX_TEXT_BYTES = 5 * 1024 * 1024;

/** The name itself when every disk takes it. Windows is the strict one, and projects travel. */
function writable(name: string): string {
  if (!(name.search(BAD) >= 0 || /[. ]$/u.test(name) || RESERVED.test(name))) return name;
  const query = name.indexOf('?');
  let plain = query < 0 ? name : name.slice(0, query);
  // What `wget` adds after a query says what the file is: `load.php?x.css` is a stylesheet.
  const kind = KNOWN.exec(name)?.[0];
  if (query >= 0 && plain && kind && path.extname(plain).toLowerCase() !== kind.toLowerCase())
    plain += kind;
  const made = plain.replace(BAD, '_').replace(/[. ]+$/u, '') || '_';
  return RESERVED.test(made) ? `_${made}` : made;
}

/** The same name for a disk that tells neither case nor two ways to write one letter. */
const loose = (name: string) => name.normalize('NFC').toLowerCase();

export interface Placed {
  /** Where each entry goes, in the order given. */
  places: string[][];
  /** Files that could not keep their names, as paths in the landing. */
  renamed: { from: string; to: string }[];
  /** Old name → new one, for the names the landing's texts can be told about without a mistake. */
  names: Map<string, string>;
}

export function placeNames(entries: readonly string[][]): Placed {
  const taken = new Set(entries.flatMap(segments => segments.map(loose)));
  const chosen = new Map<string, string>();
  const kept = new Set<string>();
  /** A new name for `old` that no file or folder of the landing has. */
  const other = (old: string, wanted: string) => {
    const before = chosen.get(old);
    if (before !== undefined) return before;
    const ext = path.extname(wanted);
    let name = wanted;
    for (let n = 2; taken.has(loose(name)); n += 1)
      name = `${wanted.slice(0, wanted.length - ext.length)}-${n}${ext}`;
    taken.add(loose(name));
    chosen.set(old, name);
    return name;
  };
  const made = new Map<string, string>();
  const files = new Set<string>();
  const places: string[][] = [];
  const renamed: Placed['renamed'] = [];
  // Those that need nothing go first: a new name never pushes a real one aside.
  const order = entries
    .map((segments, at) => ({ segments, at }))
    .sort(
      (a, b) =>
        Number(a.segments.some(one => writable(one) !== one)) -
        Number(b.segments.some(one => writable(one) !== one))
    );
  for (const { segments, at } of order) {
    const to: string[] = [];
    segments.forEach((segment, depth) => {
      const leaf = depth === segments.length - 1;
      const id = `${leaf ? 'f' : 'd'}:${segments.slice(0, depth + 1).join('/')}`;
      let name = made.get(id);
      if (name === undefined) {
        name = writable(segment);
        if (name !== segment) name = other(segment, name);
        else if (leaf) {
          // Two files that differ in case alone would be written one over the other.
          if (files.has(loose([...to, name].join('/')))) name = other(segment, name);
          else kept.add(segment);
        } else kept.add(segment);
        made.set(id, name);
        if (leaf) files.add(loose([...to, name].join('/')));
      }
      to.push(name);
    });
    places[at] = to;
    const from = segments.join('/');
    if (from !== to.join('/')) renamed.push({ from, to: to.join('/') });
  }
  // One that another file still goes by cannot be rewritten: nobody knows which was meant.
  const names = new Map([...chosen].filter(([old]) => !kept.has(old)));
  return { places, renamed, names };
}

/** As the bytes of a UTF-8 file, one character for each. */
const bytes = (text: string) => Buffer.from(text, 'utf8').toString('latin1');

/** The ways a page may write this name, each with the way to write the new one. */
function spellings(old: string, name: string): [string, string][] {
  const asked = old.replace(/\?/gu, '%3F');
  const coded = [encodeURI(old), encodeURIComponent(old), asked, asked.replace(/=/gu, '%3D')];
  return [
    [old, name],
    ...coded
      .flatMap(one => [one, one.replace(/%[\dA-F]{2}/gu, code => code.toLowerCase())])
      .map(one => [one, encodeURI(name)] as [string, string])
  ].flatMap(([from, to]) => [
    [from, to] as [string, string],
    [from.replace(/&/gu, '&amp;'), to] as [string, string]
  ]);
}

/** What may stand before a name, and after it. */
const STARTS = /[/"'(=\s,>`]/g;
/** A name with no sign of being one (`photo.`) is looked for only where an address begins. */
const OPENS = /[/"'(=]/;
const ENDS = /[/"'`)?#,<>&\\ \t\r\n]/;
/** Where the address a name stands in may have begun. */
const BREAKS = /["'`\s<>]|url\(/;
/** An address of another site: with a scheme, or from `//` on. */
const ELSEWHERE = /:\/\/|(?:^|[=(,;])\/\//;
const MAX_ADDRESS_CHARS = 4096;

interface Name {
  to: string;
  plain: boolean;
  /** `aux`, `con`: a word or a class too, and a folder of that name only beside a slash. */
  reserved: boolean;
}

/**
 * The text with the landing's own files under their new names; `lengths` are those of the old
 * ones, the longest first, since one spelling may begin another. One look at each place a name may
 * start: a mirrored landing has hundreds of them, too many to search for one by one.
 */
function retold(text: string, all: ReadonlyMap<string, Name>, lengths: readonly number[]): string {
  let out = '';
  let done = 0;
  const tryAt = (at: number) => {
    if (at < done) return;
    const before = text.charAt(at - 1);
    for (const length of lengths) {
      const end = at + length;
      const after = text.charAt(end);
      if (end > text.length || (after && !ENDS.test(after))) continue;
      const found = all.get(text.slice(at, end));
      if (!found) continue;
      if (found.plain && before && !OPENS.test(before)) continue;
      if (found.reserved && before !== '/' && after !== '/') continue;
      // `https://fonts.example/css?family=a` is not the landing's file, whatever it ends with.
      const head = text.slice(Math.max(0, at - MAX_ADDRESS_CHARS), at).replaceAll('\\/', '/');
      if (ELSEWHERE.test(head.split(BREAKS).at(-1)!)) return;
      out += text.slice(done, at) + found.to;
      done = end;
      return;
    }
  };
  tryAt(0);
  for (const { index } of text.matchAll(STARTS)) tryAt(index + 1);
  return done ? out + text.slice(done) : text;
}

/**
 * Puts the new names into the landing's texts. Every other byte stays as it was, whatever the
 * encoding of the file is.
 */
export async function tellNames(
  files: readonly { file: string; size: number }[],
  names: ReadonlyMap<string, string>
): Promise<void> {
  if (!names.size) return;
  const all = new Map<string, Name>();
  for (const [old, name] of names) {
    const plain = old.search(BAD) < 0 && !KNOWN.test(old);
    const reserved = plain && !old.includes('.') && RESERVED.test(old);
    for (const [from, to] of spellings(old, name)) {
      const key = bytes(from);
      if (!all.has(key)) all.set(key, { to: bytes(to), plain, reserved });
    }
  }
  const lengths = [...new Set([...all.keys()].map(key => key.length))].sort((a, b) => b - a);
  for (const { file, size } of files) {
    if (!TEXT.test(file) || size > MAX_TEXT_BYTES) continue;
    const text = await readFile(file, 'latin1');
    const told = retold(text, all, lengths);
    if (told !== text) await writeFile(file, told, 'latin1');
  }
}
