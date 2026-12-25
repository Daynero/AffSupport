/**
 * A file's sound peaks for the timeline, read once per file and kept by its content address.
 *
 * The file is fetched, its sound decoded at a low rate (off the main thread) and reduced to one
 * peak per slice: a few kilobytes in the Studio's own IndexedDB under the file's `contentId`,
 * which names its bytes, so a replaced file has another key and nothing stored can be stale. A
 * file read without a sound track is stored too (`silent`), so it is not fetched again.
 */

import { studioDatabase } from '../store/db';

export const PEAKS_PER_SECOND = 40;
/** Larger files are not decoded for a picture. */
export const PEAKS_MAX_BYTES = 400 * 1024 * 1024;
/** Enough for a picture of the sound; minutes of it decode to a few tens of megabytes. */
const DECODE_RATE = 8000;

export interface Peaks {
  /** Loudest sample of each slice, 0-255 of full scale. */
  values: Uint8Array;
  perSecond: number;
}

/**
 * The peaks of a window of the file: `count` bars, each the loudest slice it covers.
 * With `wrapMs` the window runs on past the file's end from its start, as a looped track does.
 */
export function barPeaks(
  peaks: Peaks,
  startMs: number,
  lengthMs: number,
  count: number,
  wrapMs?: number
): number[] {
  const bars: number[] = [];
  if (count <= 0 || lengthMs <= 0) return bars;
  const size = peaks.values.length;
  const loop = wrapMs && wrapMs > 0 ? (wrapMs / 1000) * peaks.perSecond : 0;
  const first = (startMs / 1000) * peaks.perSecond;
  const span = (lengthMs / 1000) * peaks.perSecond;
  for (let bar = 0; bar < count; bar += 1) {
    let from = Math.floor(first + (bar * span) / count);
    const width = Math.max(1, Math.ceil(first + ((bar + 1) * span) / count) - from);
    if (loop > 0) from = ((from % loop) + loop) % loop;
    let peak = 0;
    for (let i = Math.max(0, from); i < Math.min(size, from + width); i += 1)
      peak = Math.max(peak, peaks.values[i]!);
    bars.push(peak / 255);
  }
  return bars;
}

/** The loudest slice of every `step` samples. Exported for the tests. */
export function reducePeaks(channels: readonly Float32Array[], step: number): Uint8Array {
  const length = channels[0]?.length ?? 0;
  const values = new Uint8Array(Math.ceil(length / step));
  for (const channel of channels) {
    for (let i = 0; i < channel.length; i += 1) {
      const level = Math.min(255, Math.round(Math.abs(channel[i]!) * 255));
      const slot = Math.floor(i / step);
      if (level > values[slot]!) values[slot] = level;
    }
  }
  return values;
}

/** Peaks are shown against the loudest of the file, so a quiet recording is not a flat line. */
export function normalised(values: Uint8Array): Uint8Array {
  let top = 0;
  for (const value of values) top = Math.max(top, value);
  if (top === 0 || top >= 200) return values;
  const scale = 230 / top;
  return values.map(value => Math.min(255, Math.round(value * scale)));
}

/** What is stored for a file: its peaks, or the fact that it has no sound to draw. */
type StoredPeaks = { silent: true } | { silent: false; values: Uint8Array; perSecond: number };

/**
 * `peaks`: read now. `silent`: read, and there is no sound (or the file is too large to draw).
 * `failed`: not read — the network or the host said no, so nothing is remembered; `status` is
 * the host's answer when it gave one, for the caller to tell a refused grant from a dead line.
 */
export type PeaksRead =
  { state: 'peaks'; peaks: Peaks } | { state: 'silent' } | { state: 'failed'; status?: number };

/** The peaks stored for `contentId`: null for a file without sound, undefined when none stored. */
export async function storedPeaks(contentId: string): Promise<Peaks | null | undefined> {
  try {
    const record = await studioDatabase().get<StoredPeaks>('peaks', contentId);
    if (!record) return undefined;
    return record.silent ? null : { values: record.values, perSecond: record.perSecond };
  } catch {
    // No storage (a private window, blocked): the file is read again next time.
    return undefined;
  }
}

export async function storePeaks(contentId: string, peaks: Peaks | null): Promise<void> {
  const record: StoredPeaks = peaks
    ? { silent: false, values: peaks.values, perSecond: peaks.perSecond }
    : { silent: true };
  try {
    await studioDatabase().update<StoredPeaks>('peaks', contentId, () => record);
  } catch {
    // Full or blocked: nothing is lost but a download.
  }
}

/** The peaks of a whole file's bytes; null when they hold no sound that can be decoded. */
export async function peaksFromBytes(bytes: ArrayBuffer): Promise<Peaks | null> {
  const context = new OfflineAudioContext(1, 1, DECODE_RATE);
  let sound: AudioBuffer;
  try {
    sound = await context.decodeAudioData(bytes);
  } catch {
    return null;
  }
  const channels = Array.from({ length: sound.numberOfChannels }, (_, i) =>
    sound.getChannelData(i)
  );
  const values = normalised(reducePeaks(channels, Math.round(DECODE_RATE / PEAKS_PER_SECOND)));
  return { values, perSecond: PEAKS_PER_SECOND };
}

/** Fetches the file and reduces its sound to peaks. */
export async function readPeaks(url: string, signal?: AbortSignal): Promise<PeaksRead> {
  if (typeof OfflineAudioContext === 'undefined') return { state: 'failed' };
  let bytes: ArrayBuffer;
  try {
    const response = await fetch(url, signal ? { signal } : undefined);
    if (!response.ok) return { state: 'failed', status: response.status };
    if (Number(response.headers.get('content-length') ?? 0) > PEAKS_MAX_BYTES)
      return { state: 'silent' };
    bytes = await response.arrayBuffer();
  } catch {
    return { state: 'failed' };
  }
  const peaks = await peaksFromBytes(bytes);
  return peaks ? { state: 'peaks', peaks } : { state: 'silent' };
}
