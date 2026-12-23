import path from 'node:path';

/**
 * File types whose contents can reference assets and therefore need rewriting
 * once an asset's extension changes (e.g. `hero.jpg` → `hero.webp`).
 */
export const REWRITABLE_EXTENSIONS = new Set(['.html', '.htm', '.css', '.js', '.mjs', '.cjs']);

export function isRewritableFile(relPath: string): boolean {
  return REWRITABLE_EXTENSIONS.has(path.extname(relPath).toLowerCase());
}

/**
 * Any local reference we might have to update ends in one of these media
 * extensions. Scanning broadly and only rewriting tokens that resolve to a
 * genuinely renamed asset keeps the pass safe: unrelated strings, external
 * URLs and untouched files never match the rename map.
 */
const MEDIA = String.raw`\.(?:jpe?g|png|webp|gif|svg|mp4|mov|m4v|mkv|webm|avi|mpe?g|mts|m2ts)`;
/** A whole quoted value, which may hold spaces and brackets a bare address cannot. */
const quoted = (quote: string) =>
  String.raw`(?<=${quote})[^${quote}<>\r\n]*?${MEDIA}(?:[?#][^${quote}<>\r\n]*)?(?=${quote})`;
/** Starts only where a token does: tried from every character, an inlined picture takes minutes. */
const BARE = String.raw`(?<![^\s'"()<>,\x60])[^\s'"()<>,\x60]*${MEDIA}(?:[?#][^\s'"()<>,\x60]*)?`;
const BARE_PATTERN = new RegExp(BARE, 'gi');
const TOKEN_PATTERN = new RegExp(`${quoted('"')}|${quoted("'")}|${BARE}`, 'gi');
const SEPARATOR = /[\s'"()<>,`]/;

/** Text files that are never rewritten but can still name a file. */
const NAMING_EXTENSIONS = new Set(['.json', '.svg', '.xml', '.php', '.txt', '.webmanifest']);

export function mayNameFiles(relPath: string): boolean {
  return isRewritableFile(relPath) || NAMING_EXTENSIONS.has(path.extname(relPath).toLowerCase());
}

/** A scheme (`http:`, `data:`, `blob:`, `mailto:` …) or protocol-relative URL. */
const EXTERNAL_PATTERN = /^(?:[a-zA-Z][a-zA-Z0-9+.-]*:|\/\/)/;

/**
 * A mapping of old → new asset paths, both relative to the landing root and
 * expressed with POSIX separators and their real (decoded) file names.
 */
export type RenameMap = Map<string, string>;

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Resolves a reference token (as written in a file) to a normalized POSIX path
 * relative to the landing root, or null when it points outside the landing or
 * cannot be resolved locally.
 */
export function resolveReference(fileRelPath: string, tokenPath: string): string | null {
  const decoded = safeDecode(tokenPath);
  const fileDir = path.posix.dirname(toPosix(fileRelPath));
  const joined = decoded.startsWith('/')
    ? decoded.slice(1)
    : path.posix.join(fileDir === '.' ? '' : fileDir, decoded);
  const normalized = path.posix.normalize(joined);
  if (normalized.startsWith('../') || normalized === '..') return null;
  return normalized.replace(/^\.\//, '');
}

/** Splits a matched token into its path and its `?query`/`#hash` suffix. */
function splitSuffix(token: string): { pathPart: string; suffix: string } {
  const marker = token.search(/[?#]/);
  return marker === -1
    ? { pathPart: token, suffix: '' }
    : { pathPart: token.slice(0, marker), suffix: token.slice(marker) };
}

/**
 * Rewrites every local asset reference in a file's text according to the rename
 * map. Query strings and hash fragments are preserved, external/data/blob URLs
 * are left untouched, and relative/`../` paths keep their exact form: only the
 * final segment is replaced.
 *
 * It used to replace only the extension, which was all a `.jpg` → `.webp` change
 * needed. Renumbering the media changes the name as well, and a reference left
 * pointing at `hero.webp` when the file is now `img3.webp` is a landing with a
 * hole in it. The prefix a file wrote — `./`, `../../assets/`, a leading `/` —
 * is kept exactly as it was, because that is what makes the reference resolve
 * from where it is written.
 */
export function rewriteReferences(
  text: string,
  fileRelPath: string,
  renames: RenameMap,
  /** Every file of the landing: a quoted address naming one of them is left whole. */
  files: ReadonlySet<string> = new Set()
): { text: string; count: number; rewritten: Set<string> } {
  const rewritten = new Set<string>();
  if (!renames.size) return { text, count: 0, rewritten };
  const lower = new Map([...renames.keys()].map(from => [from.toLowerCase(), from]));
  let count = 0;
  const rewrite = (match: string): string => {
    const { pathPart, suffix } = splitSuffix(match);
    if (EXTERNAL_PATTERN.test(pathPart)) return match;
    const resolved = resolveReference(fileRelPath, pathPart);
    if (!resolved) return match;
    const from = renames.has(resolved) ? resolved : lower.get(resolved.toLowerCase());
    const target = from === undefined ? undefined : renames.get(from);
    if (from === undefined || !target) {
      // Not one address after all, so the addresses inside it are read one by one.
      return SEPARATOR.test(match) && !files.has(resolved)
        ? match.replace(BARE_PATTERN, rewrite)
        : match;
    }
    // Only the last segment, and only when the file stayed where it was: a rename that also
    // moved the file would need every prefix recomputed per referring file, and nothing here
    // produces one.
    if (path.posix.dirname(target) !== path.posix.dirname(resolved)) return match;
    // Written as it was written. A file that spells its reference percent-encoded gets a
    // percent-encoded replacement; one that spells it plainly gets a plain one. Swapping only
    // the extension used to preserve this for free.
    const written = /[^/\\]+$/u.exec(pathPart)?.[0] ?? '';
    const basename = path.posix.basename(target);
    const rewrittenPath = pathPart.replace(
      /[^/\\]+$/u,
      safeDecode(written) === written ? basename : encodeURIComponent(basename)
    );
    if (rewrittenPath === pathPart) return match;
    count += 1;
    rewritten.add(from);
    return `${rewrittenPath}${suffix}`;
  };
  return { text: text.replace(TOKEN_PATTERN, rewrite), count, rewritten };
}

/**
 * Which of these files a text still names. It errs towards yes: a file kept for nothing costs
 * some bytes, a file deleted while something asks for it is a hole in the landing.
 */
export function namedFiles(
  text: string,
  fileRelPath: string,
  relPaths: readonly string[],
  files: ReadonlySet<string>
): string[] {
  /** The names written in the text, with the other files of the landing they lead to. */
  const written = new Map<string, Set<string | null>>();
  for (const token of text.match(BARE_PATTERN) ?? []) {
    const { pathPart } = splitSuffix(token);
    if (EXTERNAL_PATTERN.test(pathPart)) continue;
    const resolved = resolveReference(fileRelPath, pathPart);
    const name = path.posix.basename(safeDecode(pathPart)).toLowerCase();
    const leads = written.get(name) ?? new Set();
    leads.add(resolved && files.has(resolved) ? resolved : null);
    written.set(name, leads);
  }
  let haystack: string | null = null;
  return relPaths.filter(relPath => {
    const name = path.posix.basename(relPath).toLowerCase();
    // A name with a space can be written unquoted, where no pattern would see it whole.
    if (SEPARATOR.test(name)) {
      const all = (haystack ??= text.toLowerCase());
      return [name, encodeURI(name), encodeURIComponent(name)].some(form =>
        all.includes(form.toLowerCase())
      );
    }
    const leads = written.get(name);
    return Boolean(leads && (leads.has(null) || leads.has(relPath)));
  });
}

const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const CP1251 = new TextDecoder('windows-1251');
let cp1251Bytes: Map<string, number> | null = null;

function encodeCp1251(text: string): Buffer {
  cp1251Bytes ??= new Map(
    [...CP1251.decode(Uint8Array.from({ length: 256 }, (_, byte) => byte))].map((char, byte) => [
      char,
      byte
    ])
  );
  const bytes: number[] = [];
  for (const char of text) {
    const byte = cp1251Bytes.get(char);
    // Only a new file name can bring such a character, and an address may be percent-encoded.
    if (byte === undefined) bytes.push(...Buffer.from(encodeURIComponent(char)));
    else bytes.push(byte);
  }
  return Buffer.from(bytes);
}

/**
 * A landing's text, with the way back to its bytes. What is not UTF-8 goes through
 * windows-1251, which gives every byte its own character, so an edit leaves the rest as it
 * was. UTF-16 is read only: `encode` is null.
 */
export function decodeLandingText(bytes: Uint8Array): {
  text: string;
  encode: ((text: string) => Buffer) | null;
} {
  if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)) {
    const label = bytes[0] === 0xff ? 'utf-16le' : 'utf-16be';
    return { text: new TextDecoder(label).decode(bytes), encode: null };
  }
  try {
    return { text: UTF8.decode(bytes), encode: text => Buffer.from(text, 'utf8') };
  } catch {
    return { text: CP1251.decode(bytes), encode: encodeCp1251 };
  }
}

export function toPosix(value: string): string {
  return value.split(path.sep).join('/');
}
