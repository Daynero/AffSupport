import {
  applyMediaMetadataPatchesToWindow,
  detectMediaMetadataFormat,
  isMetadataBearingFileName,
  planIsoBmffMetadataPatchesRemote,
  stripMediaMetadata,
  type MediaMetadataPatch
} from '../media-metadata.js';

/**
 * A public link gives the file the way «Download» does (073): pictures and sound, and nothing
 * about where, when or with what they were made. The object in the space is never touched.
 *
 * Looking for the metadata costs more than the files host may spend on a request (10 ms of CPU on
 * Workers Free, December 2026), so `space-storage-sweeper` does it once per stored object and
 * keeps a clean copy next to it, only of files that have something to remove. The files host
 * reads the verdict and gives one object as it is.
 *
 * A picture or a video that cannot be cleaned is refused, never passed on as it is.
 */

/**
 * What the bytes of an object are. The name has no say here, because one object may be several
 * files: `foreign` and `unknown` are settled by `isShareRefused` with the name of the asked one.
 */
export type ShareVerdict =
  /** Nothing to remove: the object itself is given. */
  | 'as_is'
  /** Had metadata: the clean copy is given. */
  | 'copy'
  /** A picture or a video whose metadata cannot be removed here. */
  | 'refused'
  /** A container only FFmpeg cleans; sound in it is given as «Download» gives it. */
  | 'foreign'
  /** None of the kinds that carry such data, as far as the bytes say. */
  | 'unknown';
export const SHARE_VERDICTS: readonly ShareVerdict[] = [
  'as_is',
  'copy',
  'refused',
  'foreign',
  'unknown'
];

export type SharePlan =
  | { verdict: Exclude<ShareVerdict, 'copy'> }
  /** The whole clean file (JPEG, PNG, WebP, GIF). */
  | { verdict: 'copy'; bytes: Uint8Array }
  /** Same size and offsets, some bytes overwritten (MP4, MOV, HEIC). */
  | { verdict: 'copy'; patches: MediaMetadataPatch[] };

const KiB = 1024;
const MiB = 1024 * KiB;
/** A picture is held whole, twice, while it is cleaned. */
export const SHARE_MAX_IMAGE_BYTES = 32 * MiB;
/** All headers of one video read while planning; an hour of 60 fps needs about 4 MB. */
const MAX_HEADER_BYTES = 32 * MiB;
/** A fragmented video takes a read per fragment: 400 are a quarter of an hour at 2 s each. */
const MAX_PLANNING_READS = 400;
const HEAD_BYTES = 64 * KiB;
/** Stretches to compare that are closer than this are one read. */
const JOIN_BYTES = 256 * KiB;
const WINDOW_BYTES = 4 * MiB;
/** Reads spent on showing that a video is clean already; past them it is copied anyway. */
const MAX_COMPARED_WINDOWS = 40;

/** Extensions «Download» sends to Soty on the computer, because only FFmpeg can clean them. */
const NEEDS_FFMPEG =
  /\.(?:mkv|webm|avi|flv|wmv|asf|mpe?g|ts|m2ts|mts|ogv|tiff?|dng|cr2|nef|nrw|arw|srw|pef|orf|rw2|raf)$/iu;
const CLEANED_IN_MEMORY = /\.(?:jpe?g|jfif|a?png|webp|gif)$/iu;

/** Why a file has no public address, asked before the press: its kind, or its size. */
export function shareLinkRefusal(
  fileName: string,
  sizeBytes: number | null | undefined
): 'format' | 'size' | null {
  if (NEEDS_FFMPEG.test(fileName)) return 'format';
  if (CLEANED_IN_MEMORY.test(fileName) && (sizeBytes ?? 0) > SHARE_MAX_IMAGE_BYTES) return 'size';
  return null;
}

/** Sound in the containers of video: «Download» gives it as it is. */
const FOREIGN_SOUND = /\.(?:wma|mka|weba)$/iu;
/** Pictures that hold no such data, or that «Download» gives as they are. */
const PLAIN_IMAGE = /^image\/(?:svg|bmp|x-ms-bmp|x-icon|vnd\.microsoft\.icon|vnd\.adobe)/u;

/** Whether a file with this verdict must not be given under this name and type. */
export function isShareRefused(
  verdict: ShareVerdict,
  fileName: string,
  contentType: string
): boolean {
  if (verdict === 'as_is' || verdict === 'copy') return false;
  if (verdict === 'refused') return true;
  const type = contentType.trim().toLowerCase();
  if (verdict === 'foreign' && !FOREIGN_SOUND.test(fileName) && !type.startsWith('audio/'))
    return true;
  return (
    isMetadataBearingFileName(fileName) ||
    type.startsWith('video/') ||
    (type.startsWith('image/') && !PLAIN_IMAGE.test(type))
  );
}

/** TIFF and the camera originals built on it (DNG, CR2, NEF, ARW, ORF, RW2) and Fujifilm's RAF. */
const TIFF_LIKE = ['II*\0', 'II+\0', 'MM\0*', 'MM\0+', 'IIRO', 'IIRS', 'IIU\0', 'FUJI'];

/** What the first bytes say about a file nothing here can clean. WebM and MKV, AVI, WMV, FLV. */
function uncleanable(head: Uint8Array): SharePlan {
  const latin = String.fromCharCode(...head.subarray(0, 12));
  if (TIFF_LIKE.includes(latin.slice(0, 4))) return { verdict: 'refused' };
  return latin.startsWith('\x1a\x45\xdf\xa3') ||
    (latin.startsWith('RIFF') && latin.startsWith('AVI ', 8)) ||
    latin.startsWith('\x30\x26\xb2\x75\x8e\x66\xcf\x11') ||
    latin.startsWith('FLV\x01')
    ? { verdict: 'foreign' }
    : { verdict: 'unknown' };
}

class TooMuchToRead extends Error {}

/** Reads exactly these bytes of the object, or throws. */
export type ShareRead = (offset: number, length: number) => Promise<Uint8Array>;

/** Reads what it takes to know how this object is given. Throws only when `read` does. */
export async function planShare(read: ShareRead, size: number): Promise<SharePlan> {
  if (size === 0) return { verdict: 'as_is' };
  const head = await read(0, Math.min(HEAD_BYTES, size));
  const format = detectMediaMetadataFormat(head);
  if (format === 'unknown') return uncleanable(head);

  if (format === 'isobmff' || format === 'heif') {
    let reads = 0;
    let total = 0;
    try {
      const plan = await planIsoBmffMetadataPatchesRemote(
        size,
        async (offset, length) => {
          if (offset + length <= head.length) return head.subarray(offset, offset + length);
          reads += 1;
          total += length;
          if (reads > MAX_PLANNING_READS || total > MAX_HEADER_BYTES) throw new TooMuchToRead();
          return read(offset, length);
        },
        MAX_PLANNING_READS
      );
      if (plan.supported)
        return (await changesAnything(read, plan.patches))
          ? { verdict: 'copy', patches: plan.patches }
          : { verdict: 'as_is' };
    } catch (error) {
      if (!(error instanceof TooMuchToRead)) throw error;
      return { verdict: 'refused' };
    }
    // A text that happens to begin like a box («The wide…») is no video; `ftyp` is no accident.
    return String.fromCharCode(...head.subarray(4, 8)) === 'ftyp'
      ? { verdict: 'refused' }
      : uncleanable(head);
  }

  if (size > SHARE_MAX_IMAGE_BYTES) return { verdict: 'refused' };
  const result = stripMediaMetadata(size === head.length ? head : await read(0, size));
  if (!result.supported) return { verdict: 'refused' };
  return result.changed ? { verdict: 'copy', bytes: result.bytes } : { verdict: 'as_is' };
}

/**
 * A plan names every place where metadata may stand, also in a file that was cleaned before. The
 * first byte that would change ends the search.
 */
async function changesAnything(
  read: ShareRead,
  patches: readonly MediaMetadataPatch[]
): Promise<boolean> {
  const places: { from: number; to: number }[] = [];
  for (const patch of [...patches].sort((a, b) => a.offset - b.offset)) {
    const last = places.at(-1);
    const to = patch.offset + patch.length;
    if (last && patch.offset - last.to <= JOIN_BYTES) last.to = Math.max(last.to, to);
    else places.push({ from: patch.offset, to });
  }
  let windows = 0;
  for (const place of places)
    for (let from = place.from; from < place.to; from += WINDOW_BYTES) {
      if (windows >= MAX_COMPARED_WINDOWS) return true;
      windows += 1;
      const before = await read(from, Math.min(WINDOW_BYTES, place.to - from));
      const after = applyMediaMetadataPatchesToWindow(before, from, patches);
      for (let n = 0; n < before.length; n += 1) if (after[n] !== before[n]) return true;
    }
  return false;
}
