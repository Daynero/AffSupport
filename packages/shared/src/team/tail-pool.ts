// @ts-self-types="./tail-pool.d.ts"
import { isRecord } from './contract.js';

/**
 * Soty's shared pool of tail videos (086), operated from the admin page.
 *
 * The page turns a chosen file into the pool's light mezzanine itself (H.264, the longer side at
 * most 1080, no sound, `moov` before `mdat`, as `scripts/restitch-global-videos.mjs` does with
 * ffmpeg), uploads it in parts straight to R2 under `tail/v1/<id>`, and the `space-storage`
 * function proves the object before it registers it: it reads the head of what R2 stored and
 * `inspectTailMp4` must find a playable H.264 video there.
 */

const MIB = 1024 * 1024;
const GIB = 1024 * MIB;

export const TAIL_POOL_LIMITS = {
  /** A mezzanine larger than this is a wrong file, not a long one (an hour is ~0.5 GiB). */
  maxBytes: 8 * GIB,
  /** The head the server reads: `ftyp` and `moov` must both be in it. */
  headBytes: 16 * MIB,
  /** Part URLs signed per `/tail-pool/parts` call. */
  partUrlBatch: 64,
  maxNameLength: 200,
  /** A poster is a small JPEG data URL. */
  maxPosterLength: 96 * 1024,
  /** The longer side of the mezzanine, as the script's scale filter. */
  maxSide: 1080,
  maxFrameRate: 60,
  bitrate: 1_000_000,
  keyFrameIntervalSeconds: 4
} as const;

export const TAIL_POOL_KEY_PATTERN =
  /^tail\/v1\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
export const TAIL_POOL_POSTER_PATTERN = /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/u;

export const tailPoolKey = (id: string): string => {
  if (!UUID.test(id)) throw new TypeError('Invalid tail video id');
  return `tail/v1/${id}`;
};

/** Why a stored file is not a tail video. */
export const TAIL_MP4_PROBLEMS = [
  'NOT_MP4',
  'MOOV_NOT_FIRST',
  'TRUNCATED',
  'NO_VIDEO',
  'NOT_H264',
  'NO_DURATION'
] as const;
export type TailMp4Problem = (typeof TAIL_MP4_PROBLEMS)[number];

export interface TailMp4Facts {
  durationSeconds: number;
  width: number;
  height: number;
  frameRate: number | null;
  codec: 'avc1' | 'avc3';
}

export type TailMp4Inspection =
  { ok: true; facts: TailMp4Facts } | { ok: false; problem: TailMp4Problem };

interface Box {
  type: string;
  start: number;
  /** First byte after the header. */
  body: number;
  end: number;
}

function boxes(view: DataView, start: number, end: number, overrun = false): Box[] | null {
  const found: Box[] = [];
  for (let at = start; at < end;) {
    if (at + 8 > end) return null;
    let size = view.getUint32(at);
    const type = String.fromCharCode(
      view.getUint8(at + 4),
      view.getUint8(at + 5),
      view.getUint8(at + 6),
      view.getUint8(at + 7)
    );
    let header = 8;
    if (size === 1) {
      if (at + 16 > end) return null;
      const high = view.getUint32(at + 8);
      const low = view.getUint32(at + 12);
      size = high * 2 ** 32 + low;
      header = 16;
    } else if (size === 0) {
      size = end - at;
    }
    if (size < header || (!overrun && at + size > end)) return null;
    found.push({ type, start: at, body: at + header, end: at + size });
    at += size;
  }
  return found;
}

const child = (view: DataView, box: Box, type: string): Box | null =>
  (boxes(view, box.body, box.end) ?? []).find(entry => entry.type === type) ?? null;

/** mvhd/mdhd: version 0 has 32-bit times, version 1 64-bit. */
function timing(view: DataView, box: Box): { timescale: number; duration: number } | null {
  if (box.body + 4 > box.end) return null;
  const version = view.getUint8(box.body);
  const at = box.body + 4 + (version === 1 ? 16 : 8);
  if (at + (version === 1 ? 12 : 8) > box.end) return null;
  const timescale = view.getUint32(at);
  const duration =
    version === 1
      ? view.getUint32(at + 4) * 2 ** 32 + view.getUint32(at + 8)
      : view.getUint32(at + 4);
  return timescale > 0 ? { timescale, duration } : null;
}

/**
 * What the head of an MP4 says about it, read without decoding: a top-level `ftyp`, `moov` before
 * any `mdat` and wholly inside `bytes`, a video track (`hdlr` = `vide`) whose sample entry is
 * H.264 (`avc1`/`avc3`), a duration, a size, and the frame rate from the sample count.
 */
export function inspectTailMp4(bytes: Uint8Array): TailMp4Inspection {
  try {
    return inspect(bytes);
  } catch {
    // A length that points past the buffer: whatever this is, it is not a readable MP4.
    return { ok: false, problem: 'NOT_MP4' };
  }
}

function inspect(bytes: Uint8Array): TailMp4Inspection {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 16) return { ok: false, problem: 'NOT_MP4' };
  const top: Box[] = [];
  for (let at = 0; at < bytes.byteLength;) {
    const next = boxes(view, at, Math.min(bytes.byteLength, at + 16), true);
    // Only the header of the next box has to be here; its body may run past the head.
    if (!next?.length) break;
    const box = next[0]!;
    top.push(box);
    at = box.end;
    if (box.type === 'moov' || box.type === 'mdat') break;
  }
  if (top[0]?.type !== 'ftyp') return { ok: false, problem: 'NOT_MP4' };
  const moov = top.find(box => box.type === 'moov');
  if (!moov) {
    return top.some(box => box.type === 'mdat')
      ? { ok: false, problem: 'MOOV_NOT_FIRST' }
      : { ok: false, problem: 'TRUNCATED' };
  }
  if (moov.end > bytes.byteLength) return { ok: false, problem: 'TRUNCATED' };
  const inside = boxes(view, moov.body, moov.end);
  if (!inside) return { ok: false, problem: 'NOT_MP4' };
  const mvhd = inside.find(box => box.type === 'mvhd');
  const movie = mvhd ? timing(view, mvhd) : null;
  for (const trak of inside.filter(box => box.type === 'trak')) {
    const mdia = child(view, trak, 'mdia');
    const hdlr = mdia && child(view, mdia, 'hdlr');
    if (!mdia || !hdlr || hdlr.body + 12 > hdlr.end) continue;
    const handler = String.fromCharCode(
      ...Array.from(bytes.subarray(hdlr.body + 8, hdlr.body + 12))
    );
    if (handler !== 'vide') continue;
    const stbl = child(view, mdia, 'minf');
    const table = stbl && child(view, stbl, 'stbl');
    const stsd = table && child(view, table, 'stsd');
    if (!table || !stsd || stsd.body + 16 > stsd.end) return { ok: false, problem: 'NO_VIDEO' };
    const entry = boxes(view, stsd.body + 8, stsd.end)?.[0];
    if (!entry) return { ok: false, problem: 'NO_VIDEO' };
    if (entry.type !== 'avc1' && entry.type !== 'avc3') return { ok: false, problem: 'NOT_H264' };
    // VisualSampleEntry: 6 reserved + 2 index + 16 predefined/reserved, then width, height.
    if (entry.body + 28 > entry.end) return { ok: false, problem: 'NO_VIDEO' };
    const width = view.getUint16(entry.body + 24);
    const height = view.getUint16(entry.body + 26);
    const mdhd = child(view, mdia, 'mdhd');
    const media = mdhd ? timing(view, mdhd) : null;
    const seconds =
      media && media.duration > 0
        ? media.duration / media.timescale
        : movie && movie.duration > 0
          ? movie.duration / movie.timescale
          : 0;
    if (!(seconds > 0) || !Number.isFinite(seconds)) return { ok: false, problem: 'NO_DURATION' };
    if (!(width > 0) || !(height > 0)) return { ok: false, problem: 'NO_VIDEO' };
    const stsz = child(view, table, 'stsz');
    const samples = stsz && stsz.body + 12 <= stsz.end ? view.getUint32(stsz.body + 8) : 0;
    return {
      ok: true,
      facts: {
        durationSeconds: Math.round(seconds * 1000) / 1000,
        width,
        height,
        frameRate: samples > 0 ? Math.round((samples / seconds) * 1000) / 1000 : null,
        codec: entry.type
      }
    };
  }
  return { ok: false, problem: 'NO_VIDEO' };
}

// A copy, as the administrator's agent uploads it (19.12) -------------------------------------------

/** What `space-storage` proves of an uploaded copy before it hands it to anyone. */
export interface TailCopyMp4Facts {
  /** Every track of the file: a copy has one, its picture. */
  tracks: number;
  width: number;
  height: number;
  /** `stsz` sample count: the frames the copy holds. */
  frames: number;
  timescale: number;
  /** The one `stts` delta, or null when the frames are not evenly spaced. */
  frameDelta: number | null;
  /** A `ctts` box means reordered frames (B-frames): a copy is cut by stream copy and has none. */
  reordered: boolean;
  /** From `avcC`: 8 unless a High profile's extension says otherwise. */
  bitDepth: number;
  profileIndication: number;
}

export type TailCopyMp4Inspection =
  { ok: true; facts: TailCopyMp4Facts } | { ok: false; problem: TailMp4Problem };

export function inspectTailCopyMp4(bytes: Uint8Array): TailCopyMp4Inspection {
  const general = inspectTailMp4(bytes);
  if (!general.ok) return general;
  try {
    return inspectCopy(bytes);
  } catch {
    return { ok: false, problem: 'NOT_MP4' };
  }
}

function inspectCopy(bytes: Uint8Array): TailCopyMp4Inspection {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const top = boxes(view, 0, bytes.byteLength, true) ?? [];
  const moov = top.find(box => box.type === 'moov');
  const inside = moov ? boxes(view, moov.body, moov.end) : null;
  if (!inside) return { ok: false, problem: 'NOT_MP4' };
  const traks = inside.filter(box => box.type === 'trak');
  const trak = traks[0];
  const mdia = trak && child(view, trak, 'mdia');
  const minf = mdia && child(view, mdia, 'minf');
  const table = minf && child(view, minf, 'stbl');
  const stsd = table && child(view, table, 'stsd');
  const mdhd = mdia && child(view, mdia, 'mdhd');
  const media = mdhd ? timing(view, mdhd) : null;
  if (!table || !stsd || !media) return { ok: false, problem: 'NO_VIDEO' };
  const entry = boxes(view, stsd.body + 8, stsd.end)?.[0];
  if (!entry || (entry.type !== 'avc1' && entry.type !== 'avc3'))
    return { ok: false, problem: 'NOT_H264' };
  const width = view.getUint16(entry.body + 24);
  const height = view.getUint16(entry.body + 26);
  // VisualSampleEntry is 78 bytes before its child boxes (avcC among them).
  const avcC = (boxes(view, entry.body + 78, entry.end) ?? []).find(box => box.type === 'avcC');
  if (!avcC || avcC.body + 7 > avcC.end) return { ok: false, problem: 'NOT_H264' };
  const profileIndication = view.getUint8(avcC.body + 1);
  let bitDepth = 8;
  let at = avcC.body + 5;
  const sets = view.getUint8(at) & 0x1f;
  at += 1;
  for (let index = 0; index < sets; index += 1) at += 2 + view.getUint16(at);
  const pictureSets = view.getUint8(at);
  at += 1;
  for (let index = 0; index < pictureSets; index += 1) at += 2 + view.getUint16(at);
  // The High profiles' extension: chroma format, then the luma bit depth less eight.
  if ([100, 110, 122, 144].includes(profileIndication) && at + 2 <= avcC.end)
    bitDepth = 8 + (view.getUint8(at + 1) & 0x07);
  const stsz = child(view, table, 'stsz');
  const frames = stsz && stsz.body + 12 <= stsz.end ? view.getUint32(stsz.body + 8) : 0;
  const stts = child(view, table, 'stts');
  let frameDelta: number | null = null;
  if (stts && stts.body + 8 <= stts.end) {
    const runs = view.getUint32(stts.body + 4);
    if (runs === 1 && stts.body + 16 <= stts.end) frameDelta = view.getUint32(stts.body + 12);
    // ffmpeg writes the last frame as a run of its own when its duration differs; equal runs are even.
    if (runs === 2 && stts.body + 24 <= stts.end) {
      const first = view.getUint32(stts.body + 12);
      const last = view.getUint32(stts.body + 20);
      frameDelta = view.getUint32(stts.body + 16) === 1 && last <= first ? first : null;
    }
  }
  return {
    ok: true,
    facts: {
      tracks: traks.length,
      width,
      height,
      frames,
      timescale: media.timescale,
      frameDelta,
      reordered: child(view, table, 'ctts') !== null,
      bitDepth,
      profileIndication
    }
  };
}

// The admin page's view of the pool -------------------------------------------------------------

export interface TailPoolVideo {
  id: string;
  name: string | null;
  poster: string | null;
  durationSeconds: number;
  width: number | null;
  height: number | null;
  sizeBytes: number;
  issuedCount: number;
  addedAt: string;
}

const finite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);
const optionalNumber = (value: unknown): number | null => (finite(value) ? value : null);

export function parseTailPoolVideo(value: unknown): TailPoolVideo | null {
  if (!isRecord(value)) return null;
  const { id, name, poster, durationSeconds, sizeBytes, issuedCount, addedAt } = value;
  if (typeof id !== 'string' || !UUID.test(id)) return null;
  if (!finite(durationSeconds) || !finite(sizeBytes) || typeof addedAt !== 'string') return null;
  return {
    id,
    name: typeof name === 'string' ? name : null,
    poster: typeof poster === 'string' && TAIL_POOL_POSTER_PATTERN.test(poster) ? poster : null,
    durationSeconds,
    width: optionalNumber(value.width),
    height: optionalNumber(value.height),
    sizeBytes,
    issuedCount: finite(issuedCount) ? issuedCount : 0,
    addedAt
  };
}

/** A display name from a file name: no folders, no control characters, at most 200 characters. */
export function tailPoolName(fileName: string): string {
  const base = fileName.split(/[\\/]/u).pop() ?? '';
  // Control characters (U+0000–U+001F, U+007F) out, by code, not by a pattern.
  const clean = Array.from(base, char => {
    const code = char.codePointAt(0)!;
    return code < 32 || code === 127 ? ' ' : char;
  })
    .join('')
    .replace(/\s+/gu, ' ')
    .trim();
  return clean.slice(0, TAIL_POOL_LIMITS.maxNameLength) || 'video';
}
