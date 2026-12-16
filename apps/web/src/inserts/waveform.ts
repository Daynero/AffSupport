/**
 * Sound peaks of a media file, for drawing a clip's waveform on the timeline.
 *
 * Read once per file and kept: the file is fetched, its sound decoded at a low sample rate
 * (`decodeAudioData` runs off the main thread; at 8 kHz a minutes-long voiceover is a few
 * tens of megabytes) and reduced to one peak per `PEAKS_PER_SECOND`, a few kilobytes that
 * outlive the decoded sound. Files are read one at a time, so a Studio opening with many
 * clips never decodes them all at once. The cache key is the URL without its query, so a
 * signed URL that was renewed still finds its peaks.
 *
 * A file that cannot be read or has no sound answers `null`: the clip is drawn without a wave.
 */

export const PEAKS_PER_SECOND = 40;
/** Larger files are not decoded for a picture. */
export const PEAKS_MAX_BYTES = 400 * 1024 * 1024;
export const DECODE_RATE = 8000;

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

const cache = new Map<string, Promise<Peaks | null>>();
let tail: Promise<unknown> = Promise.resolve();

const keyOf = (url: string) => url.split('?')[0]!;

async function read(url: string): Promise<Peaks | null> {
  if (typeof OfflineAudioContext === 'undefined') return null;
  const response = await fetch(url);
  if (!response.ok) return null;
  const size = Number(response.headers.get('content-length') ?? 0);
  if (size > PEAKS_MAX_BYTES) return null;
  const bytes = await response.arrayBuffer();
  const context = new OfflineAudioContext(1, 1, DECODE_RATE);
  const sound = await context.decodeAudioData(bytes);
  const channels = Array.from({ length: sound.numberOfChannels }, (_, i) =>
    sound.getChannelData(i)
  );
  const values = normalised(reducePeaks(channels, Math.round(DECODE_RATE / PEAKS_PER_SECOND)));
  return { values, perSecond: PEAKS_PER_SECOND };
}

/** The file's peaks, read once; `null` when it has no readable sound. */
export function peaksOf(url: string): Promise<Peaks | null> {
  const key = keyOf(url);
  const known = cache.get(key);
  if (known) return known;
  const next = tail.then(() => read(url)).catch(() => null);
  tail = next;
  cache.set(key, next);
  return next;
}
