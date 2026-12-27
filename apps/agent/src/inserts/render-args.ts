/**
 * The FFmpeg command line for an inserts video: one pass, no intermediate files.
 *
 * Input 0 is the voiceover video; each insert is its own input, already seeked to the
 * chosen piece (`-ss` before `-i` is a fast keyframe seek, then an exact decode). Every
 * insert is moved to its slot, cut to the output's frames, fitted to the frame of the main video
 * (cover + centre crop), given its zoom and laid over the main picture only for that slot. The
 * hook is one more picture laid over the first seconds, on top of everything. The voiceover's
 * sound runs unchanged, from the first frame to the last. Captions, when present, are laid over
 * last as one stream of pictures (see `captionConcatScript`), then the whole thing is encoded once.
 *
 * Where one insert ends and the next begins is one frame of the output, counted once for both:
 * an insert cut to its own length instead ends a frame or two early, and the speaker blinks there.
 *
 * One pass opens every insert at once, and each open clip costs some 27 threads and 45 MB: a long
 * video with hundreds of them is past what a computer gives one process. Such a video is made in
 * pieces (`insertPieces`), each a pass of its own over its part of the same frame grid, in the time
 * of the whole video; they are joined without encoding again, and the sound is laid under them once.
 */

import { cropRows } from '../reinsert/strip.js';
import type {
  BurnedCaptions,
  CaptionFrameRef,
  InsertFrame,
  InsertPlacement
} from '@video-compressor/shared';
import { insertBlurShare, insertZoomExpression } from '@video-compressor/shared';
import { threadArgs } from '../ffmpeg/presets.js';

export interface InsertRenderInput extends InsertPlacement {
  /** Absolute path of the clip on disk. */
  clipPath: string;
  /** The clip has a sound track; without one there is nothing to mix whatever its volume. */
  hasAudio?: boolean;
}

/**
 * Whether a clip's own sound is part of the output: it has one and was given a volume above
 * zero. A clip with no volume stays silent, as inserts always were; the web sends the gain it
 * wants (the lane's mute already folded in).
 */
export const clipIsAudible = (clip: { volume?: number; hasAudio?: boolean }): boolean =>
  clip.hasAudio === true && gainOf(clip.volume, 0) > 0;
function gainOf(value: number | undefined, fallback: number) {
  return Number.isFinite(value) ? Math.min(2, Math.max(0, value as number)) : fallback;
}

export interface InsertRenderOptions {
  mainPath: string;
  outputPath: string;
  /** The main video's frame; inserts are fitted to it. */
  width: number;
  height: number;
  frameRate: number;
  hasAudio: boolean;
  inserts: readonly InsertRenderInput[];
  /**
   * The ffconcat script of the caption pictures, relative to the process's working directory.
   *
   * Relative on purpose: the run sets its cwd to the folder holding the script and its
   * pictures, so no Windows path (`C:\…`) has to survive the concat demuxer's quoting.
   */
  captionsScript?: string | null;
  /** What the script says, for a video made in pieces: each piece reads its own part of it. */
  captionRefs?: readonly CaptionFrameRef[];
  /** The hook clip, already chosen; see `InsertHookSettings`. */
  hook?: InsertRenderHook | null;
  /** Background music under the whole output, looped when shorter. */
  music?: InsertRenderMusic | null;
  /** Gain on the voiceover; 1 leaves it as it is. */
  voiceVolume?: number;
  crf: number;
  /**
   * 088, replacing the inserts of a finished video. The grid is the video's own (`frameRate` is
   * `fps`, never rounded), every clip is silent, the video's sound is copied when nothing touches
   * it, and the captions burned into the old inserts come in as a raw RGBA stream on stdin
   * (`captions`; see `reinsertBand` and `caption-pump.ts`). Absent: the command is what it was.
   */
  reinsert?: {
    fps: number;
    captions: BurnedCaptions | null;
    /**
     * Bits per second of the finished video's picture, when known. Only libx264 uses it, to fence its peak
     * (see `reinsertTargetBitrate`).
     */
    sourceBitrate?: number | null;
    /**
     * VideoToolbox only: the quality fitted to this video (see `reinsert-quality.ts`), between
     * `REINSERT_VIDEOTOOLBOX_FLOOR` and `REINSERT_VIDEOTOOLBOX_QUALITY`. Absent: the latter.
     */
    quality?: number | null;
    /**
     * The video's sound codec, when known. What an mp4 cannot hold as it is (PCM, Vorbis...) is
     * encoded to AAC; absent or unknown, the sound is copied as before (see `audioCopies`).
     */
    audioCodec?: string | null;
    /**
     * Whole frames of the grid the finished video's first picture is shown at (a cut file or a
     * phone's does not start at 0). The places were counted from that first picture, so the
     * run has moved every placement by this much; the caption reader, which counts from the
     * first picture too, takes it back (see `reinsertFirstFrame`).
     */
    startFrames?: number | null;
  };
  /** x264 preset. `medium` keeps a one-minute video around real time on a laptop. */
  preset?: string;
  threads?: number | null;
}

/** The hook clip's picture over the voiceover's first `durationMs`; its sound only with a volume. */
export interface InsertRenderHook {
  path: string;
  /** Gain on the hook clip's own sound; absent or 0 keeps it silent. */
  volume?: number;
  hasAudio?: boolean;
  durationMs: number;
  /** Where the hook stands in the picture; absent, it fills the frame. */
  frame?: InsertFrame;
  /** How blurred it is, percent (see `insertBlurShare`). */
  blur?: number;
  /** Where in the hook clip to start; hooks usually start at 0. */
  offsetMs: number;
}

export interface InsertRenderMusic {
  path: string;
  /** Gain on the track; background music usually sits around 0.1–0.3. */
  volume: number;
  /** Where in the track to start (from its note). */
  offsetMs: number;
  /** The whole output's length: the looped track is cut to it and faded out at its end. */
  outputMs: number;
}

/** The music's fade-out at the very end, so the video does not stop mid-note. */
export const INSERT_MUSIC_FADE_MS = 1200;

const even = (value: number) => Math.max(2, Math.round(value / 2) * 2);
const seconds = (ms: number) => (ms / 1000).toFixed(3);

/**
 * The zoom: the clip is cut to the frame's shape, each frame is rescaled to a size that grows or
 * shrinks with time, and the centre is cut back to the frame. The time is the output's, which
 * the picture is moved to before: `startMs` is where it begins.
 *
 * `zoompan` is built for still pictures and steps on video; `crop` cannot change its size per
 * frame. It also learns its input's size once, at the start: an offset made from `iw` and `ih`
 * stays where the first frame put it while the picture grows under it, and the zoom slides off
 * the centre (half a frame, in a combo zoom). So the offset is the scale's own formula. `exact`
 * lets an offset be odd; rounded to even, the centre trembles by a pixel.
 */
export function zoomFilter(
  zoom: InsertPlacement['zoom'],
  width: number,
  height: number,
  durationMs: number,
  startMs = 0
): string | null {
  if (zoom === 'none') return null;
  const duration = Math.max(0.1, durationMs / 1000).toFixed(3);
  const factor = insertZoomExpression(zoom, `clip((t-${seconds(startMs)})/${duration},0,1)`);
  const zoomed = (side: number) => `trunc(${side}*${factor}/2)*2`;
  return [
    `crop=w='min(iw,ih*${width}/${height})':h='min(ih,iw*${height}/${width})':exact=1`,
    `scale=w='${zoomed(width)}':h='${zoomed(height)}':eval=frame:flags=bicubic`,
    `crop=${width}:${height}:x='(${zoomed(width)}-${width})/2':y='(${zoomed(height)}-${height})/2':exact=1`
  ].join(',');
}

/** A picture laid over the main video from one moment of the output to another. */
interface Laid {
  startMs: number;
  endMs: number;
  zoom?: InsertPlacement['zoom'];
  frame?: InsertFrame;
  blur?: number;
}

/** The first frame of the output at or after a moment: the one a picture is first seen on. */
export const frameAt = (ms: number, fps: number) => Math.ceil((ms * fps) / 1000 - 1e-6);

/** The size of the box a clip fills: the frame's, or the frame's scaled, and even either way. */
function boxOf(width: number, height: number, frame?: InsertFrame): [number, number] {
  return frame ? [even(width * frame.scale), even(height * frame.scale)] : [width, height];
}

/** The deviation FFmpeg blurs with, pixels: a stronger blur is made on a smaller picture. */
const BLUR_WORKING_SIGMA = 4;

/**
 * The blur of a clip already cut to its box (`insertBlurShare` of the box's short side), the same
 * as the preview's. `gblur` alone repeats the edge pixels and a browser fades them out; here the
 * clip is blurred with clear space round it and divided by what of it is left, as the preview's
 * filter does, so the edges are whole and equal in both. In YUV with 16 bits: nothing is
 * converted, and a wide blur has no steps.
 */
function blurFilter(width: number, height: number, percent: number | undefined): string[] {
  const sigma = insertBlurShare(percent) * Math.min(width, height);
  if (sigma <= 0) return [];
  const factor = Math.min(1, BLUR_WORKING_SIGMA / sigma);
  const small = factor < 1;
  const [w, h] = small
    ? [Math.max(2, Math.round(width * factor)), Math.max(2, Math.round(height * factor))]
    : [width, height];
  const [across, down] = [(sigma * w) / width, (sigma * h) / height];
  const pad = Math.ceil(3.5 * Math.max(across, down)) + 1;
  return [
    ...(small ? [`scale=${w}:${h}:flags=area`] : []),
    'format=yuva444p16le',
    `pad=${w + 2 * pad}:${h + 2 * pad}:${pad}:${pad}:color=black@0`,
    `gblur=sigma=${across.toFixed(4)}:sigmaV=${down.toFixed(4)}:steps=5`,
    'unpremultiply=inplace=1',
    `crop=${w}:${h}:${pad}:${pad}`,
    ...(small ? [`scale=${width}:${height}:flags=bicubic`] : [])
  ];
}

/** A clip moved to its time, its frames those of the output, and fitted to the output's size. */
function laidChain(width: number, height: number, fps: number, laid: Laid): string {
  const { startMs, endMs, zoom = 'none' } = laid;
  // The clip is made the size of its box straight away; the frame's own size only when it has none.
  const [boxWidth, boxHeight] = boxOf(width, height, laid.frame);
  const first = frameAt(startMs, fps);
  return [
    ...(startMs > 0 ? [`setpts=PTS+${seconds(startMs)}/TB`] : []),
    `fps=${fps}:start_time=${(first / fps).toFixed(6)}`,
    // The rest of the input is let go before it is scaled.
    `trim=end_frame=${Math.max(1, frameAt(endMs, fps) - first)}`,
    // One scale, straight from the original to the size shown; the crop after it gives the rest
    // of the graph the output dimensions always.
    zoomFilter(zoom, boxWidth, boxHeight, endMs - startMs, startMs) ??
      `scale=${boxWidth}:${boxHeight}:force_original_aspect_ratio=increase,crop=${boxWidth}:${boxHeight}`,
    ...blurFilter(boxWidth, boxHeight, laid.blur),
    'setsar=1',
    'format=yuv420p'
  ].join(',');
}

/** Shown on its own frames only: the edges stand between two frames, so neither is in doubt. */
function laidOver(width: number, height: number, fps: number, laid: Laid): string {
  const { startMs, endMs, frame } = laid;
  const [from, to] = [startMs, endMs].map(ms => ((frameAt(ms, fps) - 0.5) / fps).toFixed(4));
  // A clip that ran out a moment early holds its last picture, as it does in the preview.
  // A box smaller or larger than the frame is placed by its centre; what passes the edge is cut.
  const place = frame
    ? (([w, h]) =>
        `x=${Math.round((width - w) / 2 + frame.x * width)}:` +
        `y=${Math.round((height - h) / 2 + frame.y * height)}:`)(boxOf(width, height, frame))
    : '';
  return `overlay=${place}eof_action=repeat:enable='between(t,${from},${to})'`;
}

/**
 * The output frames a picture is shown on: from the first at or after its start to the first at
 * or after its end, which is not part of it. The same edges `laidOver` turns into `enable`.
 */
export function laidFrameSpan(
  fps: number,
  laid: Pick<Laid, 'startMs' | 'endMs'>
): { first: number; last: number } {
  return { first: frameAt(laid.startMs, fps), last: frameAt(laid.endMs, fps) };
}

/** The frame spans of every picture laid over the voiceover: inserts, then the hook. */
export function laidFrameSpans(options: InsertRenderOptions): { first: number; last: number }[] {
  const fps = gridRate(options);
  const spans = options.inserts.map(insert => laidFrameSpan(fps, insert));
  if (options.hook) spans.push(laidFrameSpan(fps, { startMs: 0, endMs: options.hook.durationMs }));
  return spans;
}

/** The output frame the first picture of the finished video lands on (0 for most files). */
export function reinsertFirstFrame(options: InsertRenderOptions): number {
  const frames = options.reinsert?.startFrames;
  return frames && Number.isFinite(frames) && frames > 0 ? Math.round(frames) : 0;
}

/** The grid the graph runs on: the given rate as it is, 30 only when there is none. */
const gridRate = (options: InsertRenderOptions) =>
  Number.isFinite(options.frameRate) && options.frameRate > 0 ? options.frameRate : 30;

/**
 * The strip of the main video the caption layer is made of, and where it lies back: full width,
 * rows `[top, top + height)`. The scale is the graph's own on `[0:v]`, so the rows are the same.
 */
export function reinsertBand(
  options: InsertRenderOptions
): { width: number; fullHeight: number; top: number; height: number } | null {
  const captions = options.reinsert?.captions;
  if (!captions) return null;
  return {
    width: even(options.width),
    fullHeight: even(options.height),
    top: captions.top,
    height: captions.bottom - captions.top
  };
}

/**
 * The second FFmpeg, which only reads: the strip of the main video on the output's grid as raw
 * RGB, frame after frame, to its stdout. The graph's own `scale` and `fps`, then the crop.
 */
export function buildCaptionReaderArgs(
  options: InsertRenderOptions,
  piece?: InsertPiece
): string[] {
  const band = reinsertBand(options);
  if (!band) throw new Error('no caption band to read');
  const scale = `scale=${band.width}:${band.fullHeight}`;
  return [
    '-hide_banner',
    '-nostdin',
    '-v',
    'error',
    ...threadArgs(options.threads ?? null),
    ...(piece ? pieceWindowArgs(options, piece) : []),
    '-i',
    options.mainPath,
    '-an',
    '-vf',
    `${piece ? pieceGrid(options, piece, scale) : `${scale},fps=${gridRate(options)}`},` +
      cropRows(band.width, band.height, band.top),
    '-pix_fmt',
    'rgb24',
    '-f',
    'rawvideo',
    'pipe:1'
  ];
}

/** A video with no more inserts than this is made in one pass, as it always was. */
export const INSERTS_ONE_PASS = 40;
/** ...and one with more in pieces of at most this many: some 1.2 GB and 700 threads at a time. */
export const INSERTS_PER_PIECE = 24;
/** The main video is read from this long before a piece, so its first frame is surely there. */
const PIECE_LEAD_SECONDS = 2;

/** Frames `[first, last)` of the output; the last piece has no `last` and goes on to the end. */
export interface InsertPiece {
  first: number;
  last: number | null;
}

/**
 * The pieces of a long video, with the inserts of each; one piece when it is made in one pass.
 * A cut is where an insert begins, so no insert (and not the hook) is ever in two pieces.
 */
export function insertPieces(
  options: InsertRenderOptions,
  onePass = INSERTS_ONE_PASS,
  perPiece = INSERTS_PER_PIECE
): (InsertPiece & { inserts: InsertRenderInput[] })[] {
  const fps = gridRate(options);
  const ordered = [...options.inserts].sort((a, b) => a.startMs - b.startMs);
  const pieces: (InsertPiece & { inserts: InsertRenderInput[] })[] = [
    { first: 0, last: null, inserts: [] }
  ];
  if (ordered.length <= onePass) return [{ ...pieces[0]!, inserts: ordered }];
  const hookEnd = options.hook ? frameAt(options.hook.durationMs, fps) : 0;
  for (const insert of ordered) {
    const open = pieces.at(-1)!;
    const at = frameAt(insert.startMs, fps);
    if (open.inserts.length >= perPiece && at > open.first && at >= hookEnd) {
      open.last = at;
      pieces.push({ first: at, last: null, inserts: [insert] });
    } else open.inserts.push(insert);
  }
  return pieces;
}

/** Whole seconds, so that a frame's time is the same number however the video is read. */
const pieceSeek = (options: InsertRenderOptions, piece: InsertPiece) =>
  Math.max(0, Math.floor(piece.first / gridRate(options)) - PIECE_LEAD_SECONDS);

/** Input options of the main video that read only what a piece needs. */
function pieceWindowArgs(options: InsertRenderOptions, piece: InsertPiece): string[] {
  const from = pieceSeek(options, piece);
  return [
    ...(from > 0 ? ['-ss', String(from)] : []),
    ...(piece.last === null
      ? []
      : ['-t', (piece.last / gridRate(options) - from + PIECE_LEAD_SECONDS).toFixed(3)])
  ];
}

/** The main video on the frames of a piece, in the time of the whole video. */
function pieceGrid(options: InsertRenderOptions, piece: InsertPiece, scale: string): string {
  const fps = gridRate(options);
  const from = pieceSeek(options, piece);
  return [
    // Rounded: `setpts` cuts off, and one tick less moves a frame that stands between two.
    ...(from > 0 ? [`setpts=round(PTS+${from}/TB)`] : []),
    scale,
    `fps=${fps}:start_time=${(piece.first / fps).toFixed(6)}`,
    ...(piece.last === null ? [] : [`trim=end_frame=${piece.last - piece.first}`])
  ].join(',');
}

/** The whole millisecond a piece's caption script begins at. */
export const pieceCaptionsMs = (options: InsertRenderOptions, piece: InsertPiece) =>
  Math.floor((piece.first * 1000) / gridRate(options));

/** The part of a caption track a piece shows, counted from `pieceCaptionsMs`. */
export function pieceCaptionRefs(
  options: InsertRenderOptions,
  piece: InsertPiece
): CaptionFrameRef[] {
  const from = pieceCaptionsMs(options, piece);
  const to = piece.last === null ? Infinity : Math.ceil((piece.last * 1000) / gridRate(options));
  return (options.captionRefs ?? [])
    .filter(ref => ref.endMs > from && ref.startMs < to)
    .map(ref => ({
      ...ref,
      startMs: Math.max(from, ref.startMs) - from,
      endMs: Math.min(to, ref.endMs) - from
    }));
}

/** Where the sound of a piece's clips begins: with the hook at 0, else with its first audible clip. */
export function pieceSoundMs(options: InsertRenderOptions): number {
  if (options.hook && clipIsAudible(options.hook)) return 0;
  const starts = options.inserts.filter(clipIsAudible).map(insert => Math.round(insert.startMs));
  return starts.length ? Math.min(...starts) : 0;
}

/** Input index of the hook clip: after the main video and every insert. */
const hookInput = (options: InsertRenderOptions) => options.inserts.length + 1;
/** Input index of the music: after the hook, when there is one. */
const musicInput = (options: InsertRenderOptions) =>
  options.inserts.length + 1 + (options.hook ? 1 : 0);
/** Input index of the caption pictures: the last input. */
const captionsInput = (options: InsertRenderOptions) =>
  musicInput(options) + (options.music ? 1 : 0);
/** Input index of the caption layer's stream (088): after the caption pictures, when there are any. */
const layerInput = (options: InsertRenderOptions) =>
  captionsInput(options) + (options.captionsScript ? 1 : 0);
const gain = gainOf;

/** In a replaced video every clip is silent: its sound is the video's own. */
function silenced(options: InsertRenderOptions): InsertRenderOptions {
  if (!options.reinsert) return options;
  return {
    ...options,
    inserts: options.inserts.map(insert => ({ ...insert, hasAudio: false })),
    hook: options.hook ? { ...options.hook, hasAudio: false } : options.hook
  };
}

/** The voice at its own gain and the music under it: the sound before any clip's own. */
function voiceAndMusic(
  chains: string[],
  options: InsertRenderOptions,
  voiceInput: number,
  music: number
): string | null {
  let audio: string | null = options.hasAudio ? `${voiceInput}:a:0` : null;

  // Voice and music: the voice track at its own gain, the music looped, cut to the output,
  // faded out and laid under it. normalize=0 keeps both at the gains the timeline set.
  const voiceGain = gain(options.voiceVolume, 1);
  if (audio && voiceGain !== 1) {
    chains.push(`[${audio}]volume=${voiceGain.toFixed(3)}[voice]`);
    audio = '[voice]';
  }
  const track = options.music;
  if (track && track.outputMs > 0) {
    const total = seconds(track.outputMs);
    const fade = Math.min(INSERT_MUSIC_FADE_MS, track.outputMs / 2);
    chains.push(
      `[${music}:a:0]atrim=duration=${total},asetpts=PTS-STARTPTS,` +
        `aresample=48000,aformat=channel_layouts=stereo,volume=${gain(track.volume, 0.2).toFixed(3)},` +
        `afade=t=out:st=${seconds(track.outputMs - fade)}:d=${seconds(fade)}[music]`
    );
    if (audio) {
      const voice = audio.replace(/^\[|\]$/g, '');
      chains.push(
        `[${voice}]aresample=48000,aformat=channel_layouts=stereo[voicemix];` +
          `[voicemix][music]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[mixed]`
      );
      audio = '[mixed]';
    } else {
      audio = '[music]';
    }
  }
  return audio;
}

/**
 * The clips' own sound: each insert's, delayed to its slot (counted from `fromMs`), and the
 * hook's. Only clips with a sound track and a volume above zero get here; their inputs were
 * opened without `-an`. Answers the labels.
 */
function clipSounds(chains: string[], options: InsertRenderOptions, fromMs = 0): string[] {
  const extras: string[] = [];
  options.inserts.forEach((insert, index) => {
    if (!clipIsAudible(insert)) return;
    const length = insert.endMs - insert.startMs;
    const delay = Math.round(insert.startMs - fromMs);
    chains.push(
      `[${index + 1}:a:0]atrim=duration=${seconds(length)},asetpts=PTS-STARTPTS,` +
        `aresample=48000,aformat=channel_layouts=stereo,volume=${gain(insert.volume, 0).toFixed(3)},` +
        `adelay=${delay}|${delay}[ia${index}]`
    );
    extras.push(`[ia${index}]`);
  });
  const hook = options.hook;
  if (hook && clipIsAudible(hook)) {
    chains.push(
      `[${hookInput(options)}:a:0]atrim=duration=${seconds(hook.durationMs)},asetpts=PTS-STARTPTS,` +
        `aresample=48000,aformat=channel_layouts=stereo,volume=${gain(hook.volume, 0).toFixed(3)}[hooka]`
    );
    extras.push('[hooka]');
  }
  return extras;
}

/** Lays the clips' sound over what there is; the voice, when there is one, sets the length. */
function mixedWith(chains: string[], audio: string | null, extras: readonly string[]) {
  if (!extras.length) return audio;
  if (audio) {
    chains.push(
      `[${audio.replace(/^\[|\]$/g, '')}]aresample=48000,aformat=channel_layouts=stereo[basemix];` +
        `[basemix]${extras.join('')}amix=inputs=${extras.length + 1}:duration=first:dropout_transition=0:normalize=0[clipmix]`
    );
    return '[clipmix]';
  }
  if (extras.length === 1) return extras[0]!;
  chains.push(
    `${extras.join('')}amix=inputs=${extras.length}:duration=longest:dropout_transition=0:normalize=0[clipmix]`
  );
  return '[clipmix]';
}

/**
 * The graph of a whole video, or of one piece of it. A piece runs in the time of the whole video:
 * only its base is another (the frames of the piece alone), and at the end it is moved to zero.
 */
export function buildInsertsFilterGraph(
  rawOptions: InsertRenderOptions,
  piece?: InsertPiece
): {
  graph: string;
  videoLabel: string;
  audioLabel: string | null;
} {
  const options = silenced(rawOptions);
  const width = even(options.width);
  const height = even(options.height);
  const fps = gridRate(options);
  const chains: string[] = [
    piece
      ? `[0:v]${pieceGrid(options, piece, `scale=${width}:${height},setsar=1`)},format=yuv420p[base]`
      : `[0:v]scale=${width}:${height},setsar=1,fps=${fps},format=yuv420p[base]`
  ];
  let current = 'base';
  const lay = (input: number, label: string, laid: Laid) => {
    chains.push(`[${input}:v]${laidChain(width, height, fps, laid)}[${label}]`);
    chains.push(`[${current}][${label}]${laidOver(width, height, fps, laid)}[${label}o]`);
    current = `${label}o`;
  };

  options.inserts.forEach((insert, index) => lay(index + 1, `i${index}`, insert));
  const hook = options.hook;
  if (hook)
    lay(hookInput(options), 'hookv', {
      startMs: 0,
      endMs: hook.durationMs,
      frame: hook.frame,
      blur: hook.blur
    });

  const audio = piece
    ? mixedWith(chains, null, clipSounds(chains, options, pieceSoundMs(options)))
    : mixedWith(
        chains,
        voiceAndMusic(chains, options, 0, musicInput(options)),
        clipSounds(chains, options)
      );

  if (options.captionsScript) {
    // Each picture is one frame at its segment's start; the overlay holds it until the next.
    // The stream is full-frame RGBA, so it is laid at 0:0, and its last (clear) picture is
    // repeated to the end of the video.
    const moved = piece ? `setpts=PTS+${seconds(pieceCaptionsMs(options, piece))}/TB,` : '';
    chains.push(`[${captionsInput(options)}:v]${moved}scale=${width}:${height},format=rgba[caps]`);
    chains.push(
      `[${current}][caps]overlay=0:0:format=auto:eof_action=repeat,format=yuv420p[captioned]`
    );
    current = 'captioned';
  }
  const band = reinsertBand(options);
  if (band) {
    // The layer is as long as the video and clear outside the clips, so it needs no `enable`.
    // Last of all, on top of the clips, the hook and the old pictures' captions alike.
    let layer = `${layerInput(options)}:v`;
    if (piece) {
      // Its pictures are the piece's frames, one for one; its clock counts them.
      chains.push(`[${layer}]setpts=PTS+${piece.first}[layer]`);
      layer = 'layer';
    }
    chains.push(
      `[${current}][${layer}]overlay=0:${band.top}:format=auto` +
        // Its first picture is delayed when the video's is: the video then ends with the layer, not a frame after.
        `${!piece && reinsertFirstFrame(options) > 0 ? ':shortest=1' : ''},format=yuv420p[layered]`
    );
    current = 'layered';
  }
  if (piece) {
    // Cut once more here: a layer that outlasts the base makes the overlay repeat its last frame,
    // and one frame too many is one that stands in the next piece's place.
    const cut = piece.last === null ? '' : `trim=end_frame=${piece.last - piece.first},`;
    chains.push(`[${current}]${cut}setpts=PTS-STARTPTS[piece]`);
    current = 'piece';
  }
  return { graph: chains.join(';'), videoLabel: current, audioLabel: audio };
}

/** Sound codecs an mp4 holds and every player plays, so a replaced video keeps them as they are. */
const MP4_COPYABLE_AUDIO = new Set(['aac', 'mp3']);

/** Whether the video's sound can go into the new mp4 untouched; unknown is taken to be yes. */
export function audioCopies(codec: string | null | undefined): boolean {
  return !codec || MP4_COPYABLE_AUDIO.has(codec.toLowerCase());
}

export type InsertEncoder = 'libx264' | 'h264_videotoolbox';

/** The fixed VideoToolbox quality of a replaced video (the usual render uses 72): measured on two real videos, 60 is the lowest that keeps every frame outside the places at 40 dB or more. */
export const REINSERT_VIDEOTOOLBOX_QUALITY = 60;
/** ...and the lowest a video that was pressed hard may be fitted to: on a real one it keeps the presenter at 40.3 dB. */
export const REINSERT_VIDEOTOOLBOX_FLOOR = 50;
/** The VideoToolbox quality of a replaced video: the fitted one inside the range, else the fixed one. */
export function reinsertVideoToolboxQuality(fitted: number | null | undefined): number {
  if (fitted === null || fitted === undefined || !Number.isFinite(fitted))
    return REINSERT_VIDEOTOOLBOX_QUALITY;
  return Math.round(
    Math.max(REINSERT_VIDEOTOOLBOX_FLOOR, Math.min(REINSERT_VIDEOTOOLBOX_QUALITY, fitted))
  );
}
/** libx264 only: the target bitrate of a replaced video is this much above its source's. */
export const REINSERT_BITRATE_FACTOR = 1.25;
/** The x264 fence never goes below this, bits per second: under it a picture falls apart. */
export const REINSERT_BITRATE_MIN = 1_500_000;
/** ...and never above this: more is weight for catalogs and storage that no eye can tell apart. */
export const REINSERT_BITRATE_MAX = 16_000_000;
/** The peak of libx264 may reach this many targets: 1.2 cost 2 dB on fast motion (38.5 dB), 3 costs nothing... */
const REINSERT_MAXRATE_FACTOR = 3;
/** ...and its rate buffer holds this many targets' worth of a second. */
const REINSERT_BUFSIZE_FACTOR = 2.4;

/** Bits per second x264 may peak around for a replaced video; null: the source's is not known. */
export function reinsertTargetBitrate(sourceBitrate: number | null | undefined): number | null {
  if (!sourceBitrate || !Number.isFinite(sourceBitrate) || sourceBitrate <= 0) return null;
  const target = sourceBitrate * REINSERT_BITRATE_FACTOR;
  return Math.round(Math.max(REINSERT_BITRATE_MIN, Math.min(REINSERT_BITRATE_MAX, target)));
}

function encoderArgs(options: InsertRenderOptions, encoder: InsertEncoder): string[] {
  if (options.reinsert) {
    if (encoder === 'libx264') {
      const target = reinsertTargetBitrate(options.reinsert.sourceBitrate);
      return [
        '-c:v',
        encoder,
        '-preset',
        options.preset ?? 'medium',
        '-crf',
        String(options.crf),
        // x264 holds the quality on motion by itself; the fence only keeps a peak from running away.
        ...(target === null
          ? []
          : [
              '-maxrate',
              String(Math.round(target * REINSERT_MAXRATE_FACTOR)),
              '-bufsize',
              String(Math.round(target * REINSERT_BUFSIZE_FACTOR))
            ])
      ];
    }
    // A quality, never a bitrate: VideoToolbox's rate control starves fast motion (35 dB at
    // +25 % size on a hands-and-money clip), where quality 60 keeps 40 dB. The quality is 60
    // unless the video itself was measured to hold its picture at less (`reinsert-quality.ts`).
    return [
      '-c:v',
      encoder,
      '-allow_sw',
      '0',
      '-q:v',
      String(reinsertVideoToolboxQuality(options.reinsert.quality)),
      '-g',
      '240'
    ];
  }
  if (encoder === 'libx264') {
    return ['-c:v', encoder, '-preset', options.preset ?? 'medium', '-crf', String(options.crf)];
  }

  // VideoToolbox has no x264 CRF. Its constant-quality scale is matched to the Studio
  // default: q 62 looks like x264 CRF 23 at about the same size, ~2 steps per CRF step.
  const quality = Math.max(35, Math.min(90, Math.round(62 + (23 - options.crf) * 2)));
  // Without -g FFmpeg asks for a key frame every 12 frames and VideoToolbox obeys:
  // the file grew more than threefold. libx264 keeps its own, far longer, interval.
  return ['-c:v', encoder, '-allow_sw', '0', '-q:v', String(quality), '-g', '240'];
}

/** The hook's and the inserts' inputs, each already seeked to its chosen part. */
function clipInputs(options: InsertRenderOptions): string[] {
  const inputs: string[] = [];
  for (const insert of options.inserts) {
    const length = insert.endMs - insert.startMs;
    // Never looped: a clip shorter than its slot just ends (the run shortens the slot first).
    if (insert.clipOffsetMs > 0) inputs.push('-ss', seconds(insert.clipOffsetMs));
    // A little past the slot so the last frame is never missing; the graph cuts it exactly.
    inputs.push('-t', seconds(length + 500), ...(clipIsAudible(insert) ? [] : ['-an']), '-i');
    inputs.push(insert.clipPath);
  }
  if (options.hook) {
    if (options.hook.offsetMs > 0) inputs.push('-ss', seconds(options.hook.offsetMs));
    inputs.push(
      '-t',
      seconds(options.hook.durationMs + 500),
      ...(clipIsAudible(options.hook) ? [] : ['-an']),
      '-i',
      options.hook.path
    );
  }
  return inputs;
}

function musicInputs(music: InsertRenderMusic | null | undefined): string[] {
  if (!music) return [];
  return [
    // Looped from the start: a short track simply goes round again ("одразу по колу").
    '-stream_loop',
    '-1',
    ...(music.offsetMs > 0 ? ['-ss', seconds(music.offsetMs)] : []),
    '-vn',
    '-i',
    music.path
  ];
}

/** The caption layer as it comes in on stdin; `first`: its first picture is shown that many frames in. */
function layerInputs(options: InsertRenderOptions, first: number): string[] {
  const band = reinsertBand(options);
  if (!band) return [];
  return [
    ...(first > 0 ? ['-itsoffset', (first / gridRate(options)).toFixed(6)] : []),
    '-f',
    'rawvideo',
    '-pix_fmt',
    'rgba',
    '-video_size',
    `${band.width}x${band.height}`,
    '-framerate',
    String(gridRate(options)),
    '-i',
    'pipe:0'
  ];
}

const captionInputs = (options: InsertRenderOptions) =>
  options.captionsScript ? ['-f', 'concat', '-i', options.captionsScript] : [];

const opening = (options: InsertRenderOptions, stdin: boolean) => [
  '-hide_banner',
  // The caption layer arrives on stdin; with `-nostdin` the pipe would be closed at once.
  ...(stdin ? [] : ['-nostdin']),
  '-y',
  ...threadArgs(options.threads ?? null)
];
const ending = (output: string) => [
  '-map_metadata',
  '-1',
  '-movflags',
  '+faststart',
  '-progress',
  'pipe:1',
  '-nostats',
  output
];
const AAC = ['-c:a', 'aac', '-b:a', '128k'];

/** Maps the sound: the voiceover untouched (no gain, no music, no clip sound) is copied, not encoded again. */
function soundArgs(options: InsertRenderOptions, label: string | null, untouched: string) {
  if (!label) return [];
  const copied =
    options.reinsert && label === untouched && audioCopies(options.reinsert.audioCodec);
  return ['-map', label, ...(copied ? ['-c:a', 'copy'] : AAC)];
}

export function buildInsertsFfmpegArgs(
  rawOptions: InsertRenderOptions,
  encoder: InsertEncoder = 'libx264'
): string[] {
  const options = silenced(rawOptions);
  const { graph, videoLabel, audioLabel } = buildInsertsFilterGraph(options);
  return [
    ...opening(options, reinsertBand(options) !== null),
    '-i',
    options.mainPath,
    ...clipInputs(options),
    ...musicInputs(options.music),
    ...captionInputs(options),
    // The layer's first picture is the video's first, which may be shown some frames in.
    ...layerInputs(options, reinsertFirstFrame(options)),
    '-filter_complex',
    graph,
    '-map',
    `[${videoLabel}]`,
    ...soundArgs(options, audioLabel, '0:a:0'),
    ...encoderArgs(options, encoder),
    '-pix_fmt',
    'yuv420p',
    ...ending(options.outputPath)
  ];
}

/**
 * The command with its graph read from a file. Windows takes no command line over 32,767
 * characters, and the graph alone passes that at some twenty zoomed inserts: the export of a
 * three-minute montage could not even be started there.
 */
export function graphFromFile(
  args: readonly string[],
  file: string
): { args: string[]; graph: string | null } {
  const at = args.indexOf('-filter_complex');
  if (at < 0) return { args: [...args], graph: null };
  return {
    args: [...args.slice(0, at), '-/filter_complex', file, ...args.slice(at + 2)],
    graph: args[at + 1]!
  };
}

/** The files of a piece, named by plain relative names in the run's own working folder. */
export const pieceFiles = (index: number) => ({
  video: `piece-${index}.mp4`,
  sound: `piece-${index}.wav`,
  captions: `piece-${index}.ffconcat`
});
export const PIECES_SCRIPT = 'pieces.ffconcat';

/**
 * One piece: its picture alone, encoded as the whole video would be, and the sound of its clips,
 * when any is heard, in a file of its own.
 */
export function buildPieceArgs(
  rawOptions: InsertRenderOptions,
  piece: InsertPiece,
  index: number,
  encoder: InsertEncoder
): string[] {
  const options = silenced(rawOptions);
  const files = pieceFiles(index);
  const { graph, videoLabel, audioLabel } = buildInsertsFilterGraph(options, piece);
  return [
    ...opening(options, reinsertBand(options) !== null),
    ...pieceWindowArgs(options, piece),
    '-an',
    '-i',
    options.mainPath,
    ...clipInputs(options),
    ...captionInputs(options),
    ...layerInputs(options, 0),
    '-filter_complex',
    graph,
    ...(audioLabel ? ['-map', audioLabel, '-c:a', 'pcm_s16le', files.sound] : []),
    '-map',
    `[${videoLabel}]`,
    ...encoderArgs(options, encoder),
    '-pix_fmt',
    'yuv420p',
    ...ending(files.video)
  ];
}

/** The pieces one after another; each lasts exactly its frames, whatever its file says. */
export function piecesScript(options: InsertRenderOptions, pieces: readonly InsertPiece[]): string {
  const fps = gridRate(options);
  const lines = pieces.flatMap((piece, index) => [
    `file '${pieceFiles(index).video}'`,
    ...(piece.last === null ? [] : [`duration ${((piece.last - piece.first) / fps).toFixed(6)}`])
  ]);
  return ['ffconcat version 1.0', ...lines, ''].join('\n');
}

/** The joined picture, copied, and the whole video's sound: voice, music and the pieces' clips. */
export function buildJoinArgs(
  rawOptions: InsertRenderOptions,
  /** The options of every piece, in order: `rawOptions` with the inserts and the hook it has. */
  pieces: readonly InsertRenderOptions[]
): string[] {
  const options = silenced(rawOptions);
  const sounds = pieces.flatMap((raw, index) => {
    const piece = silenced(raw);
    const heard = piece.inserts.some(clipIsAudible) || (piece.hook && clipIsAudible(piece.hook));
    return heard ? [{ file: pieceFiles(index).sound, fromMs: pieceSoundMs(piece) }] : [];
  });
  const chains: string[] = [];
  const voice = voiceAndMusic(chains, options, 1, 2);
  const first = 2 + (options.music ? 1 : 0);
  const extras = sounds.map(({ fromMs }, index) => {
    chains.push(
      `[${first + index}:a:0]aresample=48000,aformat=channel_layouts=stereo,` +
        `adelay=${fromMs}|${fromMs}[pa${index}]`
    );
    return `[pa${index}]`;
  });
  const label = mixedWith(chains, voice, extras);
  return [
    ...opening(options, false),
    '-f',
    'concat',
    '-i',
    PIECES_SCRIPT,
    '-vn',
    '-i',
    options.mainPath,
    ...musicInputs(options.music),
    ...sounds.flatMap(({ file }) => ['-i', file]),
    ...(chains.length ? ['-filter_complex', chains.join(';')] : []),
    '-map',
    '0:v:0',
    '-c:v',
    'copy',
    ...soundArgs(options, label, '1:a:0'),
    ...ending(options.outputPath)
  ];
}
