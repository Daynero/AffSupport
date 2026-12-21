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
 */

import type { BurnedCaptions, InsertFrame, InsertPlacement } from '@video-compressor/shared';
import { insertZoomExpression } from '@video-compressor/shared';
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
}

/** The first frame of the output at or after a moment: the one a picture is first seen on. */
export const frameAt = (ms: number, fps: number) => Math.ceil((ms * fps) / 1000 - 1e-6);

/** The size of the box a clip fills: the frame's, or the frame's scaled, and even either way. */
function boxOf(width: number, height: number, frame?: InsertFrame): [number, number] {
  return frame ? [even(width * frame.scale), even(height * frame.scale)] : [width, height];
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
export function buildCaptionReaderArgs(options: InsertRenderOptions): string[] {
  const band = reinsertBand(options);
  if (!band) throw new Error('no caption band to read');
  return [
    '-hide_banner',
    '-nostdin',
    '-v',
    'error',
    ...threadArgs(options.threads ?? null),
    '-i',
    options.mainPath,
    '-an',
    '-vf',
    `scale=${band.width}:${band.fullHeight},fps=${gridRate(options)},` +
      `crop=${band.width}:${band.height}:0:${band.top}`,
    '-pix_fmt',
    'rgb24',
    '-f',
    'rawvideo',
    'pipe:1'
  ];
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

export function buildInsertsFilterGraph(rawOptions: InsertRenderOptions): {
  graph: string;
  videoLabel: string;
  audioLabel: string | null;
} {
  const options = silenced(rawOptions);
  const width = even(options.width);
  const height = even(options.height);
  const fps = Number.isFinite(options.frameRate) && options.frameRate > 0 ? options.frameRate : 30;
  const chains: string[] = [
    `[0:v]scale=${width}:${height},setsar=1,fps=${fps},format=yuv420p[base]`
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
      frame: hook.frame
    });

  let audio: string | null = options.hasAudio ? '0:a:0' : null;

  // Voice and music: the voice track at its own gain, the music looped, cut to the output,
  // faded out and laid under it. normalize=0 keeps both at the gains the timeline set.
  const voiceGain = gain(options.voiceVolume, 1);
  if (audio && voiceGain !== 1) {
    chains.push(`[${audio.replace(/^\[|\]$/g, '')}]volume=${voiceGain.toFixed(3)}[voice]`);
    audio = '[voice]';
  }
  const music = options.music;
  if (music && music.outputMs > 0) {
    const total = seconds(music.outputMs);
    const fade = Math.min(INSERT_MUSIC_FADE_MS, music.outputMs / 2);
    chains.push(
      `[${musicInput(options)}:a:0]atrim=duration=${total},asetpts=PTS-STARTPTS,` +
        `aresample=48000,aformat=channel_layouts=stereo,volume=${gain(music.volume, 0.2).toFixed(3)},` +
        `afade=t=out:st=${seconds(music.outputMs - fade)}:d=${seconds(fade)}[music]`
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

  // The clips' own sound: each insert's, delayed to its slot, and the hook's. Only clips with a
  // sound track and a volume above zero get here; their inputs were opened without `-an`.
  const extras: string[] = [];
  options.inserts.forEach((insert, index) => {
    if (!clipIsAudible(insert)) return;
    const length = insert.endMs - insert.startMs;
    const delay = Math.round(insert.startMs);
    chains.push(
      `[${index + 1}:a:0]atrim=duration=${seconds(length)},asetpts=PTS-STARTPTS,` +
        `aresample=48000,aformat=channel_layouts=stereo,volume=${gain(insert.volume, 0).toFixed(3)},` +
        `adelay=${delay}|${delay}[ia${index}]`
    );
    extras.push(`[ia${index}]`);
  });
  if (hook && clipIsAudible(hook)) {
    chains.push(
      `[${hookInput(options)}:a:0]atrim=duration=${seconds(hook.durationMs)},asetpts=PTS-STARTPTS,` +
        `aresample=48000,aformat=channel_layouts=stereo,volume=${gain(hook.volume, 0).toFixed(3)}[hooka]`
    );
    extras.push('[hooka]');
  }
  if (extras.length) {
    if (audio) {
      chains.push(
        `[${audio.replace(/^\[|\]$/g, '')}]aresample=48000,aformat=channel_layouts=stereo[basemix];` +
          `[basemix]${extras.join('')}amix=inputs=${extras.length + 1}:duration=first:dropout_transition=0:normalize=0[clipmix]`
      );
      audio = '[clipmix]';
    } else if (extras.length === 1) {
      audio = extras[0]!;
    } else {
      chains.push(
        `${extras.join('')}amix=inputs=${extras.length}:duration=longest:dropout_transition=0:normalize=0[clipmix]`
      );
      audio = '[clipmix]';
    }
  }

  if (options.captionsScript) {
    // Each picture is one frame at its segment's start; the overlay holds it until the next.
    // The stream is full-frame RGBA, so it is laid at 0:0, and its last (clear) picture is
    // repeated to the end of the video.
    chains.push(`[${captionsInput(options)}:v]scale=${width}:${height},format=rgba[caps]`);
    chains.push(
      `[${current}][caps]overlay=0:0:format=auto:eof_action=repeat,format=yuv420p[captioned]`
    );
    current = 'captioned';
  }
  const band = reinsertBand(options);
  if (band) {
    // The layer is as long as the video and clear outside the clips, so it needs no `enable`.
    // Last of all, on top of the clips, the hook and the old pictures' captions alike.
    chains.push(
      `[${current}][${layerInput(options)}:v]overlay=0:${band.top}:format=auto` +
        // Its first picture is delayed when the video's is: the video then ends with the layer, not a frame after.
        `${reinsertFirstFrame(options) > 0 ? ':shortest=1' : ''},format=yuv420p[layered]`
    );
    current = 'layered';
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

export function buildInsertsFfmpegArgs(
  rawOptions: InsertRenderOptions,
  encoder: InsertEncoder = 'libx264'
): string[] {
  const options = silenced(rawOptions);
  const inputs: string[] = ['-i', options.mainPath];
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
  if (options.music) {
    // Looped from the start: a short track simply goes round again ("одразу по колу").
    inputs.push('-stream_loop', '-1');
    if (options.music.offsetMs > 0) inputs.push('-ss', seconds(options.music.offsetMs));
    inputs.push('-vn', '-i', options.music.path);
  }
  if (options.captionsScript) {
    inputs.push('-f', 'concat', '-i', options.captionsScript);
  }
  const band = reinsertBand(options);
  if (band) {
    // The layer's first picture is the video's first, which may be shown some frames in.
    const first = reinsertFirstFrame(options);
    if (first > 0) inputs.push('-itsoffset', (first / gridRate(options)).toFixed(6));
    inputs.push(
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
    );
  }
  const { graph, videoLabel, audioLabel } = buildInsertsFilterGraph(options);
  // The voiceover untouched (no gain, no music, no clip sound) is copied, not encoded again.
  const copyAudio =
    options.reinsert && audioLabel === '0:a:0' && audioCopies(options.reinsert.audioCodec);
  return [
    '-hide_banner',
    // The caption layer arrives on stdin; with `-nostdin` the pipe would be closed at once.
    ...(band ? [] : ['-nostdin']),
    '-y',
    ...threadArgs(options.threads ?? null),
    ...inputs,
    '-filter_complex',
    graph,
    '-map',
    `[${videoLabel}]`,
    ...(audioLabel
      ? ['-map', audioLabel, ...(copyAudio ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '128k'])]
      : []),
    ...encoderArgs(options, encoder),
    '-pix_fmt',
    'yuv420p',
    '-map_metadata',
    '-1',
    '-movflags',
    '+faststart',
    '-progress',
    'pipe:1',
    '-nostats',
    options.outputPath
  ];
}
