import {
  applyMediaMetadataPatchesToWindow,
  detectMediaMetadataFormat,
  isMetadataBearingFileName,
  mediaMetadataPatchesInWindow,
  planImageMetadataPieces,
  planIsoBmffMetadataPatchesRemote,
  type MediaMetadataPatch,
  type MediaMetadataPiece
} from '../media-metadata.js';
import type { SpaceReadBucket } from './space-read.js';

/**
 * A public link gives the file the way «Download» does (073): pictures and sound, and nothing
 * about where, when or with what they were made. The object in the space is never touched — the
 * bytes are cleaned on their way out, so links given long ago are clean too.
 *
 * The files host is a Worker with 128 MB of memory, 10 ms of CPU and 1000 reads of R2 per request
 * (Workers Free, December 2026), so nothing here passes a whole video through JavaScript. The headers are read once into a plan;
 * the stretches the plan leaves alone go from R2 to the reader natively, and only the stretches
 * it changes are touched.
 *
 * A picture or a video that cannot be cleaned is refused, never passed on as it is.
 */

export type SharePlan =
  /** Not a picture or a video: given as it is, like «Download» does. */
  | { kind: 'original' }
  /** A picture or a video whose metadata cannot be removed here. */
  | { kind: 'refused' }
  /** Same size and offsets, some bytes overwritten (MP4, MOV, HEIC). */
  | { kind: 'patches'; size: number; patches: MediaMetadataPatch[] }
  /** Rebuilt from stretches of the original (JPEG, PNG, WebP, GIF). */
  | { kind: 'pieces'; size: number; pieces: MediaMetadataPiece[] };

const KiB = 1024;
const MiB = 1024 * KiB;
/** A picture is read whole to be planned; the Worker has 128 MB for everything it is doing. */
export const SHARE_MAX_IMAGE_BYTES = 32 * MiB;
/** All headers of one video read while planning; an hour of 60 fps needs about 4 MB. */
const MAX_HEADER_BYTES = 32 * MiB;
/** A fragmented video takes a read per fragment: 400 are a quarter of an hour at 2 s each. */
const MAX_PLANNING_READS = 400;
const HEAD_BYTES = 64 * KiB;
/** Changed stretches closer than this are one read. */
const JOIN_BYTES = 256 * KiB;
/**
 * Separate changed stretches of one answer; each costs up to two reads. An iPhone writes a record
 * twice a second all over the video, and joining those would pass the whole of it through here.
 */
const MAX_STRETCHES = 200;
/** Pieces of a rebuilt picture; the small ones travel inside the plan. */
const MAX_PIECES = 16;
const WINDOW_BYTES = 4 * MiB;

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

/** TIFF and the camera originals built on it (DNG, CR2, NEF, ARW, ORF, RW2) and Fujifilm's RAF. */
const TIFF_LIKE = ['II*\0', 'II+\0', 'MM\0*', 'MM\0+', 'IIRO', 'IIRS', 'IIU\0', 'FUJI'];
const isTiffLike = (head: Uint8Array): boolean =>
  TIFF_LIKE.includes(String.fromCharCode(...head.subarray(0, 4)));

/** Containers only FFmpeg can clean, under whatever name: WebM and MKV, AVI, WMV, FLV. */
const isForeignVideo = (head: Uint8Array): boolean => {
  const latin = String.fromCharCode(...head.subarray(0, 12));
  return (
    latin.startsWith('\x1a\x45\xdf\xa3') ||
    (latin.startsWith('RIFF') && latin.startsWith('AVI ', 8)) ||
    latin.startsWith('\x30\x26\xb2\x75\x8e\x66\xcf\x11') ||
    latin.startsWith('FLV\x01')
  );
};

/** Pictures that hold no such data, or that «Download» gives as they are. */
const PLAIN_IMAGE = /^image\/(?:svg|bmp|x-ms-bmp|x-icon|vnd\.microsoft\.icon|vnd\.adobe)/u;
const isMedia = (fileName: string, contentType: string): boolean => {
  const type = contentType.trim().toLowerCase();
  return (
    isMetadataBearingFileName(fileName) ||
    type.startsWith('video/') ||
    (type.startsWith('image/') && !PLAIN_IMAGE.test(type))
  );
};

class TooMuchToRead extends Error {}

async function readRange(
  bucket: SpaceReadBucket,
  key: string,
  offset: number,
  length: number
): Promise<Uint8Array> {
  const part = await bucket.get(key, { range: { offset, length } });
  if (!part) throw new Error('Object vanished');
  const bytes = new Uint8Array(await new Response(part.body).arrayBuffer());
  if (bytes.length !== length) throw new Error('Short read');
  return bytes;
}

/** Reads what it takes to know how this object is given. Throws only when R2 does. */
export async function planShare(
  bucket: SpaceReadBucket,
  object: { key: string; size: number; fileName: string; contentType: string }
): Promise<SharePlan> {
  const { key, size } = object;
  if (size === 0) return { kind: 'original' };
  const head = await readRange(bucket, key, 0, Math.min(HEAD_BYTES, size));
  const format = detectMediaMetadataFormat(head);
  const unclean = (): SharePlan =>
    isTiffLike(head) || isForeignVideo(head) || isMedia(object.fileName, object.contentType)
      ? { kind: 'refused' }
      : { kind: 'original' };
  if (format === 'unknown') return unclean();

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
          return readRange(bucket, key, offset, length);
        },
        MAX_PLANNING_READS
      );
      if (plan.supported) return { kind: 'patches', size, patches: plan.patches };
    } catch (error) {
      if (!(error instanceof TooMuchToRead)) throw error;
      return { kind: 'refused' };
    }
    // A text that happens to begin like a box («The wide…») is no video; `ftyp` is no accident.
    return String.fromCharCode(...head.subarray(4, 8)) === 'ftyp' ? { kind: 'refused' } : unclean();
  }

  if (size > SHARE_MAX_IMAGE_BYTES) return { kind: 'refused' };
  const image = size === head.length ? head : await readRange(bucket, key, 0, size);
  const plan = planImageMetadataPieces(image);
  return plan
    ? { kind: 'pieces', size: plan.size, pieces: inlineSmallPieces(image, plan.pieces) }
    : { kind: 'refused' };
}

/** Header stretches travel inside the plan; only the picture itself is worth a read of its own. */
function inlineSmallPieces(
  image: Uint8Array,
  pieces: readonly MediaMetadataPiece[]
): MediaMetadataPiece[] {
  for (let small = HEAD_BYTES; ; small *= 4) {
    const out: MediaMetadataPiece[] = [];
    let pending: Uint8Array[] = [];
    const flush = () => {
      if (pending.length === 0) return;
      const data = new Uint8Array(pending.reduce((sum, part) => sum + part.length, 0));
      let at = 0;
      for (const part of pending) {
        data.set(part, at);
        at += part.length;
      }
      out.push({ data });
      pending = [];
    };
    for (const piece of pieces) {
      if ('data' in piece) pending.push(piece.data);
      else if (piece.length < small)
        pending.push(image.subarray(piece.from, piece.from + piece.length));
      else {
        flush();
        out.push(piece);
      }
    }
    flush();
    if (out.length <= MAX_PIECES) return out;
  }
}

/** Plans of the objects read lately. An object's key never gets other bytes, and the etag proves it. */
export function createSharePlanCache(maxBytes = 8 * MiB, maxEntries = 200) {
  const entries = new Map<string, { plan: SharePlan; cost: number }>();
  let held = 0;
  const drop = (id: string) => {
    held -= entries.get(id)?.cost ?? 0;
    entries.delete(id);
  };
  return {
    get(id: string): SharePlan | undefined {
      const entry = entries.get(id);
      if (!entry) return undefined;
      entries.delete(id);
      entries.set(id, entry);
      return entry.plan;
    },
    set(id: string, plan: SharePlan): void {
      let cost = 100;
      if (plan.kind === 'patches')
        for (const patch of plan.patches) cost += 100 + (patch.data?.length ?? 0);
      if (plan.kind === 'pieces')
        for (const piece of plan.pieces) cost += 100 + ('data' in piece ? piece.data.length : 0);
      drop(id);
      if (cost > maxBytes) return;
      while (entries.size > 0 && (held + cost > maxBytes || entries.size >= maxEntries))
        drop(entries.keys().next().value!);
      entries.set(id, { plan, cost });
      held += cost;
    }
  };
}
export type SharePlanCache = ReturnType<typeof createSharePlanCache>;

/** One stretch of the answer: new bytes, or a read of the object with what to change in it. */
type Stretch =
  { data: Uint8Array } | { from: number; length: number; patches: MediaMetadataPatch[] };

/** The stretches that make up `[offset, offset + length)` of the cleaned file. */
export function shareStretches(
  plan: Extract<SharePlan, { kind: 'patches' | 'pieces' }>,
  offset: number,
  length: number
): Stretch[] {
  const end = offset + length;
  const out: Stretch[] = [];
  if (plan.kind === 'pieces') {
    let at = 0;
    for (const piece of plan.pieces) {
      const size = 'data' in piece ? piece.data.length : piece.length;
      const from = Math.max(offset, at) - at;
      const to = Math.min(end, at + size) - at;
      if (from < to)
        out.push(
          'data' in piece
            ? { data: piece.data.subarray(from, to) }
            : { from: piece.from + from, length: to - from, patches: [] }
        );
      at += size;
    }
    return out;
  }
  const patches = mediaMetadataPatchesInWindow(offset, end, plan.patches);
  const sorted = [...patches].sort((a, b) => a.offset - b.offset);
  let changed: { from: number; to: number }[];
  for (let join = JOIN_BYTES; ; join *= 4) {
    changed = [];
    for (const patch of sorted) {
      const last = changed.at(-1);
      const to = patch.offset + patch.length;
      if (last && patch.offset - last.to <= join) last.to = Math.max(last.to, to);
      else changed.push({ from: patch.offset, to });
    }
    if (changed.length <= MAX_STRETCHES) break;
  }
  let at = offset;
  for (const { from, to } of changed) {
    if (at < from) out.push({ from: at, length: from - at, patches: [] });
    out.push({ from, length: to - from, patches: mediaMetadataPatchesInWindow(from, to, patches) });
    at = to;
  }
  if (at < end) out.push({ from: at, length: end - at, patches: [] });
  return out;
}

/** The Workers reader that waits for a full buffer; elsewhere chunks come as they come. */
interface FullReader {
  readAtLeast?(
    bytes: number,
    view: Uint8Array
  ): Promise<{ done: boolean; value?: Uint8Array | undefined }>;
}

async function* windowsOf(body: ReadableStream<Uint8Array>): AsyncGenerator<Uint8Array> {
  let reader: (ReadableStreamBYOBReader & FullReader) | null = null;
  try {
    reader = body.getReader({ mode: 'byob' });
  } catch {
    // Not a byte stream (S3 on beta, a test's double).
  }
  if (reader?.readAtLeast) {
    for (;;) {
      const { done, value } = await reader.readAtLeast(WINDOW_BYTES, new Uint8Array(WINDOW_BYTES));
      if (done || !value) return;
      yield value;
    }
  }
  reader?.releaseLock();
  const plain = body.getReader();
  for (;;) {
    const { done, value } = await plain.read();
    if (done) return;
    yield value;
  }
}

/**
 * The answer's body. The first read is made before this resolves, so an object that is gone is
 * still answered with a status; a failure after that breaks the transfer instead of ending it
 * as if the file were whole.
 */
export async function shareBody(
  bucket: SpaceReadBucket,
  key: string,
  stretches: readonly Stretch[],
  length: number
): Promise<ReadableStream<Uint8Array> | Uint8Array<ArrayBuffer>> {
  const open = async (stretch: Stretch) => {
    if ('data' in stretch) return null;
    const part = await bucket.get(key, {
      range: { offset: stretch.from, length: stretch.length }
    });
    if (!part) throw new Error('Object vanished');
    return part.body;
  };
  const [only] = stretches;
  if (!only) return new Uint8Array(0);
  const first = await open(only);
  if (stretches.length === 1) {
    if ('data' in only) return new Uint8Array(only.data);
    if (first && only.patches.length === 0) return first;
  }
  // On Workers a stream of a stated length is what carries Content-Length to the browser.
  const Fixed = (
    globalThis as {
      FixedLengthStream?: new (length: number) => TransformStream<Uint8Array, Uint8Array>;
    }
  ).FixedLengthStream;
  const { readable, writable } = Fixed
    ? new Fixed(length)
    : new TransformStream<Uint8Array, Uint8Array>();
  const pump = async () => {
    for (const [index, stretch] of stretches.entries()) {
      const body = index === 0 ? first : await open(stretch);
      if (body && !('data' in stretch) && stretch.patches.length === 0) {
        await body.pipeTo(writable, { preventClose: true });
        continue;
      }
      const writer = writable.getWriter();
      try {
        if ('data' in stretch) await writer.write(stretch.data);
        else {
          let at = stretch.from;
          for await (const bytes of windowsOf(body!)) {
            await writer.write(applyMediaMetadataPatchesToWindow(bytes, at, stretch.patches));
            at += bytes.length;
          }
          if (at !== stretch.from + stretch.length) throw new Error('Short read');
        }
      } finally {
        writer.releaseLock();
      }
    }
    await writable.close();
  };
  pump().catch(error => writable.abort(error).catch(() => undefined));
  return readable;
}
