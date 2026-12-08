/**
 * A re-stitched result laid out with the body's bytes first.
 *
 * Every variation of one video is the same body between different screens, and the body is
 * most of the file: 40 of the 56 MiB of the measured one. As the muxer writes it, that body
 * lies behind an index whose length differs from one variation to the next, so no 16 MiB
 * part of two variations holds the same bytes and each is uploaded whole.
 *
 * Here the same samples are written in another order:
 *
 *   ftyp · mdat (the body's samples) · mdat (the screens' samples) · moov
 *
 * The first box and everything in the second depend on the body alone, so the leading parts
 * of every variation of a video are equal byte for byte, and the storage can copy them from
 * a variation it already holds instead of receiving them again.
 *
 * Nothing about the media changes. Every sample keeps its bytes, its size, its timestamps and
 * its place in its track; two tables of the index are rewritten — where each chunk lies
 * (`stco`/`co64`) and how many samples it holds (`stsc`) — and the index moves to the end of
 * the file. The result is checked before it is handed over: the samples of every track are
 * read back through the new tables and must hash to what the joined file's did.
 *
 * Anything this does not recognise is refused, and the caller keeps the joined file.
 *
 * ## Repeats stored once
 *
 * The same rewriting of the two tables can do a second thing, on its own or together with the
 * first. A screen held for most of an hour is one picture: in the measured result 21 of its
 * key frames are the same 250 KB byte for byte, and its 188 000 other frames are 23 different
 * strings of 43 bytes in a cycle of 32 — 13.4 of the file's 55 MiB are bytes it already holds
 * elsewhere in the same track. A sample table says where each sample lies, and nothing says
 * two samples may not lie at the same place. So a run of samples that repeats a run already
 * in the file is not written again: its chunk points at the bytes that are there.
 *
 * Every sample is still in its track, with its size, its timestamps and its key-frame mark;
 * a reader that follows the tables reads exactly the packets the joined file gave it, which
 * is what the check at the end proves. What changes is that the file is shorter, and that
 * its samples can no longer be read front to back without seeking.
 *
 * On its own this keeps the index in front, where the join put it:
 *
 *   ftyp · moov · mdat (the samples, each run of repeats once)
 */

import { createHash } from 'node:crypto';
import { open, rm, stat, type FileHandle } from 'node:fs/promises';

/** A chunk is closed at this size, as the muxer that wrote the joined file closes its own. */
const CHUNK_BYTES = 1024 * 1024;
/**
 * A run of samples is read from an earlier copy of itself only when it is at least this long.
 * Each such run is a chunk of its own, and a chunk costs an entry in the index; below this a
 * run is written again, which also lengthens what later runs can be read from.
 */
const SHARED_RUN_BYTES = 4096;
/** Places a run is looked for: the first few where a sample with the same bytes is stored. */
const SHARED_RUN_PLACES = 8;
/** An index larger than this is not read into memory; such a result is left as it is. */
const MAX_INDEX_BYTES = 256 * 1024 * 1024;
const COPY_BUFFER_BYTES = 4 * 1024 * 1024;
const UINT32_MAX = 0xffff_ffff;

/** Boxes that only hold other boxes, on the way down to a track's sample tables. */
const CONTAINERS = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl']);

export type BodyFirstRefusal =
  /** The file is not `ftyp`, one `moov` and one `mdat` (with padding at most). */
  | 'layout'
  /** The index could not be read, or uses a form this does not rewrite. */
  | 'index'
  /** Not one picture track with at most one sound track. */
  | 'tracks'
  /** The parts do not add up to the joined file, so the body cannot be told from the rest. */
  | 'sample_count'
  /** The body is too small for a whole part to be made of it, or too little repeats. */
  | 'small'
  /** Four gigabytes or more: the index of such a file is written in a form not handled here. */
  | 'large'
  /** The rearranged file did not read back as the joined one. */
  | 'check'
  | 'cancelled'
  | 'io';

export type BodyFirstResult =
  | {
      ok: true;
      /** The length of the leading bytes that depend on the body alone. */
      leadingBytes: number;
      bodyBytes: number;
      sizeBytes: number;
      /** Bytes of repeated runs that were not written again; zero when that was not asked. */
      sharedBytes: number;
    }
  | { ok: false; reason: BodyFirstRefusal };

export interface BodyFirstOptions {
  /** The joined result. Only read. */
  joined: string;
  /** Where the rearranged file is written. It exists afterwards only when the answer is ok. */
  output: string;
  /** The files the result was joined from, in order. */
  segments: readonly string[];
  /** Which of `segments` is the body. */
  bodyIndex: number;
  /** Below this many leading bytes there is nothing to gain, and the joined file is kept. */
  minLeadingBytes: number;
  /** Also store each repeated run of the screens' samples once. */
  shareRepeats?: boolean;
  /**
   * Keep the index in front and begin the body at exactly this byte of the file, the gap after
   * the index filled with a `free` box:
   *
   *   ftyp · moov · free · mdat (the body's samples) · mdat (the screens' samples)
   *
   * The file keeps the shape a muxer gives it, index first. The body's bytes lie at the same
   * place in every variation whose index fits before that byte, so every whole part inside
   * the body is equal from one variation to the next — all of them but the first part, which
   * holds the index. `minLeadingBytes` is then read as the size of a part: with no whole part
   * inside the body there is nothing to gain, and the file is refused as `small`.
   */
  bodyAtBytes?: number;
  signal?: AbortSignal;
}

export interface SharedRepeatsOptions {
  /** The joined result. Only read. */
  joined: string;
  /** Where the shorter file is written. It exists afterwards only when the answer is ok. */
  output: string;
  /** Saving less than this is not worth a file of an unusual shape; the joined one is kept. */
  minSharedBytes: number;
  signal?: AbortSignal;
}

interface RearrangeOptions {
  joined: string;
  output: string;
  /** The body's samples first and the index last; absent, the index stays in front. */
  body: {
    segments: readonly string[];
    bodyIndex: number;
    minLeadingBytes: number;
    bodyAtBytes?: number;
  } | null;
  /** Repeated runs once; refused when it saves less than this. */
  share: { minSharedBytes: number } | null;
  signal?: AbortSignal;
}

interface Box {
  type: string;
  start: number;
  size: number;
  header: number;
}

interface Track {
  handler: string;
  timescale: number;
  sizes: Uint32Array;
  /** Where every sample lies in the file. */
  offsets: Float64Array;
  /** When every sample is decoded, in the track's own units. */
  decodeTimes: Float64Array;
  /** The sample description every sample is read with. */
  descriptions: Uint32Array;
  /** The two tables that are rewritten, as boxes of the index. */
  chunkSamples: Box;
  chunkOffsets: Box;
}

class Refused extends Error {
  constructor(readonly reason: BodyFirstRefusal) {
    super(reason);
  }
}

function refuse(reason: BodyFirstRefusal): never {
  throw new Refused(reason);
}

async function readExactly(handle: FileHandle, at: number, length: number): Promise<Buffer> {
  const bytes = Buffer.allocUnsafe(length);
  let read = 0;
  while (read < length) {
    const { bytesRead } = await handle.read(bytes, read, length - read, at + read);
    if (bytesRead === 0) refuse('io');
    read += bytesRead;
  }
  return bytes;
}

/** The boxes of the file itself, by their headers alone. */
async function topBoxes(handle: FileHandle, fileSize: number): Promise<Box[]> {
  const boxes: Box[] = [];
  for (let at = 0; at < fileSize;) {
    if (fileSize - at < 8) refuse('layout');
    const head = await readExactly(handle, at, Math.min(16, fileSize - at));
    let size = head.readUInt32BE(0);
    let header = 8;
    if (size === 1) {
      if (head.length < 16) refuse('layout');
      const wide = head.readBigUInt64BE(8);
      if (wide > BigInt(Number.MAX_SAFE_INTEGER)) refuse('layout');
      size = Number(wide);
      header = 16;
    } else if (size === 0) size = fileSize - at;
    if (size < header || at + size > fileSize) refuse('layout');
    boxes.push({ type: head.toString('latin1', 4, 8), start: at, size, header });
    at += size;
  }
  return boxes;
}

/** The boxes inside one box of the index. Only the short header form is written there. */
function childBoxes(index: Buffer, start: number, end: number): Box[] {
  const boxes: Box[] = [];
  for (let at = start; at < end;) {
    if (end - at < 8) refuse('index');
    const size = index.readUInt32BE(at);
    if (size < 8 || at + size > end) refuse('index');
    boxes.push({ type: index.toString('latin1', at + 4, at + 8), start: at, size, header: 8 });
    at += size;
  }
  return boxes;
}

function only(boxes: readonly Box[], type: string): Box {
  const found = boxes.filter(box => box.type === type);
  if (found.length !== 1) refuse('index');
  return found[0]!;
}

/** A full box's entry count, checked against the room the box has for entries of that size. */
function entryCount(index: Buffer, box: Box, countAt: number, entryBytes: number): number {
  if (box.size < countAt + 4) refuse('index');
  const count = index.readUInt32BE(box.start + countAt);
  if (box.size < countAt + 4 + count * entryBytes) refuse('index');
  return count;
}

function readTrack(index: Buffer, trak: Box): Track {
  const media = only(childBoxes(index, trak.start + 8, trak.start + trak.size), 'mdia');
  const inMedia = childBoxes(index, media.start + 8, media.start + media.size);
  const header = only(inMedia, 'mdhd');
  const version = index[header.start + 8];
  const timescaleAt = header.start + (version === 1 ? 28 : 20);
  if (header.size < (version === 1 ? 32 : 24)) refuse('index');
  const timescale = index.readUInt32BE(timescaleAt);
  const handlerBox = only(inMedia, 'hdlr');
  if (handlerBox.size < 20) refuse('index');
  const handler = index.toString('latin1', handlerBox.start + 16, handlerBox.start + 20);
  const information = only(inMedia, 'minf');
  const table = only(
    childBoxes(index, information.start + 8, information.start + information.size),
    'stbl'
  );
  const inTable = childBoxes(index, table.start + 8, table.start + table.size);

  // Sizes. `stz2`, the compact form, is not something FFmpeg writes.
  const sizeBox = only(inTable, 'stsz');
  if (sizeBox.size < 20) refuse('index');
  const fixedSize = index.readUInt32BE(sizeBox.start + 12);
  const samples = index.readUInt32BE(sizeBox.start + 16);
  const sizes = new Uint32Array(samples);
  if (fixedSize !== 0) sizes.fill(fixedSize);
  else {
    if (sizeBox.size < 20 + samples * 4) refuse('index');
    for (let n = 0; n < samples; n += 1) sizes[n] = index.readUInt32BE(sizeBox.start + 20 + n * 4);
  }

  // Decode times, from the run-length table of sample durations.
  const timeBox = only(inTable, 'stts');
  const timeRuns = entryCount(index, timeBox, 12, 8);
  const decodeTimes = new Float64Array(samples);
  let sample = 0;
  let time = 0;
  for (let run = 0; run < timeRuns; run += 1) {
    const count = index.readUInt32BE(timeBox.start + 16 + run * 8);
    const delta = index.readUInt32BE(timeBox.start + 20 + run * 8);
    if (sample + count > samples) refuse('index');
    for (let n = 0; n < count; n += 1) {
      decodeTimes[sample] = time;
      sample += 1;
      time += delta;
    }
  }
  if (sample !== samples) refuse('index');

  // Where the chunks lie, and how many samples each holds.
  // (`co64`, the 64-bit form of the second, belongs to files this refuses for their size.)
  const chunkSamples = only(inTable, 'stsc');
  const runs = entryCount(index, chunkSamples, 12, 12);
  const chunkOffsets = only(inTable, 'stco');
  const chunks = entryCount(index, chunkOffsets, 12, 4);
  const offsets = new Float64Array(samples);
  const descriptions = new Uint32Array(samples);
  sample = 0;
  let run = -1;
  let perChunk = 0;
  let description = 0;
  for (let chunk = 0; chunk < chunks; chunk += 1) {
    // A run of the table applies from its first chunk (counted from one) until the next run's.
    while (
      run + 1 < runs &&
      index.readUInt32BE(chunkSamples.start + 16 + (run + 1) * 12) - 1 <= chunk
    ) {
      run += 1;
      perChunk = index.readUInt32BE(chunkSamples.start + 20 + run * 12);
      description = index.readUInt32BE(chunkSamples.start + 24 + run * 12);
    }
    if (run < 0 || sample + perChunk > samples) refuse('index');
    let at = index.readUInt32BE(chunkOffsets.start + 16 + chunk * 4);
    for (let n = 0; n < perChunk; n += 1) {
      offsets[sample] = at;
      descriptions[sample] = description;
      at += sizes[sample]!;
      sample += 1;
    }
  }
  if (sample !== samples) refuse('index');
  return {
    handler,
    timescale,
    sizes,
    offsets,
    decodeTimes,
    descriptions,
    chunkSamples,
    chunkOffsets
  };
}

interface ReadIndex {
  boxes: Box[];
  moov: Box;
  /** The whole `moov` box; the tables' positions are positions in it. */
  index: Buffer;
  tracks: Track[];
}

async function readIndex(handle: FileHandle, fileSize: number): Promise<ReadIndex> {
  const boxes = await topBoxes(handle, fileSize);
  const moovs = boxes.filter(box => box.type === 'moov');
  if (moovs.length !== 1) refuse('layout');
  const moov = moovs[0]!;
  if (moov.header !== 8 || moov.size > MAX_INDEX_BYTES) refuse('index');
  const index = await readExactly(handle, moov.start, moov.size);
  const tracks = childBoxes(index, 8, moov.size)
    .filter(box => box.type === 'trak')
    .map(trak => readTrack(index, trak));
  for (const track of tracks) {
    for (let n = 0; n < track.sizes.length; n += 1)
      if (track.offsets[n]! + track.sizes[n]! > fileSize) refuse('index');
  }
  return { boxes, moov, index, tracks };
}

/** The tracks of one part, by kind: how many samples each brought, and their own clock. */
async function partTracks(file: string): Promise<Map<string, Track>> {
  const handle = await open(file, 'r');
  try {
    const { tracks } = await readIndex(handle, (await handle.stat()).size);
    const byKind = new Map<string, Track>();
    for (const track of tracks) {
      if (byKind.has(track.handler)) refuse('tracks');
      byKind.set(track.handler, track);
    }
    return byKind;
  } finally {
    await handle.close().catch(() => undefined);
  }
}

/** One sample of the file: which track, and which of its samples. */
interface Placement {
  tracks: Uint8Array;
  samples: Uint32Array;
  length: number;
}

function placementOf(capacity: number): Placement {
  return { tracks: new Uint8Array(capacity), samples: new Uint32Array(capacity), length: 0 };
}

function place(placement: Placement, track: number, sample: number): void {
  placement.tracks[placement.length] = track;
  placement.samples[placement.length] = sample;
  placement.length += 1;
}

/**
 * The body's samples in an order that depends on the body alone: second by second, the
 * picture of a second and then its sound.
 *
 * The seconds are counted on the clock of the body's own file (`clocks`, one per track of
 * the joined file), never on the result's. The result's clock will not do, even taken from
 * the body's first sample: where two parts meet the muxer shortens a sample to fit, so behind
 * a start screen of another length the same sound falls into other seconds (measured: the
 * first sound sample of the body lasted 383 units behind one screen and 447 behind another).
 */
function bodyOrder(
  tracks: readonly Track[],
  windows: readonly { first: number; count: number }[],
  clocks: readonly (Track | undefined)[]
): Placement {
  const order = placementOf(windows.reduce((sum, window) => sum + window.count, 0));
  // Picture before sound, whichever way round the file lists its tracks.
  const turn = tracks
    .map((_, index) => index)
    .sort((a, b) => Number(tracks[a]!.handler !== 'vide') - Number(tracks[b]!.handler !== 'vide'));
  const next = windows.map(window => window.first);
  const end = windows.map(window => window.first + window.count);
  const secondOf = (track: number, sample: number) => {
    const clock = clocks[track]!;
    return Math.floor(
      (clock.decodeTimes[sample - windows[track]!.first]! - clock.decodeTimes[0]!) /
        Math.max(1, clock.timescale)
    );
  };
  while (order.length < order.samples.length) {
    // The earliest second any track still has a sample in; a gap in the clock is stepped over.
    let second = Number.POSITIVE_INFINITY;
    for (const track of turn)
      if (next[track]! < end[track]!) second = Math.min(second, secondOf(track, next[track]!));
    for (const track of turn) {
      while (next[track]! < end[track]! && secondOf(track, next[track]!) <= second) {
        place(order, track, next[track]!);
        next[track]! += 1;
      }
    }
  }
  return order;
}

/** Everything that is not the body, in the order the joined file holds it. */
function restOrder(
  tracks: readonly Track[],
  windows: readonly { first: number; count: number }[]
): Placement {
  const total = tracks.reduce((sum, track) => sum + track.sizes.length, 0);
  const order = placementOf(total - windows.reduce((sum, window) => sum + window.count, 0));
  const next = tracks.map(() => 0);
  const skipBody = (track: number) => {
    if (next[track] === windows[track]!.first) next[track]! += windows[track]!.count;
  };
  tracks.forEach((_, track) => skipBody(track));
  while (order.length < order.samples.length) {
    let pick = -1;
    for (let track = 0; track < tracks.length; track += 1) {
      if (next[track]! >= tracks[track]!.sizes.length) continue;
      if (pick < 0 || tracks[track]!.offsets[next[track]!]! < tracks[pick]!.offsets[next[pick]!]!)
        pick = track;
    }
    place(order, pick, next[pick]!);
    next[pick]! += 1;
    skipBody(pick);
  }
  return order;
}

function sizeOf(tracks: readonly Track[], order: Placement): number {
  let bytes = 0;
  for (let n = 0; n < order.length; n += 1)
    bytes += tracks[order.tracks[n]!]!.sizes[order.samples[n]!]!;
  return bytes;
}

/** The header of a media-data box holding `payload` bytes. */
/** Padding the readers skip: a `free` box of exactly `bytes` bytes, header included. */
function freeBox(bytes: number): Buffer {
  const box = Buffer.alloc(bytes);
  box.writeUInt32BE(bytes, 0);
  box.write('free', 4, 'latin1');
  return box;
}

function mediaDataHeader(payload: number): Buffer {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(payload + 8, 0);
  header.write('mdat', 4, 'latin1');
  return header;
}

/**
 * The two rewritten tables of one track, for samples that now lie at `offsets` counted from
 * `base`. The length of both depends on how the samples follow one another, never on `base`.
 */
function chunkTables(
  track: Track,
  offsets: Float64Array,
  base: number
): { chunkSamples: Buffer; chunkOffsets: Buffer } {
  const starts: number[] = [];
  const counts: number[] = [];
  const descriptions: number[] = [];
  let bytes = 0;
  for (let n = 0; n < track.sizes.length; n += 1) {
    const size = track.sizes[n]!;
    const follows =
      n > 0 &&
      offsets[n] === offsets[n - 1]! + track.sizes[n - 1]! &&
      track.descriptions[n] === track.descriptions[n - 1] &&
      bytes + size < CHUNK_BYTES;
    if (follows) {
      counts[counts.length - 1]! += 1;
      bytes += size;
    } else {
      starts.push(offsets[n]!);
      counts.push(1);
      descriptions.push(track.descriptions[n]!);
      bytes = size;
    }
  }
  const runs: [number, number, number][] = [];
  counts.forEach((count, chunk) => {
    const last = runs.at(-1);
    if (!last || last[1] !== count || last[2] !== descriptions[chunk])
      runs.push([chunk + 1, count, descriptions[chunk]!]);
  });
  const chunkSamples = Buffer.alloc(16 + runs.length * 12);
  chunkSamples.writeUInt32BE(chunkSamples.length, 0);
  chunkSamples.write('stsc', 4, 'latin1');
  chunkSamples.writeUInt32BE(runs.length, 12);
  runs.forEach((run, n) => {
    chunkSamples.writeUInt32BE(run[0], 16 + n * 12);
    chunkSamples.writeUInt32BE(run[1], 20 + n * 12);
    chunkSamples.writeUInt32BE(run[2], 24 + n * 12);
  });
  const chunkOffsets = Buffer.alloc(16 + starts.length * 4);
  chunkOffsets.writeUInt32BE(chunkOffsets.length, 0);
  chunkOffsets.write('stco', 4, 'latin1');
  chunkOffsets.writeUInt32BE(starts.length, 12);
  starts.forEach((start, n) => chunkOffsets.writeUInt32BE(base + start, 16 + n * 4));
  return { chunkSamples, chunkOffsets };
}

/** The index again, with some of its boxes replaced and every box around them resized. */
function rebuildIndex(index: Buffer, replaced: ReadonlyMap<number, Buffer>): Buffer {
  const rebuild = (box: Box): Buffer => {
    const parts: Buffer[] = [];
    for (const child of childBoxes(index, box.start + 8, box.start + box.size)) {
      const replacement = replaced.get(child.start);
      if (replacement) parts.push(replacement);
      else if (CONTAINERS.has(child.type)) parts.push(rebuild(child));
      else parts.push(index.subarray(child.start, child.start + child.size));
    }
    const length = 8 + parts.reduce((sum, part) => sum + part.length, 0);
    if (length > UINT32_MAX) refuse('index');
    const header = Buffer.alloc(8);
    header.writeUInt32BE(length, 0);
    header.write(box.type, 4, 'latin1');
    return Buffer.concat([header, ...parts], length);
  };
  return rebuild({ type: 'moov', start: 0, size: index.length, header: 8 });
}

/** Calls `use` with every stretch of the file that `order` reads without a break. */
async function eachStretch(
  tracks: readonly Track[],
  order: Placement,
  use: (start: number, length: number) => Promise<void>
): Promise<void> {
  let start = -1;
  let length = 0;
  for (let n = 0; n < order.length; n += 1) {
    const track = tracks[order.tracks[n]!]!;
    const at = track.offsets[order.samples[n]!]!;
    const size = track.sizes[order.samples[n]!]!;
    if (at === start + length) {
      length += size;
      continue;
    }
    if (length > 0) await use(start, length);
    start = at;
    length = size;
  }
  if (length > 0) await use(start, length);
}

/** One track's samples, in the track's own order, as one hash. */
async function trackDigest(
  handle: FileHandle,
  track: Track,
  signal?: AbortSignal
): Promise<string> {
  const hash = createHash('sha256');
  const buffer = Buffer.allocUnsafe(COPY_BUFFER_BYTES);
  const order: Placement = {
    tracks: new Uint8Array(track.sizes.length),
    samples: Uint32Array.from({ length: track.sizes.length }, (_, n) => n),
    length: track.sizes.length
  };
  await eachStretch([track], order, async (start, length) => {
    for (let done = 0; done < length;) {
      if (signal?.aborted) refuse('cancelled');
      const { bytesRead } = await handle.read(
        buffer,
        0,
        Math.min(buffer.length, length - done),
        start + done
      );
      if (bytesRead === 0) refuse('io');
      hash.update(buffer.subarray(0, bytesRead));
      done += bytesRead;
    }
  });
  return hash.digest('hex');
}

/** A digest of every listed sample of one track, read from where the file holds it. */
async function sampleDigests(
  handle: FileHandle,
  track: Track,
  list: Uint32Array,
  signal?: AbortSignal
): Promise<string[]> {
  const digests = new Array<string>(list.length);
  let n = 0;
  while (n < list.length) {
    if (signal?.aborted) refuse('cancelled');
    // One read for the samples that lie one after another, as far as the buffer goes.
    const start = track.offsets[list[n]!]!;
    let length = track.sizes[list[n]!]!;
    let end = n + 1;
    while (
      end < list.length &&
      track.offsets[list[end]!]! === start + length &&
      length + track.sizes[list[end]!]! <= COPY_BUFFER_BYTES
    ) {
      length += track.sizes[list[end]!]!;
      end += 1;
    }
    const bytes = await readExactly(handle, start, length);
    let at = 0;
    for (; n < end; n += 1) {
      const size = track.sizes[list[n]!]!;
      digests[n] = createHash('md5')
        .update(bytes.subarray(at, at + size))
        .digest('base64');
      at += size;
    }
  }
  return digests;
}

/**
 * For every listed sample of a track, the sample whose bytes it is read from: itself, or the
 * one at the same place in an earlier run that holds the same bytes.
 *
 * The list is gone through in order. Where the samples from here on repeat a run that is
 * already stored, and that run is `SHARED_RUN_BYTES` long, they are read from it; otherwise
 * the sample is stored, which is also what later runs are found in. A screen that holds one
 * picture so comes down to its first key frame and the first cycle of the frames after it.
 *
 * Samples are told apart by a digest, which is where to look and not the proof: the file is
 * read back through its new tables and every track must hash to what it did.
 */
function repeatsOf(track: Track, list: Uint32Array, digests: readonly string[]): Int32Array {
  const from = new Int32Array(track.sizes.length).fill(-1);
  /** Places in `list`, in the order their samples are stored. */
  const stored: number[] = [];
  /** By digest: where in `stored` a sample of those bytes lies (the first few places). */
  const places = new Map<string, number[]>();
  let n = 0;
  while (n < list.length) {
    let best = 0;
    let bestAt = 0;
    for (const place of places.get(digests[n]!) ?? []) {
      let run = 0;
      while (
        n + run < list.length &&
        place + run < stored.length &&
        digests[stored[place + run]!] === digests[n + run]
      )
        run += 1;
      if (run > best) {
        best = run;
        bestAt = place;
      }
    }
    let bytes = 0;
    for (let k = 0; k < best && bytes < SHARED_RUN_BYTES; k += 1)
      bytes += track.sizes[list[n + k]!]!;
    if (bytes >= SHARED_RUN_BYTES) {
      for (let k = 0; k < best; k += 1) from[list[n + k]!] = list[stored[bestAt + k]!]!;
      n += best;
      continue;
    }
    const known = places.get(digests[n]!);
    if (!known) places.set(digests[n]!, [stored.length]);
    else if (known.length < SHARED_RUN_PLACES) known.push(stored.length);
    stored.push(n);
    from[list[n]!] = list[n]!;
    n += 1;
  }
  return from;
}

async function rearrange(options: RearrangeOptions): Promise<BodyFirstResult> {
  const { signal } = options;
  // What each part brought, so the body's samples can be told from the screens'.
  const parts = options.body
    ? await Promise.all(options.body.segments.map(segment => partTracks(segment)))
    : [];
  const source = await open(options.joined, 'r');
  try {
    const fileSize = (await source.stat()).size;
    // The rearranged file is a few bytes longer than the joined one at most (a second box
    // header); with this margin every offset in it fits the 32-bit table.
    if (fileSize > UINT32_MAX - 4096) return refuse('large');
    const joined = await readIndex(source, fileSize);
    const first = joined.boxes[0];
    if (!first || first.type !== 'ftyp' || first.size > 4096) return refuse('layout');
    if (joined.boxes.filter(box => box.type === 'mdat').length !== 1) return refuse('layout');
    if (joined.boxes.some(box => !['ftyp', 'moov', 'mdat', 'free', 'wide'].includes(box.type)))
      return refuse('layout');
    const { tracks } = joined;
    const pictures = tracks.filter(track => track.handler === 'vide').length;
    const sounds = tracks.filter(track => track.handler === 'soun').length;
    if (pictures !== 1 || sounds > 1 || tracks.length !== pictures + sounds || tracks.length > 255)
      return refuse('tracks');

    // The body's samples, when they go first; with no body asked for, every sample is "the
    // rest" and stays in the order the joined file holds it.
    let windows = tracks.map(() => ({ first: 0, count: 0 }));
    let body = placementOf(0);
    if (options.body) {
      const { bodyIndex } = options.body;
      windows = tracks.map(track => {
        const counts = parts.map(part => part.get(track.handler)?.sizes.length ?? 0);
        if (counts.reduce((sum, count) => sum + count, 0) !== track.sizes.length)
          return refuse('sample_count');
        return {
          first: counts.slice(0, bodyIndex).reduce((sum, count) => sum + count, 0),
          count: counts[bodyIndex] ?? 0
        };
      });
      if (parts.some(part => [...part.keys()].some(kind => !tracks.some(t => t.handler === kind))))
        return refuse('sample_count');
      body = bodyOrder(
        tracks,
        windows,
        tracks.map(track => parts[bodyIndex]!.get(track.handler))
      );
    }
    const rest = restOrder(tracks, windows);

    // Which of the rest is written, and where each sample that is not written is read from.
    let kept = rest;
    const readFrom: (Int32Array | null)[] = tracks.map(() => null);
    if (options.share) {
      for (let t = 0; t < tracks.length; t += 1) {
        const list: number[] = [];
        for (let n = 0; n < rest.length; n += 1)
          if (rest.tracks[n] === t) list.push(rest.samples[n]!);
        const listed = Uint32Array.from(list);
        readFrom[t] = repeatsOf(
          tracks[t]!,
          listed,
          await sampleDigests(source, tracks[t]!, listed, signal)
        );
      }
      kept = placementOf(rest.length);
      for (let n = 0; n < rest.length; n += 1) {
        const track = rest.tracks[n]!;
        const sample = rest.samples[n]!;
        if (readFrom[track]![sample] === sample) place(kept, track, sample);
      }
    }
    const bodyBytes = sizeOf(tracks, body);
    const restBytes = sizeOf(tracks, kept);
    const sharedBytes = sizeOf(tracks, rest) - restBytes;
    const bodyHeader = options.body ? mediaDataHeader(bodyBytes) : Buffer.alloc(0);
    const bodyAt = options.body?.bodyAtBytes ?? null;
    const leadingBytes = !options.body
      ? 0
      : bodyAt === null
        ? first.size + bodyHeader.length + bodyBytes
        : bodyHeader.length + bodyBytes;
    if (options.body && bodyAt === null) {
      if (bodyBytes < 1 || leadingBytes < options.body.minLeadingBytes) return refuse('small');
    } else if (options.body && bodyAt !== null) {
      // The index is in the first part; what can be the same in two variations is every
      // whole part that lies inside the body.
      const part = options.body.minLeadingBytes;
      const wholeParts = Math.floor((bodyAt + leadingBytes) / part) - Math.ceil(bodyAt / part);
      if (bodyBytes < 1 || !Number.isSafeInteger(bodyAt) || bodyAt < 1 || wholeParts < 1)
        return refuse('small');
    }
    if (!options.body && sharedBytes < (options.share?.minSharedBytes ?? 0)) return refuse('small');
    const restHeader = restBytes > 0 ? mediaDataHeader(restBytes) : Buffer.alloc(0);

    // Where every sample goes, counted from the first byte after the file's first box and,
    // when the index stays in front, after the index.
    const moved = tracks.map(track => new Float64Array(track.sizes.length));
    let at = bodyHeader.length;
    for (let n = 0; n < body.length; n += 1) {
      moved[body.tracks[n]!]![body.samples[n]!] = at;
      at += tracks[body.tracks[n]!]!.sizes[body.samples[n]!]!;
    }
    at += restHeader.length;
    for (let n = 0; n < rest.length; n += 1) {
      const track = rest.tracks[n]!;
      const sample = rest.samples[n]!;
      const origin = readFrom[track]?.[sample] ?? sample;
      if (origin !== sample) {
        // A track's samples are gone through in order, so the one it repeats has its place.
        moved[track]![sample] = moved[track]![origin]!;
        continue;
      }
      moved[track]![sample] = at;
      at += tracks[track]!.sizes[sample]!;
    }
    const dataBytes = bodyHeader.length + bodyBytes + restHeader.length + restBytes;
    if (at !== dataBytes) return refuse('index');

    const indexFor = (base: number) => {
      const replaced = new Map<number, Buffer>();
      tracks.forEach((track, n) => {
        const tables = chunkTables(track, moved[n]!, base);
        replaced.set(track.chunkSamples.start, tables.chunkSamples);
        replaced.set(track.chunkOffsets.start, tables.chunkOffsets);
      });
      return rebuildIndex(joined.index, replaced);
    };
    // With the body first the index is last and the data begins right after the first box.
    // Otherwise the data begins after the index, whose length does not depend on where — or,
    // when the body has a place of its own, at that place, with padding up to it.
    let dataAt = options.body ? first.size : first.size + indexFor(0).length;
    let padding = 0;
    if (bodyAt !== null) {
      padding = bodyAt - first.size - indexFor(0).length;
      // The index does not fit before the body's place, or leaves less than a box's header.
      if (padding !== 0 && padding < 8) return refuse('layout');
      dataAt = bodyAt;
    }
    const index = indexFor(dataAt);
    const sizeBytes = first.size + index.length + padding + dataBytes;

    const target = await open(options.output, 'w');
    try {
      const buffer = Buffer.allocUnsafe(COPY_BUFFER_BYTES);
      const copy = async (start: number, length: number) => {
        for (let done = 0; done < length;) {
          if (signal?.aborted) refuse('cancelled');
          const { bytesRead } = await source.read(
            buffer,
            0,
            Math.min(buffer.length, length - done),
            start + done
          );
          if (bytesRead === 0) refuse('io');
          await target.write(buffer, 0, bytesRead);
          done += bytesRead;
        }
      };
      await copy(first.start, first.size);
      if (!options.body || bodyAt !== null) await target.write(index);
      if (padding > 0) await target.write(freeBox(padding));
      if (options.body) {
        await target.write(bodyHeader);
        await eachStretch(tracks, body, copy);
      }
      if (restBytes > 0) {
        await target.write(restHeader);
        await eachStretch(tracks, kept, copy);
      }
      if (options.body && bodyAt === null) await target.write(index);
    } finally {
      await target.close().catch(() => undefined);
    }

    // Read back the way a player would: through the new tables.
    const written = await open(options.output, 'r');
    try {
      const size = (await written.stat()).size;
      if (size !== sizeBytes) return refuse('check');
      const again = await readIndex(written, size);
      if (again.tracks.length !== tracks.length) return refuse('check');
      for (let n = 0; n < tracks.length; n += 1) {
        const before = tracks[n]!;
        const after = again.tracks[n]!;
        if (
          after.handler !== before.handler ||
          after.timescale !== before.timescale ||
          after.sizes.length !== before.sizes.length ||
          !Buffer.from(after.sizes.buffer).equals(Buffer.from(before.sizes.buffer)) ||
          !Buffer.from(after.decodeTimes.buffer).equals(Buffer.from(before.decodeTimes.buffer)) ||
          !Buffer.from(after.descriptions.buffer).equals(Buffer.from(before.descriptions.buffer))
        )
          return refuse('check');
        const [was, is] = await Promise.all([
          trackDigest(source, before, signal),
          trackDigest(written, after, signal)
        ]);
        if (was !== is) return refuse('check');
      }
      return { ok: true, leadingBytes, bodyBytes, sizeBytes: size, sharedBytes };
    } finally {
      await written.close().catch(() => undefined);
    }
  } finally {
    await source.close().catch(() => undefined);
  }
}

/** Never throws: a refusal is an answer, and nothing is left at `output` after one. */
async function answered(
  output: string,
  signal: AbortSignal | undefined,
  work: () => Promise<BodyFirstResult>
): Promise<BodyFirstResult> {
  let result: BodyFirstResult;
  try {
    result = await work();
  } catch (error) {
    result = {
      ok: false,
      reason: signal?.aborted ? 'cancelled' : error instanceof Refused ? error.reason : 'io'
    };
  }
  if (!result.ok) await rm(output, { force: true }).catch(() => undefined);
  return result;
}

/**
 * Writes `joined` again at `output` with the body's samples first. Never throws: a file this
 * cannot rearrange is refused with the reason, nothing is left at `output`, and the joined file
 * is as it was.
 */
export async function writeBodyFirst(options: BodyFirstOptions): Promise<BodyFirstResult> {
  return answered(options.output, options.signal, async () => {
    if (options.bodyIndex < 0 || options.bodyIndex >= options.segments.length)
      return { ok: false, reason: 'sample_count' };
    return rearrange({
      joined: options.joined,
      output: options.output,
      body: {
        segments: options.segments,
        bodyIndex: options.bodyIndex,
        minLeadingBytes: options.minLeadingBytes,
        ...(options.bodyAtBytes === undefined ? {} : { bodyAtBytes: options.bodyAtBytes })
      },
      share: options.shareRepeats ? { minSharedBytes: 0 } : null,
      signal: options.signal
    });
  });
}

/**
 * Writes `joined` again at `output` with every repeated run of samples stored once and the
 * index still in front. Never throws; refused as `small` when too little repeats.
 */
export async function writeSharedRepeats(options: SharedRepeatsOptions): Promise<BodyFirstResult> {
  return answered(options.output, options.signal, () =>
    rearrange({
      joined: options.joined,
      output: options.output,
      body: null,
      share: { minSharedBytes: options.minSharedBytes },
      signal: options.signal
    })
  );
}

/** The top-level boxes of a file, for a journal line or a test: `ftyp mdat mdat moov`. */
export async function topLevelLayout(file: string): Promise<string[]> {
  const handle = await open(file, 'r');
  try {
    return (await topBoxes(handle, (await stat(file)).size)).map(box => box.type);
  } finally {
    await handle.close().catch(() => undefined);
  }
}
