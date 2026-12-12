/**
 * The check that would have caught a silent file before anyone downloaded one.
 *
 * A re-stitched video came back with the picture cut correctly and no sound at all — in
 * QuickTime, in Safari, in Telegram, in Finder's own preview. Every measurement we had said
 * the file was fine, because every measurement we had went through FFmpeg, and FFmpeg reads
 * an AAC stream frame by frame: it re-syncs on each one and never consults the track's
 * declared configuration. CoreAudio — which is what those players are — reads the
 * configuration once, from the sample description, and decodes the whole track against it.
 *
 * The concat demuxer writes exactly one sample description per track, taken from the first
 * input. So joining a screen whose silence is AAC-LC onto a body that is HE-AAC produces a
 * track declared LC and filled, after the first seconds, with frames that are not. CoreAudio
 * meets them, gives up, and reports the track as a few seconds long. Reproduced exactly:
 * HE-AAC body → `ExtAudioFileRead failed ('bada')` and 13 s of a 18 s file; the same body
 * re-encoded to AAC-LC → the full 18 s decoded.
 *
 * The body is now re-encoded so this cannot arise, which makes this function a guard rather
 * than a fix. It is still worth having: a cached body from an older build, a codec path we
 * add later, or a source shape nobody anticipated would all reproduce the same silent file,
 * and a run that fails loudly is repairable in a way a delivered file is not.
 *
 * Parts that disagree are no longer refused outright: `audio-normalize.ts` first gives them
 * one shape, and this check then reads them again. It still decides. What it protects — one
 * sample description that every frame of the track fits — is what the repair has to deliver.
 */

import { ffprobePath } from '../ffmpeg/tools.js';
import { runTool, toolSucceeded } from './run.js';

/** What one sample description has to agree about for a copied join to stay decodable. */
export interface AudioShape {
  codec: string;
  /** `LC`, `HE-AAC`, … — the audio object type, which is the field that actually broke. */
  profile: string | null;
  sampleRate: number | null;
  channels: number | null;
}

export function buildAudioShapeProbeArgs(input: string): string[] {
  return [
    '-v',
    'error',
    '-select_streams',
    'a:0',
    '-show_entries',
    'stream=codec_name,profile,sample_rate,channels',
    '-of',
    'json',
    input
  ];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Null means the segment has no audio at all, which is a different question from a mismatch. */
export function audioShapeFromProbe(raw: unknown): AudioShape | null {
  if (!isRecord(raw)) return null;
  const streams = Array.isArray(raw.streams) ? raw.streams.filter(isRecord) : [];
  const stream = streams[0];
  if (!stream || typeof stream.codec_name !== 'string') return null;
  const rate = Number(stream.sample_rate);
  const channels = Number(stream.channels);
  return {
    codec: stream.codec_name,
    profile: typeof stream.profile === 'string' ? stream.profile : null,
    sampleRate: Number.isFinite(rate) ? rate : null,
    channels: Number.isFinite(channels) ? channels : null
  };
}

/**
 * The parts that disagree with the first one, named.
 *
 * Empty means the join is safe. A segment with no audio beside segments that have some is
 * reported too: the joined track would simply stop there.
 */
export function audioShapeDisagreements(shapes: (AudioShape | null)[]): string[] {
  if (shapes.length < 2) return [];
  const [first, ...rest] = shapes;
  const mismatches: string[] = [];
  rest.forEach((shape, index) => {
    // Position in the list the caller passed, counting from the first segment.
    const at = index + 2;
    if (first === null || shape === null) {
      if (first !== shape) mismatches.push(`segment-${at}-audio-presence`);
      return;
    }
    if (shape.codec !== first.codec) mismatches.push(`segment-${at}-codec`);
    if (shape.profile !== first.profile) mismatches.push(`segment-${at}-profile`);
    if (shape.sampleRate !== first.sampleRate) mismatches.push(`segment-${at}-sample-rate`);
    if (shape.channels !== first.channels) mismatches.push(`segment-${at}-channels`);
  });
  return mismatches;
}

/** A probe's answer, with "could not be read" kept apart from "has no sound". */
export type AudioShapeReading = { read: true; shape: AudioShape | null } | { read: false };

/**
 * `measureAudioShape`, for a caller that acts on the answer.
 *
 * The guard may treat a probe that failed as a part without sound: either way it refuses. The
 * repair may not — giving silence to a body whose sound simply could not be read would bury it.
 */
export async function readAudioShape(
  input: string,
  options: { signal?: AbortSignal } = {}
): Promise<AudioShapeReading> {
  const probe = await runTool(ffprobePath, buildAudioShapeProbeArgs(input), options);
  if (!toolSucceeded(probe)) return { read: false };
  try {
    return { read: true, shape: audioShapeFromProbe(JSON.parse(probe.stdout)) };
  } catch {
    return { read: false };
  }
}

export async function measureAudioShape(
  input: string,
  options: { signal?: AbortSignal } = {}
): Promise<AudioShape | null> {
  const reading = await readAudioShape(input, options);
  return reading.read ? reading.shape : null;
}

/** The rates an AAC track can declare (ISO 14496-3, the sampling frequency index). */
const AAC_SAMPLE_RATES: ReadonlySet<number> = new Set([
  96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350
]);
/** What a rebuilt sound is given when the part's own rate is not one worth keeping. */
const REBUILT_SAMPLE_RATE = 48000;

/**
 * Whether silence can be made to match this sound, so the part itself is left alone.
 *
 * Our silence is AAC-LC, mono or stereo. A part that is that already only needs silence of its
 * own rate and channel count beside it; anything else — another codec, another AAC object
 * type, 5.1 — has to become that first.
 */
export function isPlainAudioShape(shape: AudioShape): boolean {
  return (
    shape.codec === 'aac' &&
    shape.profile === 'LC' &&
    shape.sampleRate !== null &&
    AAC_SAMPLE_RATES.has(shape.sampleRate) &&
    (shape.channels === 1 || shape.channels === 2)
  );
}

/**
 * The one shape every part of a join is given when the parts disagree.
 *
 * The body decides, because the body is the only part that carries anything to hear: when it
 * is plain it stays byte for byte as it is and the silence is cut again to fit it. A body
 * that is not plain is rebuilt as close to itself as a plain shape allows — its own rate when
 * that is an ordinary one, mono when it was mono, stereo otherwise. A body with no sound at
 * all takes the shape of the silence beside it, and becomes silence for its whole length.
 * Null when there is nothing to agree on.
 */
export function agreedAudioShape(
  body: AudioShape | null,
  screens: readonly (AudioShape | null)[]
): AudioShape | null {
  if (body === null)
    return screens.find(shape => shape !== null && isPlainAudioShape(shape)) ?? null;
  if (isPlainAudioShape(body)) return body;
  const rate = body.sampleRate;
  return {
    codec: 'aac',
    profile: 'LC',
    sampleRate:
      rate !== null && AAC_SAMPLE_RATES.has(rate) && rate <= REBUILT_SAMPLE_RATE
        ? rate
        : REBUILT_SAMPLE_RATE,
    channels: body.channels === 1 ? 1 : 2
  };
}

export function sameAudioShape(left: AudioShape | null, right: AudioShape | null): boolean {
  if (left === null || right === null) return left === right;
  return (
    left.codec === right.codec &&
    left.profile === right.profile &&
    left.sampleRate === right.sampleRate &&
    left.channels === right.channels
  );
}

/**
 * `audioShapeDisagreements` without the positions: which fields differ, for the journal.
 *
 * Words from a closed list, in a fixed order — `presence`, `codec`, `profile`, `rate`,
 * `channels` — joined with `+`.
 */
export function audioDisagreementKinds(shapes: readonly (AudioShape | null)[]): string {
  const found = new Set(
    audioShapeDisagreements([...shapes]).map(mismatch => mismatch.replace(/^segment-\d+-/u, ''))
  );
  const words: [string, string][] = [
    ['audio-presence', 'presence'],
    ['codec', 'codec'],
    ['profile', 'profile'],
    ['sample-rate', 'rate'],
    ['channels', 'channels']
  ];
  return words
    .filter(([mismatch]) => found.has(mismatch))
    .map(([, word]) => word)
    .join('+');
}
