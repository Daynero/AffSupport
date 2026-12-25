import { createWriteStream } from 'node:fs';
import { copyFile, lstat, mkdir, readdir } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { openPromise, type Entry, type ZipFile } from 'yauzl';
import { LandingFailure } from './errors.js';
import { placeNames, tellNames, type Placed } from './names.js';

/**
 * Brings somebody else's landing onto the disk. The whole archive is checked before the first file
 * is written, and it is unpacked by the same reader that checked it: two programs may read one
 * broken archive in two ways, and only one of them was asked.
 */

export const LANDING_LIMITS = {
  files: 20_000,
  bytes: 2 * 1024 * 1024 * 1024,
  fileBytes: 1024 * 1024 * 1024,
  /** Text packs 10–30 times; past this a small archive is made to fill the disk. */
  ratio: 300,
  depth: 40
};

const JUNK = /(?:^|\/)(?:__MACOSX(?:\/|$)|\.git(?:\/|$)|\.DS_Store$|Thumbs\.db$|\._[^/]*$)/iu;
const UTF8 = new TextDecoder('utf-8', { fatal: true });

/** Names without the UTF-8 mark: macOS writes UTF-8 all the same, old Windows archivers cp866. */
function entryName(entry: Entry): string {
  const raw = entry.fileNameRaw;
  try {
    return UTF8.decode(raw);
  } catch {
    return new TextDecoder('ibm866').decode(raw);
  }
}

interface Item {
  entry: Entry;
  segments: string[];
}

/** Where the entry goes; null for a folder or for a computer's own litter. */
function checkEntry(entry: Entry): Item | null {
  const unsafe = () => new LandingFailure('LANDING_UNSAFE_ARCHIVE');
  const name = entryName(entry).replace(/\\/gu, '/');
  if (!name || name.includes('\0') || name.startsWith('/') || /^[A-Za-z]:/u.test(name))
    throw unsafe();
  const segments = name.split('/').filter(segment => segment !== '' && segment !== '.');
  if (segments.includes('..')) throw unsafe();
  // Links and devices: anything that is not a plain file or a folder.
  const type = (entry.externalFileAttributes >>> 16) & 0o170000;
  if (type !== 0 && type !== 0o100000 && type !== 0o040000) throw unsafe();
  if (name.endsWith('/') || type === 0o040000 || !segments.length || JUNK.test(name)) return null;
  if (entry.isEncrypted() || !entry.canDecodeFileData())
    throw new LandingFailure('LANDING_UNREADABLE');
  if (segments.length > LANDING_LIMITS.depth) throw unsafe();
  const { uncompressedSize, compressedSize } = entry;
  if (uncompressedSize > LANDING_LIMITS.fileBytes) throw new LandingFailure('LANDING_TOO_LARGE');
  if (
    uncompressedSize > 1024 * 1024 &&
    uncompressedSize / Math.max(1, compressedSize) > LANDING_LIMITS.ratio
  )
    throw unsafe();
  return { entry, segments };
}

async function readItems(zip: ZipFile): Promise<Item[]> {
  if (zip.entryCount > LANDING_LIMITS.files * 2) throw new LandingFailure('LANDING_TOO_LARGE');
  const items: Item[] = [];
  let bytes = 0;
  for await (const entry of zip.eachEntry()) {
    const item = checkEntry(entry);
    if (!item) continue;
    items.push(item);
    bytes += entry.uncompressedSize;
    if (items.length > LANDING_LIMITS.files || bytes > LANDING_LIMITS.bytes)
      throw new LandingFailure('LANDING_TOO_LARGE');
  }
  return items;
}

/** Unpacks it, and says which files could not keep their names. */
export async function unpackLanding(
  zipPath: string,
  destination: string
): Promise<Placed['renamed']> {
  const root = path.resolve(destination);
  let zip: ZipFile;
  try {
    zip = await openPromise(zipPath, {
      autoClose: false,
      lazyEntries: true,
      decodeStrings: false,
      validateEntrySizes: true
    });
  } catch {
    throw new LandingFailure('LANDING_UNREADABLE');
  }
  try {
    const items = await readItems(zip);
    const { places, renamed, names } = placeNames(items.map(item => item.segments));
    const written: { file: string; size: number }[] = [];
    await mkdir(root, { recursive: true });
    for (const [at, { entry }] of items.entries()) {
      const target = path.join(root, ...places[at]!);
      if (!target.startsWith(root + path.sep)) throw new LandingFailure('LANDING_UNSAFE_ARCHIVE');
      await mkdir(path.dirname(target), { recursive: true });
      // The size in the directory is checked while reading: a lying entry ends with an error.
      await pipeline(
        await zip.openReadStreamPromise(entry),
        createWriteStream(target, { mode: 0o644 })
      );
      written.push({ file: target, size: entry.uncompressedSize });
    }
    await tellNames(written, names);
    return renamed;
  } finally {
    zip.close();
  }
}

/** The files of a landing's folder, links and the computer's own litter left out. */
export async function listFolder(root: string): Promise<{ name: string; size: number }[]> {
  const found: { name: string; size: number }[] = [];
  let bytes = 0;
  const walk = async (folder: string, depth: number) => {
    if (depth > LANDING_LIMITS.depth) throw new LandingFailure('LANDING_TOO_LARGE');
    const entries = await readdir(path.join(root, folder), { withFileTypes: true });
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const name = folder ? `${folder}/${entry.name}` : entry.name;
      if (JUNK.test(name) || entry.name === '.git' || entry.name === 'node_modules') continue;
      if (entry.isDirectory()) {
        // A project of ours that lies inside is not a part of the landing.
        if (!entry.name.endsWith(PROJECT_SUFFIX)) await walk(name, depth + 1);
      } else if (entry.isFile()) {
        const { size } = await lstat(path.join(root, name));
        bytes += size;
        found.push({ name, size });
        if (found.length > LANDING_LIMITS.files || bytes > LANDING_LIMITS.bytes)
          throw new LandingFailure('LANDING_TOO_LARGE');
      }
    }
  };
  await walk('', 0);
  return found;
}

export const PROJECT_SUFFIX = '.soty-landing';

export async function copyLanding(
  root: string,
  files: readonly { name: string }[],
  destination: string
): Promise<void> {
  await mkdir(destination, { recursive: true });
  for (const { name } of files) {
    const target = path.join(destination, name);
    await mkdir(path.dirname(target), { recursive: true });
    await copyFile(path.join(root, name), target);
  }
}
