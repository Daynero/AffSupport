/**
 * A file's sound peaks for the timeline, read once per file and kept by its content address.
 *
 * `inserts/waveform.ts` keeps its cache for the old screen, keyed by URL and lost with the page;
 * the montage opens clips again and again, and decoding a minutes-long file costs a whole
 * download. Here the answer is a few kilobytes in the Studio's own IndexedDB under the file's
 * `contentId`, which names its bytes: a replaced file has another key, so nothing stored can be
 * stale. A file read without a sound track is stored too (`silent`), so it is not fetched again.
 */

import {
  barPeaks,
  DECODE_RATE,
  normalised,
  PEAKS_MAX_BYTES,
  PEAKS_PER_SECOND,
  reducePeaks,
  type Peaks
} from '../../inserts/waveform';
import { studioDatabase } from '../store/db';

export { barPeaks, PEAKS_MAX_BYTES, PEAKS_PER_SECOND, type Peaks };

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
