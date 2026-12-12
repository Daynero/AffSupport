/**
 * The FFmpeg command line for an inserts video: one pass, no intermediate files.
 *
 * Input 0 is the voiceover video; each insert is its own input, already seeked to the
 * chosen piece (`-ss` before `-i` is a fast keyframe seek, then an exact decode). Every
 * insert is fitted to the frame of the main video (cover + centre crop), given its zoom,
 * shifted to its slot and laid over the main picture only for that slot. The voiceover's
 * sound runs unchanged. Captions, when present, are burned in last, then the whole thing is
 * encoded once with the compressor's own x264 settings.
 */

import type { InsertPlacement } from '@video-compressor/shared';
import { threadArgs } from '../ffmpeg/presets.js';

/** How much bigger the picture gets at the far end of a zoom. Subtle reads as motion. */
export const INSERT_ZOOM_AMOUNT = 0.12;

export interface InsertRenderInput extends InsertPlacement {
  /** Absolute path of the clip on disk. */
  clipPath: string;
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
   * A subtitle file name to burn in, relative to the process's working directory.
   *
   * Relative on purpose: a Windows path (`C:\…`) inside a filter graph needs three layers of
   * escaping to survive, and the run sets its cwd to the folder holding the file instead.
   */
  subtitlesFile?: string | null;
  /** The hook clip, already chosen; see `InsertHookSettings`. */
  hook?: InsertRenderHook | null;
  crf: number;
  /** x264 preset. `medium` keeps a one-minute video around real time on a laptop. */
  preset?: string;
  threads?: number | null;
}

export interface InsertRenderHook {
  path: string;
  mode: 'prepend' | 'cover';
  /** Already capped to the clip's own length for `prepend`. */
  durationMs: number;
  /** Where in the hook clip to start; hooks usually start at 0. */
  offsetMs: number;
  /** `prepend` only: whether the hook clip has sound to play. Silence is used otherwise. */
  hasAudio: boolean;
}

const even = (value: number) => Math.max(2, Math.round(value / 2) * 2);
const seconds = (ms: number) => (ms / 1000).toFixed(3);

/**
 * The zoom as a per-frame rescale followed by a fixed centre crop.
 *
 * `zoompan` is built for still pictures and steps on video; `crop` cannot change its size
 * per frame. Scaling each frame (eval=frame) to a size that grows or shrinks with time and
 * cropping the centre back to the frame is smooth and works on FFmpeg 6 and 7.
 */
export function zoomFilter(
  zoom: InsertPlacement['zoom'],
  width: number,
  height: number,
  durationMs: number
): string | null {
  if (zoom === 'none') return null;
  const duration = Math.max(0.1, durationMs / 1000).toFixed(3);
  const progress = `min(t/${duration},1)`;
  const factor =
    zoom === 'in'
      ? `(1+${INSERT_ZOOM_AMOUNT}*${progress})`
      : `(1+${INSERT_ZOOM_AMOUNT}*(1-${progress}))`;
  return [
    `scale=w='trunc(${width}*${factor}/2)*2':h='trunc(${height}*${factor}/2)*2':eval=frame`,
    `crop=${width}:${height}:x='(iw-ow)/2':y='(ih-oh)/2'`
  ].join(',');
}

/** The chain that fits any clip to the frame: cover, centre crop, square pixels. */
function fitChain(width: number, height: number, fps: number): string[] {
  return [
    `fps=${fps}`,
    `scale=${width}:${height}:force_original_aspect_ratio=increase`,
    `crop=${width}:${height}`,
    'setsar=1'
  ];
}

/** Input index of the hook clip: after the main video and every insert. */
const hookInput = (options: InsertRenderOptions) => options.inserts.length + 1;

export function buildInsertsFilterGraph(options: InsertRenderOptions): {
  graph: string;
  videoLabel: string;
  audioLabel: string | null;
} {
  const width = even(options.width);
  const height = even(options.height);
  const fps = Number.isFinite(options.frameRate) && options.frameRate > 0 ? options.frameRate : 30;
  const chains: string[] = [
    `[0:v]scale=${width}:${height},setsar=1,fps=${fps},format=yuv420p[base]`
  ];
  let current = 'base';
  const overlay = (label: string, startMs: number, endMs: number) => {
    const next = `${label}o`;
    chains.push(
      `[${current}][${label}]overlay=eof_action=pass:enable='between(t,${seconds(startMs)},${seconds(endMs)})'[${next}]`
    );
    current = next;
  };

  options.inserts.forEach((insert, index) => {
    const length = insert.endMs - insert.startMs;
    const steps = [
      ...fitChain(width, height, fps),
      zoomFilter(insert.zoom, width, height, length),
      `trim=duration=${seconds(length)}`,
      'format=yuv420p',
      `setpts=PTS-STARTPTS+${seconds(insert.startMs)}/TB`
    ].filter(Boolean);
    chains.push(`[${index + 1}:v]${steps.join(',')}[i${index}]`);
    overlay(`i${index}`, insert.startMs, insert.endMs);
  });

  let audio: string | null = options.hasAudio ? '0:a:0' : null;
  const hook = options.hook;
  if (hook) {
    const input = hookInput(options);
    const hookSteps = [
      ...fitChain(width, height, fps),
      `trim=duration=${seconds(hook.durationMs)}`,
      'format=yuv420p',
      'setpts=PTS-STARTPTS'
    ];
    chains.push(`[${input}:v]${hookSteps.join(',')}[hookv]`);
    if (hook.mode === 'cover') {
      overlay('hookv', 0, hook.durationMs);
    } else {
      // Played in front: the voiceover (with its inserts) starts when the hook ends.
      if (options.hasAudio) {
        chains.push(
          hook.hasAudio
            ? `[${input}:a:0]atrim=duration=${seconds(hook.durationMs)},asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo[hooka]`
            : `anullsrc=r=48000:cl=stereo,atrim=duration=${seconds(hook.durationMs)}[hooka]`
        );
        chains.push(`[0:a:0]aresample=48000,aformat=channel_layouts=stereo[maina]`);
        chains.push(`[hookv][hooka][${current}][maina]concat=n=2:v=1:a=1[joinv][joina]`);
        audio = '[joina]';
      } else {
        chains.push(`[hookv][${current}]concat=n=2:v=1:a=0[joinv]`);
      }
      current = 'joinv';
    }
  }

  if (options.subtitlesFile) {
    chains.push(`[${current}]ass=${options.subtitlesFile}[captioned]`);
    current = 'captioned';
  }
  return { graph: chains.join(';'), videoLabel: current, audioLabel: audio };
}

export function buildInsertsFfmpegArgs(options: InsertRenderOptions): string[] {
  const inputs: string[] = ['-i', options.mainPath];
  for (const insert of options.inserts) {
    const length = insert.endMs - insert.startMs;
    if (insert.loop) inputs.push('-stream_loop', '-1');
    else if (insert.clipOffsetMs > 0) inputs.push('-ss', seconds(insert.clipOffsetMs));
    // A little past the slot so the last frame is never missing; trim cuts it exactly.
    inputs.push('-t', seconds(length + 500), '-an', '-i', insert.clipPath);
  }
  if (options.hook) {
    if (options.hook.offsetMs > 0) inputs.push('-ss', seconds(options.hook.offsetMs));
    inputs.push('-t', seconds(options.hook.durationMs + 500), '-i', options.hook.path);
  }
  const { graph, videoLabel, audioLabel } = buildInsertsFilterGraph(options);
  return [
    '-hide_banner',
    '-nostdin',
    '-y',
    ...threadArgs(options.threads ?? null),
    ...inputs,
    '-filter_complex',
    graph,
    '-map',
    `[${videoLabel}]`,
    ...(audioLabel ? ['-map', audioLabel, '-c:a', 'aac', '-b:a', '128k'] : []),
    '-c:v',
    'libx264',
    '-preset',
    options.preset ?? 'medium',
    '-crf',
    String(options.crf),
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
