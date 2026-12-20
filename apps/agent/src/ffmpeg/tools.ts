import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { executableName } from '../platform/platform.js';
import { probeExecutable, type ExecutableProbe } from '../platform/probe.js';

const bundledRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../runtime/bin'
);
export const ffmpegPath =
  process.env.FFMPEG_PATH ??
  (process.env.PACKAGED_APP === '1'
    ? path.join(bundledRoot, executableName('ffmpeg'))
    : executableName('ffmpeg'));
export const ffprobePath =
  process.env.FFPROBE_PATH ??
  (process.env.PACKAGED_APP === '1'
    ? path.join(bundledRoot, executableName('ffprobe'))
    : executableName('ffprobe'));

export type MediaToolName = 'ffmpeg' | 'ffprobe';

export class MediaToolUnavailableError extends Error {
  readonly code = 'MEDIA_TOOL_UNAVAILABLE';

  constructor(
    readonly tool: MediaToolName,
    readonly causeCode: string | null = null
  ) {
    super(`${tool.toUpperCase()}_UNAVAILABLE${causeCode ? ` (${causeCode})` : ''}`);
    this.name = 'MediaToolUnavailableError';
  }
}

export function isMediaToolUnavailableError(error: unknown): error is MediaToolUnavailableError {
  return error instanceof MediaToolUnavailableError;
}

/** Whether the tool starts, and what stopped it when it does not. */
export function probeMediaTool(command: string): Promise<ExecutableProbe> {
  return probeExecutable(command, ['-version']);
}

export async function commandExists(command: string): Promise<boolean> {
  return (await probeMediaTool(command)).runnable;
}

export interface MediaInfo {
  duration: number | null;
  videoDuration: number | null;
  width: number | null;
  height: number | null;
  frameRate: number | null;
  /** Present only when packet timing proves the moving cadence rather than a header average. */
  measuredBodyFrameRate?: number | null;
  /**
   * What the container declares the stream's rate to be, as opposed to its average.
   *
   * The two differ whenever a file deliberately holds a picture: a final image held for half
   * an hour drags the average down to a couple of frames a second while the moving part is
   * still thirty. This is a fallback when packet timing cannot prove the body rate;
   * measuredBodyFrameRate takes precedence when it is available.
   */
  nominalFrameRate: number | null;
  /**
   * The declared rate to the last digit (`60000/1001` is 59.94005994..., not 59.94). The two above
   * are rounded to three places; a frame grid that is counted on over minutes must not be.
   */
  exactFrameRate?: number | null;
  /** When the video's first picture is shown, in seconds: a cut or a phone file may not start at 0. */
  videoStartTime?: number | null;
  bitrate: number | null;
  codec: string | null;
  formatName: string | null;
  hasAudio: boolean;
  audioCodec: string | null;
  audioDuration: number | null;
  audioBitrate: number | null;
  audioSampleRate: number | null;
  audioChannels: number | null;
  audioLayout: string | null;
}

const emptyMedia: MediaInfo = {
  duration: null,
  videoDuration: null,
  width: null,
  height: null,
  frameRate: null,
  nominalFrameRate: null,
  bitrate: null,
  codec: null,
  formatName: null,
  hasAudio: false,
  audioCodec: null,
  audioDuration: null,
  audioBitrate: null,
  audioSampleRate: null,
  audioChannels: null,
  audioLayout: null
};

export async function probeMedia(inputPath: string, command = ffprobePath): Promise<MediaInfo> {
  const data = await probeJson(
    [
      '-v',
      'error',
      '-show_entries',
      'stream=codec_type,width,height,start_time,avg_frame_rate,r_frame_rate,bit_rate,codec_name,duration,sample_rate,channels,channel_layout:stream_tags=rotate:stream_side_data=rotation:format=duration,bit_rate,format_name',
      '-of',
      'json',
      inputPath
    ],
    command
  );
  if (!data) return { ...emptyMedia };

  const streams = Array.isArray(data.streams) ? data.streams : [];
  const video = streams.find(stream => stream?.codec_type === 'video') ?? {};
  const audio = streams.find(stream => stream?.codec_type === 'audio') ?? null;
  const duration = positiveNumber(data.format?.duration);
  const videoDuration = positiveNumber(video.duration) ?? duration;
  const streamBitrate = positiveNumber(video.bit_rate);
  const formatBitrate = positiveNumber(data.format?.bit_rate);
  const codedWidth = positiveNumber(video.width);
  const codedHeight = positiveNumber(video.height);
  const rotation = normalizedRotation(
    video.side_data_list?.find((entry: Record<string, unknown>) => entry.rotation !== undefined)
      ?.rotation ?? video.tags?.rotate
  );
  const rotated = rotation === 90 || rotation === 270;
  const nominal = parseFrameRate(video.r_frame_rate);
  const average = parseFrameRate(video.avg_frame_rate);
  const differs = nominal && average && Math.abs(nominal - average) / nominal > 0.01;
  // With only one moving frame, both header rates can describe the held tail.
  const sparseHeader = nominal !== null && nominal < 1 && (videoDuration ?? 0) > 4;
  const bodyRate =
    (differs || sparseHeader) && nominal
      ? await probeBodyFrameRate(inputPath, nominal, command)
      : null;

  return {
    duration,
    videoDuration,
    width: rotated ? codedHeight : codedWidth,
    height: rotated ? codedWidth : codedHeight,
    // The average includes sparse held screens and cannot time individual body frames.
    frameRate: bodyRate ?? average ?? nominal,
    ...(bodyRate !== null ? { measuredBodyFrameRate: bodyRate } : {}),
    nominalFrameRate: parseFrameRate(video.r_frame_rate) ?? parseFrameRate(video.avg_frame_rate),
    exactFrameRate:
      parseFrameRate(video.r_frame_rate, false) ?? parseFrameRate(video.avg_frame_rate, false),
    videoStartTime: finiteNumber(video.start_time),
    bitrate: streamBitrate ?? formatBitrate,
    codec: nonEmptyString(video.codec_name),
    formatName: nonEmptyString(data.format?.format_name),
    hasAudio: Boolean(audio),
    audioCodec: audio ? nonEmptyString(audio.codec_name) : null,
    audioDuration: audio ? (positiveNumber(audio.duration) ?? duration) : null,
    audioBitrate: audio ? positiveNumber(audio.bit_rate) : null,
    audioSampleRate: audio ? positiveNumber(audio.sample_rate) : null,
    audioChannels: audio ? positiveNumber(audio.channels) : null,
    audioLayout: audio ? nonEmptyString(audio.channel_layout) : null
  };
}

/** Read the moving cadence when sparse screens make whole-file rates misleading.
 * r_frame_rate can itself be a common multiple (e.g. 120 for a 30 fps body).
 * Use packet spacing, and snap back to that exact rational divisor when it agrees.
 */
export async function probeBodyFrameRate(
  inputPath: string,
  nominal: number,
  command = ffprobePath
): Promise<number | null> {
  const rates: number[] = [];
  // Later windows avoid a leading still. A sub-second creative can finish
  // before every one of them, so inspect its opening only as a fallback.
  for (const start of [3, 15, 45, 0]) {
    if (start === 0 && rates.length > 0) break;
    const data = await probeJson(
      [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-read_intervals',
        `${start}%+4`,
        '-show_entries',
        'packet=pts_time,duration_time',
        '-of',
        'json',
        inputPath
      ],
      command
    );
    const packets: unknown[] = Array.isArray(data?.packets) ? data.packets : [];
    if (start === 0) {
      const sparseRate = heldPacketCadence(packets);
      if (sparseRate !== null) {
        rates.push(sparseRate);
        continue;
      }
    }
    const times = packets
      .flatMap(packet => {
        if (!packet || typeof packet !== 'object' || !('pts_time' in packet)) return [];
        const value = Number(packet.pts_time);
        return Number.isFinite(value) ? [value] : [];
      })
      .sort((a, b) => a - b);
    const gaps = times
      .slice(1)
      .map((time, index) => time - times[index]!)
      .filter(gap => gap > 0)
      .sort((a, b) => a - b);
    if (gaps.length < 5) continue;
    const median = gaps[Math.floor(gaps.length / 2)]!;
    if (!gaps.slice(1, -1).every(gap => Math.abs(gap - median) / median <= 0.02)) continue;
    rates.push(1 / median);
  }
  if (!rates.length) return null;
  const measured = Math.max(...rates);
  const exact = nominal / Math.max(1, Math.round(nominal / measured));
  return Math.abs(exact - measured) / measured <= 0.01 ? exact : measured;
}

/** A short moving body between sparse holds, proven by packet durations and spacing. */
export function heldPacketCadence(packets: readonly unknown[]): number | null {
  const numeric = (value: unknown) =>
    typeof value === 'number' || (typeof value === 'string' && value.trim() !== '')
      ? Number(value)
      : Number.NaN;
  const timings = packets.map(packet => {
    if (!packet || typeof packet !== 'object') return null;
    const entry = packet as { pts_time?: unknown; duration_time?: unknown };
    const time = numeric(entry.pts_time);
    const duration = numeric(entry.duration_time);
    return Number.isFinite(time) && Number.isFinite(duration) && duration > 0
      ? { time, duration }
      : null;
  });
  if (timings.length < 2 || timings.some(entry => entry === null)) return null;
  const ordered = timings.filter(entry => entry !== null).sort((a, b) => a.time - b.time);
  const period = ordered.reduce((minimum, entry) => Math.min(minimum, entry.duration), Infinity);
  const fast = ordered.map(entry => Math.abs(entry.duration - period) / period <= 0.02);
  if (!ordered.some(entry => entry.duration >= period * 10)) return null;
  if (ordered.some((entry, index) => !fast[index] && entry.duration < period * 10)) return null;
  const first = fast.indexOf(true);
  const last = fast.lastIndexOf(true);
  if (fast.slice(first, last + 1).some(value => !value)) return null;
  if (first === last && last === ordered.length - 1) return null;
  for (let index = 0; index < ordered.length - 1; index++) {
    const current = ordered[index]!;
    const gap = ordered[index + 1]!.time - current.time;
    if (Math.abs(gap - current.duration) / current.duration > 0.02) return null;
  }
  const rate = 1 / period;
  return Number.isFinite(rate) ? rate : null;
}

/**
 * The concat demuxer starts the next file after the previous container's duration. An MP4
 * copied from B-frames can claim to end *before* its last video packet is presented. If the
 * next segment is a sparse end screen, its first keyframe then overlaps that body packet and
 * is discarded; the next screen frame can be eleven seconds away. Read packet timestamps
 * rather than trusting the container header at this seam.
 */
export async function concatSegmentDuration(inputPath: string): Promise<number | null> {
  const data = await probeJson([
    '-v',
    'error',
    '-select_streams',
    'v:0',
    '-show_entries',
    'packet=pts_time,duration_time:format=duration',
    '-of',
    'json',
    inputPath
  ]);
  const container = Number(data?.format?.duration);
  const packets: unknown[] = Array.isArray(data?.packets) ? data.packets : [];
  let lastPictureEnd = -Infinity;
  for (const packet of packets) {
    if (!packet || typeof packet !== 'object' || !('pts_time' in packet)) continue;
    const pts = Number(packet.pts_time);
    const duration = 'duration_time' in packet ? Number(packet.duration_time) : 0;
    if (Number.isFinite(pts) && Number.isFinite(duration) && duration >= 0) {
      lastPictureEnd = Math.max(lastPictureEnd, pts + duration);
    }
  }
  return Number.isFinite(container) && container > 0 && Number.isFinite(lastPictureEnd)
    ? Math.max(container, lastPictureEnd)
    : null;
}

export interface ImageInfo {
  width: number;
  height: number;
  codec: string;
  frames: number | null;
}

export async function probeImage(
  inputPath: string,
  command = ffprobePath,
  options: { countFrames?: boolean } = {}
): Promise<ImageInfo | null> {
  // `nb_frames` is a container's claim and animated WebP makes none; counting decodes the
  // file, which is what a 50 MB ceiling makes affordable when the caller asks for it (030).
  const data = await probeJson(
    [
      '-v',
      'error',
      ...(options.countFrames ? ['-count_frames'] : []),
      '-select_streams',
      'v:0',
      '-show_entries',
      `stream=width,height,codec_name,nb_frames${options.countFrames ? ',nb_read_frames' : ''}:stream_tags=rotate:stream_side_data=rotation`,
      '-of',
      'json',
      inputPath
    ],
    command
  );
  const stream = Array.isArray(data?.streams) ? data.streams[0] : null;
  const width = positiveNumber(stream?.width);
  const height = positiveNumber(stream?.height);
  const codec = nonEmptyString(stream?.codec_name);
  const frames = positiveNumber(stream?.nb_read_frames) ?? positiveNumber(stream?.nb_frames);
  const rotation = normalizedRotation(
    stream?.side_data_list?.find((entry: Record<string, unknown>) => entry.rotation !== undefined)
      ?.rotation ?? stream?.tags?.rotate
  );
  const rotated = rotation === 90 || rotation === 270;
  return width && height && codec
    ? {
        width: rotated ? height : width,
        height: rotated ? width : height,
        codec,
        frames
      }
    : null;
}

/**
 * How long a duration probe may take before it is given up on.
 *
 * Reading a container header is milliseconds; a probe still running after half a minute is
 * blocked on a volume that has gone away, and a job that waits on it never leaves
 * `analyzing`. A probe that fails is not fatal — the progress bar just stays indeterminate.
 */
const PROBE_TIMEOUT_MS = 30_000;

export async function probeDuration(
  inputPath: string,
  timeoutMs = PROBE_TIMEOUT_MS
): Promise<number | null> {
  return new Promise(resolve => {
    let child;
    try {
      child = spawn(
        ffprobePath,
        [
          '-v',
          'error',
          '-show_entries',
          'format=duration',
          '-of',
          'default=noprint_wrappers=1:nokey=1',
          inputPath
        ],
        { shell: false }
      );
    } catch {
      // A binary the system refuses to launch throws from spawn itself rather
      // than emitting 'error' (see platform/probe.ts); unknown duration is the
      // same answer this gives for a tool that failed any other way.
      resolve(null);
      return;
    }
    let output = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve(null);
    }, timeoutMs);
    timer.unref();
    child.stdout.on('data', data => {
      output += data;
    });
    child.on('error', () => {
      clearTimeout(timer);
      resolve(null);
    });
    child.on('close', code => {
      clearTimeout(timer);
      const value = Number.parseFloat(output.trim());
      resolve(code === 0 && Number.isFinite(value) && value > 0 ? value : null);
    });
  });
}

async function probeJson(
  args: string[],
  command = ffprobePath
): Promise<Record<string, any> | null> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      return await runProbeJson(command, args);
    } catch (error) {
      if (!isMediaToolUnavailableError(error) || attempt === 1) throw error;
      await new Promise(resolve => setTimeout(resolve, 150));
    }
  }
  return null;
}

/**
 * ffprobe's standard output as text, or null when it exited with an error.
 *
 * For the probes whose answer is a table rather than a document — packet hashes, packet
 * sizes — where JSON would be several times the bytes for nothing.
 */
export function probeText(args: string[], command = ffprobePath): Promise<string | null> {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(command, args, { shell: false });
    } catch (error) {
      // Same throw-instead-of-emit path as everywhere else spawn is called; the
      // caller expects the typed error, not a raw ErrnoException.
      const causeCode =
        error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
          ? error.code
          : null;
      reject(new MediaToolUnavailableError('ffprobe', causeCode));
      return;
    }
    let output = '';
    let settled = false;
    child.stdout.on('data', data => {
      output += data;
    });
    // Never read, never left to fill: a full stderr pipe stops the tool mid-write.
    child.stderr.resume();
    child.on('error', error => {
      if (settled) return;
      settled = true;
      const causeCode = 'code' in error && typeof error.code === 'string' ? error.code : null;
      reject(new MediaToolUnavailableError('ffprobe', causeCode));
    });
    child.on('close', code => {
      if (settled) return;
      settled = true;
      resolve(code === 0 ? output : null);
    });
  });
}

function runProbeJson(command: string, args: string[]): Promise<Record<string, any> | null> {
  return probeText(args, command).then(output => {
    if (output === null) return null;
    try {
      return JSON.parse(output) as Record<string, any>;
    } catch {
      return null;
    }
  });
}

function parseFrameRate(value: unknown, round = true): number | null {
  const [numerator, denominator] = String(value ?? '')
    .split('/')
    .map(Number);
  if (
    !Number.isFinite(numerator) ||
    !Number.isFinite(denominator) ||
    numerator <= 0 ||
    denominator <= 0
  ) {
    return null;
  }
  return round ? Math.round((numerator / denominator) * 1000) / 1000 : numerator / denominator;
}

function finiteNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

/** How far the rounded rate of a measured cadence may be from a divisor of the declared one, as a share. */
const EXACT_RATE_SNAP = 1e-4;

/**
 * The frame rate a finished video is counted on (088): what its moving part runs at, not the
 * average a held tail drags down, and to the last digit when the file declares it so
 * (30000/1001 stays 29.97002997, not 29.97). The scan, the page and the render all read this.
 */
export function gridFrameRate(media: MediaInfo): number | null {
  const rate = media.measuredBodyFrameRate ?? media.nominalFrameRate ?? media.frameRate;
  if (!rate || !Number.isFinite(rate) || rate <= 0) return null;
  const declared = media.exactFrameRate;
  if (declared && Number.isFinite(declared) && declared > 0) {
    // The measured or rounded rate is the declared one or a whole share of it (a 120 header over a 30 body).
    const divisor = Math.max(1, Math.round(declared / rate));
    const snapped = declared / divisor;
    if (Math.abs(snapped - rate) / rate <= EXACT_RATE_SNAP) return snapped;
  }
  return rate;
}

function positiveNumber(value: unknown): number | null {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null;
}

function normalizedRotation(value: unknown) {
  const number = Number(value);
  return Number.isFinite(number) ? ((Math.round(number) % 360) + 360) % 360 : 0;
}
