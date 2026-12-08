/**
 * Proving the file before it is handed over.
 *
 * Not decoration. The experiments behind this feature produced both kinds of deviation: a
 * 21-millisecond difference from the nominal length, which is one AAC frame and harmless,
 * and a two-second disagreement between the video and audio tracks, which is a broken file.
 * A tolerance that admits the first and refuses the second is the difference between a tool
 * that can be trusted unattended and one that cannot.
 */

import {
  AAC_FRAME_SAMPLES,
  type SourceProfile,
  type StitchPlan,
  type StitchVerification
} from '@video-compressor/shared';
import { ffprobePath } from '../ffmpeg/tools.js';
import { runTool, toolSucceeded } from './run.js';

export interface MeasuredOutput {
  durationSeconds: number;
  /** Timestamp origin removed by the concat demuxer when it opens this segment. */
  startTimeSeconds: number;
  /** Container end corrected by packet presentation times; null if packets are unavailable. */
  concatDurationSeconds: number | null;
  frameCount: number;
  videoTrackSeconds: number;
  audioTrackSeconds: number;
  videoCodec: string;
  audioCodec: string | null;
  width: number;
  height: number;
  pixelFormat: string;
}

export function buildVerifyProbeArgs(input: string): string[] {
  return [
    '-v',
    'error',
    // Packets, not frames: counting frames decodes the whole file, which on a minute of
    // 1080×1080 costs more than the run it is checking. Every H.264 packet in an MP4 is one
    // frame, so the count is the same and it comes off the index.
    '-count_packets',
    '-show_entries',
    'stream=index,codec_type,codec_name,width,height,pix_fmt,duration,nb_read_packets:packet=stream_index,pts_time,duration_time:format=duration,start_time',
    '-of',
    'json',
    input
  ];
}

/** A finished file at least this long is measured by its count and its last seconds. */
export const VERIFY_TAIL_MIN_SECONDS = 120;
/** How much of the end is read packet by packet: far more than B-frames are ever reordered. */
export const VERIFY_TAIL_SECONDS = 10;

/**
 * The facts of `buildVerifyProbeArgs` without a line for every packet.
 *
 * A re-stitched creative is a short body under a held screen of forty-odd minutes at the
 * body's frame rate: some 190 000 pictures and 150 000 audio frames. Listing them is 45 MB of
 * JSON — a second and a half of ffprobe, and several times that size held in this process
 * while it is parsed — and all the list is read for is where the last picture ends.
 * `-count_packets` on its own still reads every packet, so the count is the one the full
 * probe gives; it prints none of them.
 */
export function buildVerifyCountArgs(input: string): string[] {
  return [
    '-v',
    'error',
    '-count_packets',
    '-show_entries',
    'stream=index,codec_type,codec_name,width,height,pix_fmt,duration,nb_read_packets:format=duration,start_time',
    '-of',
    'json',
    input
  ];
}

/**
 * The video packets from `fromSeconds` to the end of the file.
 *
 * The last picture is among them: presentation order differs from file order only inside
 * the few frames B-frames are reordered over, and the read starts at the key frame before
 * `fromSeconds`, which only adds packets.
 */
export function buildVerifyTailArgs(input: string, fromSeconds: number): string[] {
  return [
    '-v',
    'error',
    '-select_streams',
    'v:0',
    '-read_intervals',
    `${Math.max(0, fromSeconds).toFixed(3)}%`,
    '-show_entries',
    'packet=stream_index,pts_time,duration_time',
    '-of',
    'json',
    input
  ];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function number(value: unknown): number | null {
  const parsed = typeof value === 'string' ? Number.parseFloat(value) : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function measurementFromProbe(raw: unknown): MeasuredOutput | null {
  if (!isRecord(raw)) return null;
  const streams = Array.isArray(raw.streams) ? raw.streams.filter(isRecord) : [];
  const video = streams.find(stream => stream.codec_type === 'video');
  const audio = streams.find(stream => stream.codec_type === 'audio') ?? null;
  const format = isRecord(raw.format) ? raw.format : {};
  if (!video) return null;
  const duration = number(format.duration);
  // With copied B-frames, MP4 may report the duration of the last packet in decode order,
  // although a preceding packet is presented later. The concat planner already uses the
  // latest presentation timestamp; verification must measure the same end of the picture.
  const videoIndex = number(video.index) ?? streams.indexOf(video);
  const packets = Array.isArray(raw.packets) ? raw.packets.filter(isRecord) : [];
  let lastPictureEnd = -Infinity;
  let lastConcatEnd = -Infinity;
  for (const packet of packets) {
    if (number(packet.stream_index) !== videoIndex) continue;
    const pts = number(packet.pts_time);
    const length = number(packet.duration_time);
    // Match concatSegmentDuration's handling of a packet with no duration field.
    const concatLength = packet.duration_time === undefined ? 0 : length;
    if (pts !== null && concatLength !== null && concatLength >= 0)
      lastConcatEnd = Math.max(lastConcatEnd, pts + concatLength);
    if (pts !== null && length !== null && length >= 0)
      lastPictureEnd = Math.max(lastPictureEnd, pts + length);
  }
  const videoSeconds = Number.isFinite(lastPictureEnd)
    ? Math.max(number(video.duration) ?? 0, lastPictureEnd)
    : (number(video.duration) ?? duration);
  if (duration === null || videoSeconds === null) return null;
  return {
    durationSeconds: duration,
    startTimeSeconds: number(format.start_time) ?? 0,
    concatDurationSeconds:
      duration > 0 && Number.isFinite(lastConcatEnd) ? Math.max(duration, lastConcatEnd) : null,
    frameCount: number(video.nb_read_packets) ?? number(video.nb_read_frames) ?? 0,
    videoTrackSeconds: videoSeconds,
    audioTrackSeconds: audio ? (number(audio.duration) ?? duration) : videoSeconds,
    videoCodec: typeof video.codec_name === 'string' ? video.codec_name : '',
    audioCodec: audio && typeof audio.codec_name === 'string' ? audio.codec_name : null,
    width: number(video.width) ?? 0,
    height: number(video.height) ?? 0,
    pixelFormat: typeof video.pix_fmt === 'string' ? video.pix_fmt : ''
  };
}

/**
 * How far a finished file may sit from its plan.
 *
 * One AAC frame plus one video frame, because those are the two quanta the pipeline rounds
 * to and neither can be avoided: silence is cut in whole AAC frames and pictures are whole
 * frames. Anything larger is a defect, not rounding.
 */
export function toleranceSeconds(profile: SourceProfile): number {
  const audio = profile.hasAudio ? AAC_FRAME_SAMPLES / (profile.audioSampleRate ?? 48000) : 0;
  const video = profile.frameRate > 0 ? 1 / profile.frameRate : 0.04;
  return audio + video;
}

/** Pure comparison, so every boundary of the tolerance is testable without FFmpeg. */
export function compareToPlan(
  measured: MeasuredOutput,
  plan: StitchPlan,
  profile: SourceProfile
): StitchVerification {
  const tolerance = toleranceSeconds(profile);
  const mismatches: string[] = [];

  /*
   * Length is judged on the video track, not on the container's own duration.
   *
   * An MP4's `format.duration` is derived, and the muxer legitimately rounds it up past the
   * last sample — measured at 54 ms beyond both tracks on a file whose tracks agreed with
   * each other to within 8 ms. Judging the derived number failed a correct file. The track
   * is the content; the container gets a looser check, so a header that disagrees wildly
   * with what it contains is still caught.
   */
  if (Math.abs(measured.videoTrackSeconds - plan.promisedDurationSeconds) > tolerance)
    mismatches.push('duration');
  if (Math.abs(measured.durationSeconds - plan.promisedDurationSeconds) > tolerance * 4)
    mismatches.push('container-duration');
  if (Math.abs(measured.videoTrackSeconds - measured.audioTrackSeconds) > tolerance)
    mismatches.push('tracks-disagree');
  // A frame either exists or it does not; the plan's own rounding is the only slack.
  if (measured.frameCount > 0 && Math.abs(measured.frameCount - plan.promisedFrameCount) > 1)
    mismatches.push('frame-count');
  if (measured.videoCodec !== profile.videoCodec) mismatches.push('video-codec');
  if (profile.hasAudio && measured.audioCodec !== profile.audioCodec)
    mismatches.push('audio-codec');
  if (measured.width !== profile.width || measured.height !== profile.height)
    mismatches.push('dimensions');
  if (measured.pixelFormat !== profile.pixelFormat) mismatches.push('pixel-format');

  return {
    durationSeconds: measured.durationSeconds,
    frameCount: measured.frameCount,
    videoTrackSeconds: measured.videoTrackSeconds,
    audioTrackSeconds: measured.audioTrackSeconds,
    videoCodec: measured.videoCodec,
    audioCodec: measured.audioCodec,
    width: measured.width,
    height: measured.height,
    pixelFormat: measured.pixelFormat,
    withinTolerance: mismatches.length === 0,
    mismatches
  };
}

/**
 * What a segment actually came out as.
 *
 * A stream copy can only cut on packet boundaries, so a body asked for 20.000 s comes back
 * as 20.152 s — perfectly correct, and not what the plan predicted before the cut. The run
 * is therefore checked against the parts it actually assembled rather than against an
 * estimate made before any of them existed.
 *
 * Both lengths come back, because which one is right depends on what happens to the segment
 * next. Concatenated, each part advances the timeline by its **container** duration, so that
 * is what the joined file will be made of. Left alone — a removal, where the body *is* the
 * result — the finished file keeps the body's own **video track** length. Promising the
 * wrong one of the two failed a correct file by half a millisecond over tolerance.
 */
export async function measureSegment(
  input: string,
  options: { signal?: AbortSignal } = {}
): Promise<Pick<
  MeasuredOutput,
  | 'durationSeconds'
  | 'startTimeSeconds'
  | 'concatDurationSeconds'
  | 'videoTrackSeconds'
  | 'frameCount'
> | null> {
  const measured = await measureOutput(input, options);
  return measured
    ? {
        durationSeconds: measured.durationSeconds,
        startTimeSeconds: measured.startTimeSeconds,
        concatDurationSeconds: measured.concatDurationSeconds,
        videoTrackSeconds: measured.videoTrackSeconds,
        frameCount: measured.frameCount
      }
    : null;
}

/** Full track measurements for deciding whether a prepared body is safe to cache. */
export async function measureOutput(
  input: string,
  options: { signal?: AbortSignal } = {}
): Promise<MeasuredOutput | null> {
  const probe = await runTool(ffprobePath, buildVerifyProbeArgs(input), options);
  if (!toolSucceeded(probe)) return null;
  try {
    return measurementFromProbe(JSON.parse(probe.stdout));
  } catch {
    return null;
  }
}

/** Probes a finished file and compares it with the plan it was built from. */
export async function verifyOutput(
  outputPath: string,
  plan: StitchPlan,
  profile: SourceProfile,
  options: { signal?: AbortSignal } = {}
): Promise<StitchVerification | null> {
  // The plan says how long the file is meant to be; the short road declines by what the file
  // itself says, and whatever it declines is measured packet by packet as before.
  const measured =
    plan.promisedDurationSeconds >= VERIFY_TAIL_MIN_SECONDS
      ? ((await measureOutputByTail(outputPath, options)) ??
        (await measureOutput(outputPath, options)))
      : await measureOutput(outputPath, options);
  return measured ? compareToPlan(measured, plan, profile) : null;
}

/**
 * `measureOutput` for a long file: the same measurement from two small probes.
 *
 * The first gives everything but the packets, the second the packets of the last seconds;
 * together they are read by `measurementFromProbe` exactly as the full list is, and the
 * latest picture of the whole file is the latest picture of its end. Null — never a guess —
 * when the file is short, when either probe fails or cannot be read, or when the end holds
 * no video packet: the caller then measures the long way. The short road may only save time.
 */
export async function measureOutputByTail(
  input: string,
  options: { signal?: AbortSignal } = {}
): Promise<MeasuredOutput | null> {
  const counted = await runTool(ffprobePath, buildVerifyCountArgs(input), options);
  if (!toolSucceeded(counted)) return null;
  try {
    const facts: unknown = JSON.parse(counted.stdout);
    if (!isRecord(facts) || !isRecord(facts.format)) return null;
    const duration = number(facts.format.duration);
    if (duration === null || duration < VERIFY_TAIL_MIN_SECONDS) return null;
    const from = (number(facts.format.start_time) ?? 0) + duration - VERIFY_TAIL_SECONDS;
    const tail = await runTool(ffprobePath, buildVerifyTailArgs(input, from), options);
    if (!toolSucceeded(tail)) return null;
    const read: unknown = JSON.parse(tail.stdout);
    const packets = isRecord(read) && Array.isArray(read.packets) ? read.packets : [];
    if (!packets.some(packet => isRecord(packet) && number(packet.pts_time) !== null)) return null;
    return measurementFromProbe({ ...facts, packets });
  } catch {
    return null;
  }
}
