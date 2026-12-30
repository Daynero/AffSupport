/**
 * The `inserts` tool of a space run: the edited timeline rendered on this computer.
 *
 * The bridge has already read the voiceover (the run's source) into the run's workspace. This
 * reads every clip the timeline plays, each with its own download ticket, through the same
 * content cache the other tools use, so a clip this computer already holds is not fetched
 * again. Then one FFmpeg pass, and the result goes back to the bridge, which uploads it into
 * the space. Nothing else of the space is touched.
 */

import { stat } from 'node:fs/promises';
import path from 'node:path';
import {
  INSERT_HOOK_MIN_MS,
  parseInsertsRunOptions,
  type InsertsRunClip,
  type InsertsRunErrorCode,
  type InsertsRunOptions,
  type TeamTransferGrant
} from '@video-compressor/shared';
import { gridFrameRate, probeMedia, type MediaInfo } from '../ffmpeg/tools.js';
import { diagnostics } from '../server/diagnostics-log.js';
import type {
  TeamProcessDelegate,
  TeamProcessDelegateInput,
  TeamProcessTransfer
} from '../team-bridge/process.js';
import type { DownloadedTeamSource } from '../team-bridge/transfer.js';
import type { InsertsCaptionsStore } from './captions-store.js';
import { movieKey, type KeptMovies } from './kept-movies.js';
import { renderInsertsVariation, type RenderVariationRequest } from './render.js';

/** One b-roll clip is a few seconds of phone video; a music track may be longer. */
export const INSERTS_CLIP_MAX_BYTES = 2 * 1024 * 1024 * 1024;
/** Of the delegate's own 0–100: reading the clips, then the render. */
const DOWNLOAD_SHARE = 30;
const DOWNLOADS_AT_ONCE = 4;

export interface InsertsDelegateDependencies {
  transfer: Pick<TeamProcessTransfer, 'downloadSource'>;
  captions: Pick<InsertsCaptionsStore, 'get'>;
  /** Finished videos whose upload failed; without it every run renders. */
  kept?: Pick<KeptMovies, 'take' | 'keep' | 'drop' | 'release'>;
  probe?: (file: string) => Promise<MediaInfo>;
  render?: (request: RenderVariationRequest) => ReturnType<typeof renderInsertsVariation>;
  threads?: () => number | null;
}

export class InsertsRunError extends Error {
  constructor(code: InsertsRunErrorCode) {
    super(code);
  }
}

/** The system's own word for it, or FFmpeg's in what it wrote; neither leaves the agent. */
export function isDiskFull(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === 'ENOSPC' || code === 'EDQUOT';
}
const DISK_FULL_OUTPUT = /no space left on device/iu;

export function createInsertsDelegate(deps: InsertsDelegateDependencies): TeamProcessDelegate {
  const probe = deps.probe ?? probeMedia;
  const render = deps.render ?? renderInsertsVariation;
  return async input => {
    const options = parseInsertsRunOptions(input.options);
    if (!options) throw new InsertsRunError('INSERTS_OPTIONS_INVALID');
    const captions = options.captionsId ? deps.captions.get(options.captionsId) : null;
    if (options.captionsId && !captions) throw new InsertsRunError('INSERTS_CAPTIONS_EXPIRED');

    const main = await probe(input.sourceFile);
    if (!main.width || !main.height || !main.duration)
      throw new InsertsRunError('INSERTS_SOURCE_NOT_VIDEO');
    if (captions && (captions.width !== even(main.width) || captions.height !== even(main.height)))
      throw new InsertsRunError('INSERTS_CAPTIONS_SIZE');

    const downloads: DownloadedTeamSource[] = [];
    const finished = async () => {
      await Promise.all(downloads.map(item => item.cleanup().catch(() => undefined)));
    };
    try {
      const files = new Map<string, string>();
      const contents = new Map<string, DownloadedTeamSource>();
      // Several at once: the permits of hundreds of clips run out together, minutes from now.
      const failed = new AbortController();
      const signal = AbortSignal.any([input.signal, failed.signal]);
      const waiting = [...options.clips.entries()];
      const lane = async () => {
        for (let next = waiting.shift(); next; next = waiting.shift()) {
          signal.throwIfAborted();
          const [index, clip] = next;
          const downloaded = await downloadClip(deps.transfer, { ...input, signal }, clip, index);
          downloads.push(downloaded);
          files.set(clip.key, downloaded.file);
          contents.set(clip.key, downloaded);
          input.onProgress((files.size / options.clips.length) * DOWNLOAD_SHARE);
        }
      };
      // Every lane is over before the files are let go, and the first failure is the one told.
      let failure: { error: unknown } | null = null;
      await Promise.all(
        Array.from({ length: DOWNLOADS_AT_ONCE }, () =>
          lane().catch(error => {
            failure ??= { error };
            failed.abort();
          })
        )
      );
      input.signal.throwIfAborted();
      if (failure) throw (failure as { error: unknown }).error;
      const { montage } = options;
      const kept = montage ? deps.kept : undefined;
      const key = kept ? movieKey(options, input, contents, captions) : null;
      const ready = kept && key ? await kept.take(montage!, key).catch(() => null) : null;
      if (ready) {
        diagnostics.record('team', 'kept_movie_used', { operationId: input.operationId });
        input.onProgress(100);
      }
      /** Both a video just made and one that was waiting here end the same way. */
      const settle = (file: string) => async (again: boolean) => {
        if (!kept || !montage) return;
        try {
          if (!again || !key) {
            kept.release(file);
            await kept.drop(montage);
            return;
          }
          await kept.keep(montage, key, file);
          diagnostics.record('team', 'movie_kept', { operationId: input.operationId });
        } catch {
          diagnostics.record('team', 'movie_not_kept', { operationId: input.operationId });
        }
      };
      if (ready)
        return {
          file: ready.file,
          mimeType: 'video/mp4',
          sizeBytes: ready.sizeBytes,
          cleanup: finished,
          settle: settle(ready.file)
        };
      const request = await renderRequest(options, files, main, input, probe);
      const result = await render({
        ...request,
        operationId: input.operationId,
        captions,
        threads: deps.threads?.() ?? null,
        signal: input.signal,
        onProgress: fraction => input.onProgress(DOWNLOAD_SHARE + fraction * (100 - DOWNLOAD_SHARE))
      });
      input.signal.throwIfAborted();
      if (!result.ok)
        throw new InsertsRunError(
          DISK_FULL_OUTPUT.test(result.result.stderr)
            ? 'INSERTS_DISK_FULL'
            : 'INSERTS_RENDER_FAILED'
        );
      const output = await stat(request.outputPath);
      return {
        file: request.outputPath,
        mimeType: 'video/mp4',
        sizeBytes: output.size,
        cleanup: finished,
        settle: settle(request.outputPath)
      };
    } catch (error) {
      // Cancelled before there was a video to settle: the one that waited here is not wanted.
      if (options.montage && input.signal.reason instanceof Error)
        if (input.signal.aborted && input.signal.reason.message === 'PROCESS_CANCELED')
          await deps.kept?.drop(options.montage).catch(() => undefined);
      await finished();
      if (isDiskFull(error)) throw new InsertsRunError('INSERTS_DISK_FULL');
      throw error;
    }
  };
}

async function downloadClip(
  transfer: InsertsDelegateDependencies['transfer'],
  input: Pick<TeamProcessDelegateInput, 'operationId' | 'signal'>,
  clip: InsertsRunClip,
  index: number
): Promise<DownloadedTeamSource> {
  // The grant came over HTTP as plain strings; only a material download may name a clip.
  const purpose = clip.transfer.grant.purpose;
  if (purpose !== 'download_range') throw new InsertsRunError('INSERTS_CLIP_UNAVAILABLE');
  const grant: TeamTransferGrant = { ...clip.transfer.grant, purpose };
  try {
    return await transfer.downloadSource(
      {
        operationId: `inserts:${input.operationId.slice(0, 120)}:${index}`,
        transferUrl: clip.transfer.transferUrl,
        grant,
        maxTotalBytes: INSERTS_CLIP_MAX_BYTES,
        maxRetries: 2
      },
      input.signal
    );
  } catch (error) {
    // Refused for its age, not for the person's rights: what was read stays in the cache, and
    // the next try goes on from there with new permits.
    if (
      error instanceof Error &&
      error.message === 'PERMISSION_DENIED' &&
      Date.parse(grant.expiresAt) <= Date.now()
    )
      throw new InsertsRunError('INSERTS_CLIPS_EXPIRED');
    throw error;
  }
}

/**
 * A clip is never looped: an insert whose clip is shorter than its slot ends with the clip
 * (its zoom is then run over that shorter length), and the voiceover's picture shows again.
 */
async function clipFittedInserts(
  placements: InsertsRunOptions['placements'],
  fileOf: (key: string) => string,
  probe: (file: string) => Promise<MediaInfo>,
  keepSlots = false
): Promise<RenderVariationRequest['inserts']> {
  const inserts: Array<RenderVariationRequest['inserts'][number]> = [];
  for (const placement of placements) {
    const clipPath = fileOf(placement.clipKey);
    const media = await probe(clipPath);
    const clipMs = media.duration ? Math.round(media.duration * 1000) : Infinity;
    if (keepSlots) {
      // 088: a place of the old video is replaced whole. A clip that ends early stands on its
      // last frame (the overlay repeats it); one with nothing left after its start cannot fill it.
      if (clipMs - placement.clipOffsetMs < REINSERT_MIN_CLIP_MS)
        throw new InsertsRunError('INSERTS_CLIP_UNAVAILABLE');
      inserts.push({ ...placement, loop: false, clipPath, hasAudio: media.hasAudio });
      continue;
    }
    const endMs = Math.min(
      placement.endMs,
      placement.startMs + Math.max(0, clipMs - placement.clipOffsetMs)
    );
    if (endMs - placement.startMs < 100) continue;
    inserts.push({ ...placement, endMs, loop: false, clipPath, hasAudio: media.hasAudio });
  }
  return inserts;
}

/** How much of a clip must be left after its start to fill any place at all. */
const REINSERT_MIN_CLIP_MS = 100;
/** The measured frame rate may differ this much from the one the page found (a share, not percent). */
const REINSERT_FPS_TOLERANCE = 0.01;
/** Bits per second taken for the sound of a file whose own figure is unknown, when the picture's is worked out. */
const GUESSED_AUDIO_BITRATE = 128_000;

/**
 * The whole frames of the grid before the video's first picture: the render's `fps` puts that
 * picture on the frame nearest its time, so the frames the places were counted on begin there.
 */
function startFrames(main: MediaInfo, fps: number): number {
  const start = main.videoStartTime;
  return start && start > 0 ? Math.round(start * fps) : 0;
}

/** The replaced video's settings with what is known of its source added: bitrate, sound codec, first frame. */
async function withSourceBitrate<T extends { fps: number }>(
  reinsert: T,
  main: MediaInfo,
  file: string
): Promise<T & { sourceBitrate?: number; audioCodec?: string; startFrames?: number }> {
  const sourceBitrate = await sourceVideoBitrate(main, file);
  return {
    ...reinsert,
    ...(sourceBitrate === null ? {} : { sourceBitrate }),
    ...(main.audioCodec ? { audioCodec: main.audioCodec } : {}),
    ...(startFrames(main, reinsert.fps) > 0 ? { startFrames: startFrames(main, reinsert.fps) } : {})
  };
}

/**
 * Bits per second of the source's picture. The probe's figure when it has one; else the file's size
 * over its length, less the sound. Null when neither can be had: the render then keeps its usual quality.
 */
export async function sourceVideoBitrate(main: MediaInfo, file: string): Promise<number | null> {
  if (main.bitrate && main.bitrate > 0) return main.bitrate;
  if (!main.duration || main.duration <= 0) return null;
  try {
    const { size } = await stat(file);
    const sound = main.hasAudio ? (main.audioBitrate ?? GUESSED_AUDIO_BITRATE) : 0;
    const picture = (size * 8) / main.duration - sound;
    return picture > 0 ? Math.round(picture) : null;
  } catch {
    return null;
  }
}

const even = (value: number) => Math.max(2, Math.round(value / 2) * 2);

/** What FFmpeg is asked to do, read from the options and from the files themselves. */
export async function renderRequest(
  options: InsertsRunOptions,
  files: ReadonlyMap<string, string>,
  main: MediaInfo,
  input: Pick<TeamProcessDelegateInput, 'workspace' | 'sourceFile'>,
  probe: (file: string) => Promise<MediaInfo>
): Promise<Omit<RenderVariationRequest, 'captions' | 'signal' | 'onProgress'>> {
  const fileOf = (key: string) => {
    const file = files.get(key);
    if (!file) throw new InsertsRunError('INSERTS_CLIP_UNAVAILABLE');
    return file;
  };
  const mainMs = Math.round(main.duration! * 1000);
  // The downloaded files are immutable for this export. Share metadata, never slot settings.
  const mediaByFile = new Map<string, MediaInfo>();
  const clipMedia = async (file: string) => {
    const known = mediaByFile.get(file);
    if (known) return known;
    const media = await probe(file);
    mediaByFile.set(file, media);
    return media;
  };
  let hook: RenderVariationRequest['hook'] = null;
  if (options.hook) {
    const file = fileOf(options.hook.clipKey);
    const media = await clipMedia(file);
    const clipMs = media.duration ? Math.round(media.duration * 1000) : Infinity;
    // Laid over the voiceover: never past what is left of its clip, nor past the voiceover.
    const durationMs = Math.min(
      options.hook.durationMs,
      Math.max(0, clipMs - options.hook.offsetMs),
      mainMs
    );
    if (durationMs < INSERT_HOOK_MIN_MS) throw new InsertsRunError('INSERTS_HOOK_TOO_SHORT');
    hook = {
      path: file,
      durationMs,
      offsetMs: options.hook.offsetMs,
      hasAudio: media.hasAudio,
      ...(options.hook.volume === undefined ? {} : { volume: options.hook.volume }),
      ...(options.hook.frame ? { frame: options.hook.frame } : {}),
      ...(options.hook.blur ? { blur: options.hook.blur } : {})
    };
  }
  // The hook covers the voiceover's start and moves nothing: the output is the voiceover long.
  const totalMs = mainMs;
  const reinsert = options.reinsert;
  if (reinsert) {
    // The grid is the one the places were counted on; a file that measures differently is not it.
    // Read the way the scan reads it: a phone's variable-rate file has an average of its own.
    const measured = gridFrameRate(main);
    if (!measured || Math.abs(measured - reinsert.fps) / reinsert.fps > REINSERT_FPS_TOLERANCE)
      throw new InsertsRunError('INSERTS_OPTIONS_INVALID');
    if (reinsert.captions && reinsert.captions.bottom > even(main.height!))
      throw new InsertsRunError('INSERTS_OPTIONS_INVALID');
  }
  for (const placement of options.placements)
    if (placement.endMs > mainMs + 50) throw new InsertsRunError('INSERTS_PLACEMENT_PAST_END');
  // 088: the places are frames counted from the first picture; the render's clock starts at 0.
  const shiftMs = reinsert ? (startFrames(main, reinsert.fps) * 1000) / reinsert.fps : 0;
  const placements = shiftMs
    ? options.placements.map(p => ({
        ...p,
        startMs: p.startMs + shiftMs,
        endMs: p.endMs + shiftMs
      }))
    : options.placements;
  return {
    mainPath: input.sourceFile,
    outputPath: path.join(input.workspace, 'inserts.mp4'),
    width: main.width!,
    height: main.height!,
    frameRate: reinsert ? reinsert.fps : Math.round(main.frameRate || 30),
    hasAudio: main.hasAudio,
    inserts: await clipFittedInserts(placements, fileOf, clipMedia, Boolean(reinsert)),
    hook,
    music: options.music
      ? {
          path: fileOf(options.music.clipKey),
          volume: options.musicVolume,
          offsetMs: options.music.offsetMs,
          outputMs: totalMs
        }
      : null,
    voiceVolume: options.voiceVolume,
    crf: options.crf,
    totalMs,
    ...(reinsert ? { reinsert: await withSourceBitrate(reinsert, main, input.sourceFile) } : {})
  };
}
