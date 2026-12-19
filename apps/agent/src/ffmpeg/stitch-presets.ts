/**
 * Every FFmpeg invocation the stitcher makes, as a pure argument array.
 *
 * Pure because each flag here is a measurement rather than a preference (see
 * `specs/014-video-stitcher/research.md`), and a measurement that lives in a testable
 * function stays true. The two guards below are the ones that cost real time to discover:
 * a looped image shorter than one frame period hangs FFmpeg outright, and a screen muxed as
 * a single sample disappears at the join.
 */

import { orientationFilter, type ExifOrientation } from '../stitcher/exif.js';
import {
  STITCH_MIN_SCREEN_FRAMES,
  isHeldScreen,
  type ImageFitMode,
  type SourceProfile,
  type StitchScreenSegmentPlan
} from '@video-compressor/shared';
import { HELD_PICTURE_CRF, heldPictureEncoderArgs } from './held-picture.js';
import { imageAdaptationFilter, threadArgs } from './presets.js';

export class StitchArgumentError extends Error {
  readonly code = 'STITCH_ARGUMENT_INVALID';

  constructor(reason: string) {
    super(reason);
    this.name = 'StitchArgumentError';
  }
}

export function isStitchArgumentError(error: unknown): error is StitchArgumentError {
  return error instanceof StitchArgumentError;
}

/** Trims trailing zeroes so `20.033333` stays readable and `45` never becomes `45.000000`. */
function decimal(value: number, maximumFractionDigits = 6): string {
  return Number(value.toFixed(maximumFractionDigits)).toString();
}

const BASE = ['-hide_banner', '-nostdin', '-y'] as const;

/**
 * `-profile:v`, but only when the source's profile is one x264 can be asked for.
 *
 * `ffprobe` reports names like `Constrained Baseline`, `High 10` and `High 4:4:4 Predictive`;
 * passing those through verbatim is not a mismatch, it is an invalid argument, and FFmpeg
 * exits before encoding anything. Anything unrecognised is left to the encoder's own default,
 * which is what the segments were matched on before this flag existed.
 */
export function h264ProfileArgs(profile: string | null): string[] {
  const name = (profile ?? '').trim().toLowerCase();
  if (name === 'high') return ['-profile:v', 'high'];
  if (name === 'main') return ['-profile:v', 'main'];
  if (name === 'baseline' || name === 'constrained baseline') return ['-profile:v', 'baseline'];
  return [];
}

/**
 * Encoder settings copied from the source, so what we add carries the body's own header.
 *
 * A finished file is one video track holding four pieces — two screens, sometimes a rebuilt
 * head, and the copied body — and every H.264 stream carries a sequence parameter set that
 * says how to decode it. An MP4's sample description holds **one**. FFmpeg reads the ones
 * carried in-band and plays such a file correctly; QuickTime, Safari and most phone players
 * read the sample description and stop at the first piece that disagrees with it. That is a
 * file that looks fine here and freezes three seconds in for the person it was made for.
 *
 * The one field that is both ours to set and worth setting is the **level**: the source said
 * 4.0 and x264 chose 3.2 for its own smaller job, so a single track announced two different
 * decoder requirements. FFmpeg and Apple's own decoder both cope, but a level is exactly the
 * kind of thing a stricter player allocates its buffers from, and a track has no business
 * changing it halfway through. Two fields are left — a screen's reference count and its
 * picture order type, which x264 derives from having no B-frames and offers no switch for.
 */
export function h264MatchArgs(profile: SourceProfile): string[] {
  return [
    ...h264ProfileArgs(profile.profile),
    ...(profile.level ? ['-level:v', String(profile.level)] : [])
  ];
}

export interface ScreenVideoOptions {
  imagePath: string;
  output: string;
  profile: SourceProfile;
  screen: StitchScreenSegmentPlan;
  fitMode: ImageFitMode;
  threads?: number | null;
  /**
   * The picture's EXIF orientation (030). Applied here as an explicit filter with FFmpeg's
   * own autorotation switched off, so a phone photo stands the same way up on every build.
   */
  orientation?: ExifOrientation;
}

/**
 * One static screen, encoded to the body's own parameters.
 *
 * `in_range=full:out_range=tv` plus `-color_range tv` are not decoration: a photo decoded
 * from JPEG is full-range `yuvj420p`, and without the conversion the segment disagrees with
 * the body at the seam and the photo shifts colour.
 */
export function buildScreenVideoArgs(options: ScreenVideoOptions): string[] {
  const { screen, profile } = options;
  if (screen.frames < STITCH_MIN_SCREEN_FRAMES)
    throw new StitchArgumentError('SCREEN_NEEDS_AT_LEAST_TWO_SAMPLES');
  if (!(screen.frameRate > 0) || !(screen.durationSeconds > 0))
    throw new StitchArgumentError('SCREEN_DURATION_INVALID');
  // `-loop 1 -framerate F -t D` with D below one frame period never terminates.
  if (screen.durationSeconds * screen.frameRate < 1)
    throw new StitchArgumentError('SCREEN_SHORTER_THAN_ONE_FRAME');

  const fit = imageAdaptationFilter(profile.width, profile.height, options.fitMode).replace(
    'flags=lanczos',
    'flags=lanczos:in_range=full:out_range=tv'
  );
  const upright = orientationFilter(options.orientation ?? 1);
  return [
    ...BASE,
    ...threadArgs(options.threads ?? null),
    // The turn is read from the bytes and applied below; FFmpeg must neither apply it a second
    // time nor carry the picture's display matrix into the segment, where every player would.
    '-noautorotate',
    '-display_rotation',
    '0',
    '-loop',
    '1',
    '-framerate',
    decimal(screen.frameRate, 9),
    '-i',
    options.imagePath,
    '-t',
    decimal(screen.durationSeconds, 9),
    '-vf',
    // Older FFmpeg decoders attach JPEG orientation to each decoded frame even
    // with autorotation disabled. Do not let that matrix reach the MP4 after
    // the explicit pixel transform, or players rotate the upright picture twice.
    ['sidedata=mode=delete:type=DISPLAYMATRIX', upright, fit].filter(Boolean).join(','),
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    /*
     * One picture carries the whole screen, so its quality is asked for outright.
     *
     * Every frame after the first is an empty repeat (see `heldPictureEncoderArgs`), which
     * means nothing later improves on the first one. A held screen is looked at for as long
     * as it is held; a start screen is a frame or two beside moving video and keeps the
     * rate factor the head rebuild uses.
     */
    '-crf',
    String(isHeldScreen(screen.durationSeconds) ? HELD_PICTURE_CRF : 20),
    '-pix_fmt',
    profile.pixelFormat || 'yuv420p',
    ...h264MatchArgs(profile),
    '-color_range',
    'tv',
    /*
     * No B-frames. A static picture gains nothing from them, and the held screen is
     * assembled from its own repeats by stream copy, which needs decode order and
     * presentation order to be the same order.
     */
    '-bf',
    '0',
    // One keyframe at the front and none after, for as many frames as this run is given.
    '-g',
    String(Math.max(1, screen.frames)),
    ...heldPictureEncoderArgs(screen.frames),
    '-an',
    '-video_track_timescale',
    String(profile.videoTimescale),
    options.output
  ];
}

/**
 * The same screen in two steps, for a held screen of more than a couple of frames.
 *
 * `-loop 1` decodes the picture again for every frame it emits, and the cover/contain fit
 * runs Lanczos on every one of them: a Drive photo of twelve megapixels held at one frame a
 * second is a full decode and a full rescale per second of screen — measured at four to five
 * seconds per variation of a catalog. Here the picture is decoded, turned and fitted **once**,
 * written as one raw frame in the encoder's own pixel format, and that frame is looped into
 * exactly the encoder arguments `buildScreenVideoArgs` uses. The encoder sees the same pixels
 * at the same timestamps; only the repeated work is gone.
 */
export function buildScreenStillArgs(
  options: ScreenVideoOptions & { frameOutput: string }
): string[] {
  const single = buildScreenVideoArgs(options);
  const chain = single[single.indexOf('-vf') + 1];
  if (!chain) throw new StitchArgumentError('SCREEN_ARGUMENTS_UNEXPECTED');
  return [
    ...BASE,
    ...threadArgs(options.threads ?? null),
    '-noautorotate',
    '-display_rotation',
    '0',
    '-i',
    options.imagePath,
    '-frames:v',
    '1',
    '-vf',
    chain,
    '-pix_fmt',
    options.profile.pixelFormat || 'yuv420p',
    '-color_range',
    'tv',
    '-f',
    'rawvideo',
    options.frameOutput
  ];
}

/** Encodes the held screen from the one fitted frame `buildScreenStillArgs` wrote. */
export function buildScreenHoldArgs(options: ScreenVideoOptions & { framePath: string }): string[] {
  const single = buildScreenVideoArgs(options);
  const inputStart = single.indexOf('-noautorotate');
  const chainAt = single.indexOf('-vf') + 1;
  if (inputStart < 0 || chainAt < 1) throw new StitchArgumentError('SCREEN_ARGUMENTS_UNEXPECTED');
  const { profile, screen } = options;
  return [
    ...single.slice(0, inputStart),
    '-f',
    'rawvideo',
    '-pix_fmt',
    profile.pixelFormat || 'yuv420p',
    '-s',
    `${profile.width}x${profile.height}`,
    '-framerate',
    decimal(screen.frameRate, 9),
    '-color_range',
    'tv',
    '-stream_loop',
    '-1',
    '-i',
    options.framePath,
    '-t',
    decimal(screen.durationSeconds, 9),
    // The fitted frame already carries everything the chain did; only its square pixels must
    // be restated, because a raw frame has no aspect ratio of its own.
    '-vf',
    'setsar=1',
    ...single.slice(chainAt + 1)
  ];
}

export interface SilenceBankOptions {
  output: string;
  sampleRate: number;
  channels: number;
  bitrateKbps: number;
  seconds: number;
}

/**
 * The silence bank, cut once per (sample rate, channels) and reused for every screen.
 *
 * Raw ADTS rather than `.m4a`: an MP4 audio track carries the encoder's priming delay in an
 * edit list, and every segment sliced from such a bank started 21 ms late — an offset the
 * concat demuxer then baked into the timeline as a seam.
 */
export function buildSilenceBankArgs(options: SilenceBankOptions): string[] {
  if (!(options.seconds > 0)) throw new StitchArgumentError('SILENCE_BANK_LENGTH_INVALID');
  const layout = options.channels >= 2 ? 'stereo' : 'mono';
  return [
    ...BASE,
    '-f',
    'lavfi',
    '-i',
    `anullsrc=r=${options.sampleRate}:cl=${layout}`,
    '-t',
    decimal(options.seconds),
    '-c:a',
    'aac',
    '-b:a',
    `${options.bitrateKbps}k`,
    '-f',
    'adts',
    options.output
  ];
}

export interface SilenceSliceOptions {
  bankPath: string;
  aacFrames: number;
  output: string;
}

/**
 * Exactly N frames of silence.
 *
 * `-frames:a N`, never `-t D`: a duration returns the frame that *covers* it, so the audio
 * comes out longer than the picture it was supposed to match.
 */
export function buildSilenceSliceArgs(options: SilenceSliceOptions): string[] {
  if (!Number.isInteger(options.aacFrames) || options.aacFrames < 1)
    throw new StitchArgumentError('SILENCE_FRAME_COUNT_INVALID');
  return [
    ...BASE,
    '-i',
    options.bankPath,
    '-frames:a',
    String(options.aacFrames),
    '-c',
    'copy',
    '-f',
    'adts',
    options.output
  ];
}

/*
 * A movie timescale we choose, rather than one FFmpeg derives.
 *
 * Left alone, the muxer picks a timescale that can express both tracks exactly — for a held
 * screen at 15360 against 44.1 kHz audio that is 180,633,600 — and the movie duration then
 * needs 64 bits, so it writes version-1 `mvhd` and `elst` boxes. CoreAudio truncates that
 * edit list to 32 bits, which at such a timescale overflows after **twenty-four seconds**:
 * it then reads a forty-minute film as five seconds of valid audio and refuses the track
 * outright (`ExtAudioFileRead 'bada'`).
 *
 * The visible result was a re-stitched video that played with no sound at all in QuickTime,
 * Safari, Telegram and Finder's preview — while FFmpeg, which reads the tracks' own headers
 * and ignores the broken edit list, decoded it perfectly and reported nothing wrong. Every
 * check we had was an FFmpeg check.
 *
 * A thousand ticks a second is the muxer's own default elsewhere, keeps a forty-minute film
 * at 2.4 million units, and holds every box in 32 bits.
 */
const MOVIE_TIMESCALE = ['-movie_timescale', '1000'];

export interface SegmentMuxOptions {
  videoPath: string;
  audioPath: string | null;
  output: string;
  videoTimescale: number;
}

/** Joins a screen's picture and its silence into the segment the concat list will name. */
export function buildSegmentMuxArgs(options: SegmentMuxOptions): string[] {
  return [
    ...BASE,
    '-i',
    options.videoPath,
    ...(options.audioPath ? ['-i', options.audioPath] : []),
    '-c',
    'copy',
    '-video_track_timescale',
    String(options.videoTimescale),
    ...MOVIE_TIMESCALE,
    '-avoid_negative_ts',
    'make_zero',
    '-muxdelay',
    '0',
    '-muxpreload',
    '0',
    options.output
  ];
}

/**
 * The picture cut to `count` packets.
 *
 * `-frames:v` is the plain way, and it is also a limit on the sound: FFmpeg ends every other
 * stream of the output where the counted one ended, so silence added past the picture's last
 * packet never reaches the file (measured on 7.1: the same 25 905 audio frames whatever length
 * was asked for). A fitted sound has to outlast that packet, so there the extra packets are
 * dropped on their way to the muxer instead — the `noise` bitstream filter with nothing to add
 * and a drop rule on the packet index, which leaves the kept packets byte for byte the same.
 *
 * The rule has to be exactly zero for a kept packet: a negative value is not "keep" but "drop
 * at random, the likelier the nearer to zero", and `n - count` lost thirteen of the last
 * pictures that way. `floor(n / count)` is zero up to the count and positive from it on.
 */
function pictureCountArgs(count: number, fittedSound: number | null): string[] {
  return fittedSound === null
    ? ['-frames:v', String(count)]
    : ['-bsf:v', `noise=drop=floor(n/${count})`];
}

export interface BodyRemuxOptions {
  input: string;
  output: string;
  startSeconds: number;
  endSeconds: number;
  videoTimescale: number;
  /** The source's audio rate, so the one re-encode it takes is not a downgrade. */
  audioBitrateKbps?: number | null;
  /** The source's frame rate, which turns the range into an exact number of pictures. */
  frameRate: number;
  /**
   * The sound's own length, when it must differ from the range's by a fraction of a second:
   * the range's sound, then silence up to this (or cut at it when it is shorter).
   *
   * A copied picture ends on a packet, and the pictures that trail in presentation order end
   * two to four frames past the cut, so on a source with deep B-frames the picture outlasts
   * its sound by more than the join allows. The sound is being encoded here anyway, so it is
   * the sound that is made to fit — re-encoding the picture to move its end by 45 ms cost
   * 18 s on a 100 s body and 73 s on a nine-minute one (measured, M1). See `fitCopiedSound`.
   */
  audioSeconds?: number | null;
}

/**
 * The body, copied rather than encoded, with its timestamps zeroed.
 *
 * Zeroing matters as much as copying: a body with B-frames starts at a negative DTS, and
 * concatenating it after a screen made that the loudest complaint at the seam.
 */
export function buildBodyRemuxArgs(options: BodyRemuxOptions): string[] {
  if (!(options.endSeconds > options.startSeconds))
    throw new StitchArgumentError('BODY_RANGE_INVALID');
  const length = options.endSeconds - options.startSeconds;
  const sound = options.audioSeconds ?? null;
  // A fitted sound needs the picture cut by count: `-t` then bounds the sound alone.
  if (sound !== null && !(sound > 0 && Math.round(length * options.frameRate) > 0))
    throw new StitchArgumentError('BODY_SOUND_RANGE_INVALID');
  return [
    ...BASE,
    ...(options.startSeconds > 0 ? ['-ss', decimal(options.startSeconds)] : []),
    '-i',
    options.input,
    // A length, never an end time. With `-ss` as an input option FFmpeg counts `-to` from
    // the seek point rather than from the start of the file, and reading it the other way
    // produced a body twice as long as the plan promised — caught by the verification step,
    // which is precisely what that step is for.
    '-t',
    decimal(sound === null ? length : Math.max(length, sound)),
    /*
     * …and the picture is cut by counting pictures.
     *
     * A length alone overshoots: the copy stops on a packet boundary, and with B-frames the
     * frames that trail in presentation order come along too — measured at four to six frames
     * past the cut, which on a body that ends where an old photo card begins is four to six
     * frames of that card left in front of the new one. The source is refused unless its
     * frame rate is constant, so the range is a whole number of pictures and can be asked for
     * as one. Audio still follows `-t`.
     */
    ...(options.frameRate > 0
      ? pictureCountArgs(Math.round(length * options.frameRate), sound)
      : []),
    '-map',
    '0',
    '-c:v',
    'copy',
    /*
     * The audio is re-encoded, and only the audio.
     *
     * The screen's silence is AAC-LC, because that is what our encoder makes. A phone-shot
     * creative is very often HE-AAC, and joining the two puts two incompatible AAC
     * configurations in one track: CoreAudio reads the track description, meets frames it
     * does not fit, and refuses the whole track — a re-stitched video that plays with no
     * sound at all in QuickTime, Safari and Telegram. FFmpeg re-syncs per frame and never
     * noticed, so nothing we measured saw it.
     *
     * One AAC-LC generation on a body of seconds-to-minutes is the price of a track that
     * every player can read. The video is still copied, which is where the cost would be.
     */
    // Never the source's sound from past the cut: what is added is silence, as in recovery.
    ...(sound === null
      ? []
      : [
          '-af',
          `aresample=async=1:first_pts=0,atrim=end=${decimal(Math.min(length, sound))},apad=whole_dur=${decimal(sound)}`
        ]),
    ...bodyAudioArgs(options.audioBitrateKbps),
    '-video_track_timescale',
    String(options.videoTimescale),
    ...MOVIE_TIMESCALE,
    '-avoid_negative_ts',
    'make_zero',
    '-muxdelay',
    '0',
    '-muxpreload',
    '0',
    options.output
  ];
}

export interface HeadReencodeOptions {
  input: string;
  output: string;
  startSeconds: number;
  endSeconds: number;
  profile: SourceProfile;
  crf?: number;
  threads?: number | null;
  /**
   * Fill the sound to the picture's length with silence (and from the start, when the source's
   * sound begins late). Only the whole-body recovery asks for it: its result has to pass the
   * track check that sent it there, and a source whose sound is shorter than its picture failed
   * it every time (production 2026-11-24, BODY_RECOVERY_VERIFICATION_FAILED on one creative).
   */
  padAudio?: boolean;
}

/** What the body's audio is rebuilt as, wherever it is rebuilt. See {@link buildBodyRemuxArgs}. */
export function bodyAudioArgs(bitrateKbps: number | null | undefined): string[] {
  return ['-c:a', 'aac', '-b:a', `${Math.max(128, Math.round(bitrateKbps ?? 128))}k`];
}

export interface BodySoundOptions {
  /** The prepared body. Never the output: a prepared body can be a link into the cache. */
  input: string;
  output: string;
  /** What the sound becomes: AAC-LC at this rate, mono (1) or stereo (anything else). */
  sampleRate: number;
  channels: number;
  audioBitrateKbps?: number | null;
  videoTimescale: number;
}

/** The muxing half every rebuilt body shares, so its picture lands where the copy put it. */
function bodySoundOutputArgs(options: BodySoundOptions): string[] {
  if (!(options.sampleRate > 0)) throw new StitchArgumentError('BODY_SOUND_RATE_INVALID');
  return [
    ...bodyAudioArgs(options.audioBitrateKbps),
    '-profile:a',
    'aac_low',
    '-ar',
    String(options.sampleRate),
    '-ac',
    String(options.channels === 1 ? 1 : 2),
    '-video_track_timescale',
    String(options.videoTimescale),
    ...MOVIE_TIMESCALE,
    '-avoid_negative_ts',
    'make_zero',
    '-muxdelay',
    '0',
    '-muxpreload',
    '0',
    options.output
  ];
}

/**
 * The body again, with its sound rebuilt as plain AAC-LC and its picture copied.
 *
 * For a body whose sound cannot share a track with our silence as it is — 5.1, another codec,
 * another AAC object type (see `audio-normalize.ts`). Only the first video and the first audio
 * stream go through: those are the two the join carries.
 *
 * `skipSamples` drops that many decoded samples from the front. A body our own encoder made
 * opens with one frame of encoder delay, and encoding it again would put a second one in front
 * of it: the sound would stay where it is against the picture, but the body would begin a
 * frame earlier and the join would hold the screen before it that much longer.
 */
export function buildBodySoundArgs(options: BodySoundOptions & { skipSamples?: number }): string[] {
  const skip = options.skipSamples ?? 0;
  if (!Number.isInteger(skip) || skip < 0) throw new StitchArgumentError('BODY_SOUND_SKIP_INVALID');
  return [
    ...BASE,
    '-i',
    options.input,
    '-map',
    '0:v:0',
    '-map',
    '0:a:0',
    '-c:v',
    'copy',
    ...(skip > 0 ? ['-af', `atrim=start_sample=${skip}`] : []),
    ...bodySoundOutputArgs(options)
  ];
}

/**
 * The body again, with silence for exactly as long as its picture lasts.
 *
 * For a body that has no sound between screens that do: the joined track would otherwise stop
 * where the body begins. The silence is given its length at the source (`d=`), never by `-t` or
 * `-shortest`, which would also be a limit on the copied picture.
 */
export function buildBodySilenceArgs(options: BodySoundOptions & { seconds: number }): string[] {
  if (!(options.seconds > 0)) throw new StitchArgumentError('BODY_SILENCE_LENGTH_INVALID');
  const layout = options.channels === 1 ? 'mono' : 'stereo';
  return [
    ...BASE,
    '-i',
    options.input,
    '-f',
    'lavfi',
    '-i',
    `anullsrc=r=${options.sampleRate}:cl=${layout}:d=${decimal(options.seconds)}`,
    '-map',
    '0:v:0',
    '-map',
    '1:a:0',
    '-c:v',
    'copy',
    ...bodySoundOutputArgs(options)
  ];
}

/**
 * The one bounded exception to "never re-encode": the stretch between a cut point that is
 * not on a keyframe and the next keyframe.
 *
 * A copy cannot begin mid-GOP, and real creatives have keyframes only every eight seconds or
 * so with none at the boundary. Audio is still copied — only the picture has the problem.
 */
export function buildHeadReencodeArgs(options: HeadReencodeOptions): string[] {
  if (!(options.endSeconds > options.startSeconds))
    throw new StitchArgumentError('HEAD_RANGE_INVALID');
  const { profile } = options;
  return [
    ...BASE,
    ...threadArgs(options.threads ?? null),
    '-ss',
    decimal(options.startSeconds),
    '-i',
    options.input,
    // A length, for the same reason as the remux above.
    '-t',
    decimal(options.endSeconds - options.startSeconds),
    '-map',
    '0',
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    String(options.crf ?? 20),
    '-pix_fmt',
    profile.pixelFormat || 'yuv420p',
    ...h264MatchArgs(profile),
    '-fps_mode',
    'cfr',
    /*
     * The sound is rebuilt here too, and it has to be.
     *
     * The head is joined to a body whose audio is AAC-LC, and copying leaves it as whatever
     * the source was — HE-AAC on a phone-shot creative. One track, two AAC configurations,
     * and CoreAudio refuses the whole thing: measured on a sixteen-second body as
     * `ExtAudioFileRead failed ('bada')`, with FFmpeg reading it perfectly throughout. The
     * head is seconds long and its picture is being re-encoded anyway; its sound costs
     * nothing beside that.
     */
    ...(options.padAudio ? ['-af', 'aresample=async=1:first_pts=0,apad'] : []),
    ...bodyAudioArgs(profile.audioBitrateKbps),
    '-video_track_timescale',
    String(profile.videoTimescale),
    ...MOVIE_TIMESCALE,
    '-avoid_negative_ts',
    'make_zero',
    '-muxdelay',
    '0',
    '-muxpreload',
    '0',
    options.output
  ];
}

/**
 * A second of each track to a chunk of the file.
 *
 * Left to itself the muxer alternates the tracks sample by sample, and every such run is a
 * chunk with a row in two tables of the index. A result with a 52-minute held screen — 188 865
 * pictures, 147 553 sound frames — was 295 104 chunks and 3.57 MB of index, 2.1 MB of it those
 * two tables; grouped by the second it is 6 296 chunks and 1.46 MB. That index is sent with
 * every variation of every catalog.
 *
 * Only where the samples lie in the file changes. They are the same bytes with the same
 * timestamps, flags and order within their track: the packet tables and the encoded-frame
 * checksums of a grouped file and an ungrouped one are equal.
 *
 * Off unless a caller asks (`groupSamples`): a file grouped this way has not been seen in
 * Facebook on its own, so a result is laid out the way release 1.8.1 laid it out.
 */
export const GROUPED_SAMPLES = ['-chunk_duration', '1000000'] as const;

export interface ConcatOptions {
  listPath: string;
  output: string;
  /** Ask FFmpeg for machine-readable progress on stdout while it joins. */
  progress?: boolean;
  /** Write a second of each track to a chunk (see GROUPED_SAMPLES). Off unless asked. */
  groupSamples?: boolean;
}

export interface RemovalCopyOptions {
  /** The prepared body, which is the whole result when the screens are taken away. */
  input: string;
  output: string;
  /** Ask FFmpeg for machine-readable progress on stdout while it copies. */
  progress?: boolean;
  /** Write a second of each track to a chunk (see GROUPED_SAMPLES). Off unless asked. */
  groupSamples?: boolean;
}

/**
 * Removing the stitching: the prepared body is the result, copied out rather than used in
 * place, so the cached body is never the file that gets renamed away.
 */
export function buildRemovalCopyArgs(options: RemovalCopyOptions): string[] {
  return [
    ...BASE,
    '-i',
    options.input,
    '-map',
    '0',
    '-c',
    'copy',
    ...(options.groupSamples ? GROUPED_SAMPLES : []),
    '-movflags',
    '+faststart',
    ...(options.progress ? ['-progress', 'pipe:1', '-nostats'] : []),
    options.output
  ];
}

/**
 * The join: the concat demuxer straight into MP4 with `-c copy`.
 *
 * Measured against the folk-standard MPEG-TS intermediate, which produced corrupt packets, a
 * wrong duration and 21 decode errors on the same inputs. This route produced none, and the
 * muxer carries the segments' differing parameter sets in-band under one sample description.
 */
export function buildConcatArgs(options: ConcatOptions): string[] {
  return [
    ...BASE,
    '-f',
    'concat',
    '-safe',
    '0',
    '-i',
    options.listPath,
    '-map',
    '0',
    '-c',
    'copy',
    ...MOVIE_TIMESCALE,
    ...(options.groupSamples ? GROUPED_SAMPLES : []),
    '-movflags',
    '+faststart',
    // Machine-readable progress on stdout, so the join — the longest part of a
    // stitch by far — can be watched instead of guessed at. `-nostats` silences
    // the human version of the same thing on stderr.
    ...(options.progress ? ['-progress', 'pipe:1', '-nostats'] : []),
    options.output
  ];
}

/**
 * The FFconcat list.
 *
 * The demuxer's own quoting rule: a single-quoted path ends the quote, escapes the quote,
 * and opens a new one. A path with an apostrophe in it is ordinary on macOS, so this is a
 * correctness requirement rather than a nicety.
 */
export function concatListContents(
  paths: readonly string[],
  durations: readonly (number | null)[] = []
): string {
  if (paths.length === 0) throw new StitchArgumentError('CONCAT_LIST_EMPTY');
  if (durations.length > 0 && durations.length !== paths.length)
    throw new StitchArgumentError('CONCAT_DURATIONS_INVALID');
  return `${paths
    .map((value, index) => {
      const duration = durations[index];
      if (
        duration !== null &&
        duration !== undefined &&
        !(Number.isFinite(duration) && duration > 0)
      )
        throw new StitchArgumentError('CONCAT_DURATION_INVALID');
      const file = `file '${value.replaceAll("'", "'\\''")}'`;
      return duration === null || duration === undefined
        ? file
        : `${file}\nduration ${decimal(duration, 9)}`;
    })
    .join('\n')}\n`;
}

/*
 * A tail made from a video (086).
 *
 * The recipe is the screen's own — H.264 at the body's size, rate, pixel format and timescale —
 * with the one change a moving picture needs: a rate cap instead of a held picture's quality
 * ask. 280 kbit/s keeps fifty minutes near 105 MB even for a moving picture (measured 16.12:
 * a 300 kbit/s cap gave 302 kbit/s, 113 MB for fifty minutes, over the ~110 MB a tail may cost
 * a space). The constants live here, in one place, because the cache key and the arguments must
 * never disagree about them.
 */
export const TAIL_VIDEO_CRF = 32;
export const TAIL_VIDEO_MAXRATE_KBPS = 280;
export const TAIL_VIDEO_BUFSIZE_KBPS = 560;
/** Bumped whenever the arguments below change what a fitted file contains. */
export const TAIL_FIT_VERSION = 3;
/**
 * A fitted file covers at most this many seconds of the video, whatever the tail's length: a
 * longer tail repeats it by stream copy (every repeat starts on an IDR frame). The encode is
 * the slow part of a video tail (a cold 600 s cover took ~3.5 minutes, a warm run 70 s), and
 * the cover is what it costs; so 10 and 60 minutes share one file and one encode of 300 s.
 */
export const TAIL_COVER_SECONDS = 300;

/** The shape of the body a tail has to match. */
export interface TailVideoTarget {
  width: number;
  height: number;
  frameRate: number;
  pixelFormat: string;
  colorRange: 'tv' | 'pc' | 'unknown';
  videoTimescale: number;
  profile?: string | null;
  level?: number | null;
}

/** 29.97 is 30000/1001, and `fps=29.97` would drift by a frame in about 33 minutes. */
export function exactFrameRate(rate: number): string {
  const ntsc = (rate * 1001) / 1000;
  if (Math.abs(ntsc - Math.round(ntsc)) < 0.002 && Math.round(ntsc) !== rate)
    return `${Math.round(ntsc) * 1000}/1001`;
  return decimal(rate, 9);
}

export interface TailVideoFitOptions {
  /** A path or the reader's local URL. */
  input: string;
  output: string;
  target: TailVideoTarget;
  fitMode: ImageFitMode;
  coverSeconds: number;
  threads?: number | null;
}

/** The video, read for `coverSeconds` and encoded once to the body's shape, without sound. */
export function buildTailVideoFitArgs(options: TailVideoFitOptions): string[] {
  const { target } = options;
  if (!(options.coverSeconds > 0) || !(target.frameRate > 0))
    throw new StitchArgumentError('TAIL_VIDEO_COVER_INVALID');
  const fit = imageAdaptationFilter(target.width, target.height, options.fitMode).replace(
    'flags=lanczos',
    'flags=lanczos:out_range=tv'
  );
  const pixelFormat = target.pixelFormat || 'yuv420p';
  return [
    ...BASE,
    ...threadArgs(options.threads ?? null),
    '-t',
    decimal(options.coverSeconds, 3),
    '-i',
    options.input,
    '-map',
    '0:v:0',
    '-an',
    '-sn',
    '-dn',
    '-vf',
    [fit, `fps=${exactFrameRate(target.frameRate)}`, `format=${pixelFormat}`, 'setsar=1'].join(','),
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    String(TAIL_VIDEO_CRF),
    '-maxrate',
    `${TAIL_VIDEO_MAXRATE_KBPS}k`,
    '-bufsize',
    `${TAIL_VIDEO_BUFSIZE_KBPS}k`,
    '-pix_fmt',
    pixelFormat,
    ...h264ProfileArgs(target.profile ?? null),
    ...(target.level ? ['-level:v', String(target.level)] : []),
    '-color_range',
    'tv',
    // No B-frames: cutting the end by stream copy is then exact to the frame.
    '-bf',
    '0',
    '-g',
    String(Math.max(1, Math.round(target.frameRate * 2))),
    // A scene cut closer to the last keyframe than x264's default minimum interval is coded as a
    // plain I frame, which the mp4 still lists as a sync sample. Joined behind the body, a player
    // or a transcoder that seeks to one decodes garbage (6 seeks in 60, measured 19.12). With a
    // minimum of one frame every sync sample is an IDR frame.
    '-keyint_min',
    '1',
    '-video_track_timescale',
    String(target.videoTimescale),
    '-movflags',
    '+faststart',
    options.output
  ];
}

export interface TailVideoCutOptions {
  /** A fitted file, or an FFconcat list of it repeated when `loop` is set. */
  input: string;
  loop: boolean;
  output: string;
  frames: number;
  videoTimescale: number;
}

/** Exactly `frames` pictures of a fitted file, by stream copy. */
export function buildTailVideoCutArgs(options: TailVideoCutOptions): string[] {
  if (!(options.frames >= 1)) throw new StitchArgumentError('TAIL_VIDEO_FRAMES_INVALID');
  return [
    ...BASE,
    ...(options.loop ? ['-f', 'concat', '-safe', '0'] : []),
    '-i',
    options.input,
    '-map',
    '0:v:0',
    '-an',
    '-c:v',
    'copy',
    '-frames:v',
    String(Math.trunc(options.frames)),
    '-video_track_timescale',
    String(options.videoTimescale),
    options.output
  ];
}
