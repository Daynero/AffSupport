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
 */

import { createHash } from 'node:crypto';
import { open, rm, stat, type FileHandle } from 'node:fs/promises';

/** A chunk is closed at this size, as the muxer that wrote the joined file closes its own. */
const CHUNK_BYTES = 1024 * 1024;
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
  /** The body is too small for a whole part to be made of it. */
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
function mediaDataHeader(payload: number): Buffer {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(payload + 8, 0);
  header.write('mdat', 4, 'latin1');
  return header;
}

/** The two rewritten tables of one track, for samples that now lie at `offsets`. */
function chunkTables(
  track: Track,
  offsets: Float64Array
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
  starts.forEach((start, n) => chunkOffsets.writeUInt32BE(start, 16 + n * 4));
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

async function rearrange(options: BodyFirstOptions): Promise<BodyFirstResult> {
  const { signal } = options;
  // What each part brought, so the body's samples can be told from the screens'.
  const parts = await Promise.all(options.segments.map(segment => partTracks(segment)));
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

    const windows = tracks.map(track => {
      const counts = parts.map(part => part.get(track.handler)?.sizes.length ?? 0);
      if (counts.reduce((sum, count) => sum + count, 0) !== track.sizes.length)
        return refuse('sample_count');
      return {
        first: counts.slice(0, options.bodyIndex).reduce((sum, count) => sum + count, 0),
        count: counts[options.bodyIndex] ?? 0
      };
    });
    if (parts.some(part => [...part.keys()].some(kind => !tracks.some(t => t.handler === kind))))
      return refuse('sample_count');

    const body = bodyOrder(
      tracks,
      windows,
      tracks.map(track => parts[options.bodyIndex]!.get(track.handler))
    );
    const rest = restOrder(tracks, windows);
    const bodyBytes = sizeOf(tracks, body);
    const restBytes = sizeOf(tracks, rest);
    const bodyHeader = mediaDataHeader(bodyBytes);
    const leadingBytes = first.size + bodyHeader.length + bodyBytes;
    if (bodyBytes < 1 || leadingBytes < options.minLeadingBytes) return refuse('small');
    const restHeader = restBytes > 0 ? mediaDataHeader(restBytes) : Buffer.alloc(0);
    const indexAt = leadingBytes + restHeader.length + restBytes;

    // Where every sample goes.
    const moved = tracks.map(track => new Float64Array(track.sizes.length));
    let at = first.size + bodyHeader.length;
    for (let n = 0; n < body.length; n += 1) {
      moved[body.tracks[n]!]![body.samples[n]!] = at;
      at += tracks[body.tracks[n]!]!.sizes[body.samples[n]!]!;
    }
    at += restHeader.length;
    for (let n = 0; n < rest.length; n += 1) {
      moved[rest.tracks[n]!]![rest.samples[n]!] = at;
      at += tracks[rest.tracks[n]!]!.sizes[rest.samples[n]!]!;
    }
    if (at !== indexAt) return refuse('index');

    const replaced = new Map<number, Buffer>();
    tracks.forEach((track, n) => {
      const tables = chunkTables(track, moved[n]!);
      replaced.set(track.chunkSamples.start, tables.chunkSamples);
      replaced.set(track.chunkOffsets.start, tables.chunkOffsets);
    });
    const index = rebuildIndex(joined.index, replaced);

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
      await target.write(bodyHeader);
      await eachStretch(tracks, body, copy);
      if (restBytes > 0) {
        await target.write(restHeader);
        await eachStretch(tracks, rest, copy);
      }
      await target.write(index);
    } finally {
      await target.close().catch(() => undefined);
    }

    // Read back the way a player would: through the new tables.
    const written = await open(options.output, 'r');
    try {
      const size = (await written.stat()).size;
      if (size !== indexAt + index.length) return refuse('check');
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
      return { ok: true, leadingBytes, bodyBytes, sizeBytes: size };
    } finally {
      await written.close().catch(() => undefined);
    }
  } finally {
    await source.close().catch(() => undefined);
  }
}

/**
 * Writes `joined` again at `output` with the body's samples first. Never throws: a file this
 * cannot rearrange is refused with the reason, nothing is left at `output`, and the joined file
 * is as it was.
 */
export async function writeBodyFirst(options: BodyFirstOptions): Promise<BodyFirstResult> {
  let result: BodyFirstResult;
  try {
    if (options.bodyIndex < 0 || options.bodyIndex >= options.segments.length)
      result = { ok: false, reason: 'sample_count' };
    else result = await rearrange(options);
  } catch (error) {
    result = {
      ok: false,
      reason: options.signal?.aborted ? 'cancelled' : error instanceof Refused ? error.reason : 'io'
    };
  }
  if (!result.ok) await rm(options.output, { force: true }).catch(() => undefined);
  return result;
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
