import type { ChildProcess } from 'node:child_process';
import {
  tailCopyShapeKey,
  type ImageFitMode,
  type RestitchTailVideo,
  type VideoAsset
} from '@video-compressor/shared';
import type { TailVideoTarget } from '../ffmpeg/stitch-presets.js';
import {
  buildTailVideoPicture,
  tailCopyShapeOf,
  type TailToolRunner
} from '../stitcher/tail-video.js';
import { tailCopySourceFor, type TailCopyDemandReporter } from '../team-bridge/tail-copy.js';
import type { TailVideoReader } from '../team-bridge/tail-video-reader.js';
import type { TailVideoRefusals } from '../team-bridge/tail-video-refusals.js';
import type { VideoAssetStore } from '../images/video-store.js';

/**
 * Where the compressor's video tail comes from (086).
 *
 * In order: the person's own video the job drew, then a video of Soty's shared pool, then
 * nothing — the caller falls back to a final picture if there is one. A video that cannot be
 * decoded is written to the local refusal list so the next job does not read it again.
 */

export const END_VIDEO_FAILURES_REPORTED = 6;

export interface EndVideoTailRequest {
  target: TailVideoTarget;
  frames: number;
  fitMode: ImageFitMode;
  workDir: string;
  name: string;
  threads: number | null;
  signal?: AbortSignal;
  onChild?: (child: ChildProcess) => void;
  run: TailToolRunner;
}

export type EndVideoTailOutcome =
  | { ok: true; path: string; source: 'own' | 'global'; failures: string[] }
  | { ok: false; cancelled: boolean; failures: string[] };

/** What a job holds: the own video it drew, or none (the pool). */
export interface EndVideoTail {
  build(request: EndVideoTailRequest): Promise<EndVideoTailOutcome>;
}

export interface EndVideoTailDeps {
  videoStore: Pick<VideoAssetStore, 'validate'>;
  /** One candidate of the shared pool, or null; never throws. */
  drawPool?: (signal?: AbortSignal) => Promise<RestitchTailVideo | null>;
  reader?: Pick<TailVideoReader, 'register' | 'download'>;
  refusals: Pick<TailVideoRefusals, 'isRefused' | 'refuse'>;
  /** Says that a shared video had to be encoded to a shape no ready copy exists for (19.12). */
  demand?: TailCopyDemandReporter;
  build?: typeof buildTailVideoPicture;
  /** Cache folder override, for tests. */
  cacheRoot?: string;
}

/** How many pool draws one tail may try when the drawn video is known to be broken. */
const POOL_ATTEMPTS = 2;

/** The key a local video's refusal is kept under: the bytes' identity as far as this computer knows. */
export function ownVideoContentId(asset: Pick<VideoAsset, 'id' | 'size'>): string {
  return `local-${asset.id}-${asset.size}`;
}

export function createEndVideoTailFactory(deps: EndVideoTailDeps) {
  const build = deps.build ?? buildTailVideoPicture;
  return (own: VideoAsset | null): EndVideoTail => ({
    async build(request) {
      const failures: string[] = [];
      const note = (code: string) => {
        if (failures.length < END_VIDEO_FAILURES_REPORTED) failures.push(code);
      };
      const common = {
        target: request.target,
        frames: request.frames,
        fitMode: request.fitMode,
        workDir: request.workDir,
        name: request.name,
        threads: request.threads,
        signal: request.signal,
        onChild: request.onChild,
        run: request.run,
        ...(deps.cacheRoot ? { cacheRoot: deps.cacheRoot } : {})
      };
      const cancelled = () => request.signal?.aborted === true;

      if (own) {
        const contentId = ownVideoContentId(own);
        if (await deps.refusals.isRefused(contentId)) note('TAIL_VIDEO_REFUSED');
        else {
          try {
            const filePath = await deps.videoStore.validate(own);
            const picture = await build({
              ...common,
              input: { path: filePath },
              contentId,
              sourceDurationSeconds: own.durationSeconds
            });
            if (picture.ok) return { ok: true, path: picture.path, source: 'own', failures };
            if (picture.error === 'STITCH_CANCELLED')
              return { ok: false, cancelled: true, failures };
            if (picture.error === 'TAIL_VIDEO_UNDECODABLE')
              await deps.refusals.refuse(contentId, picture.error);
            note(picture.error);
          } catch (error) {
            if (cancelled()) return { ok: false, cancelled: true, failures };
            note(
              error && typeof (error as { code?: unknown }).code === 'string'
                ? (error as { code: string }).code
                : 'TAIL_VIDEO_UNAVAILABLE'
            );
          }
        }
      }
      if (cancelled()) return { ok: false, cancelled: true, failures };

      if (deps.drawPool && deps.reader) {
        const shape = tailCopyShapeOf(request.target, request.fitMode);
        const shapeKey = shape ? tailCopyShapeKey(shape) : null;
        for (let attempt = 0; attempt < POOL_ATTEMPTS; attempt += 1) {
          let candidate: RestitchTailVideo | null;
          try {
            candidate = await deps.drawPool(request.signal);
          } catch {
            candidate = null;
          }
          if (cancelled()) return { ok: false, cancelled: true, failures };
          if (!candidate) {
            note('TAIL_POOL_UNAVAILABLE');
            break;
          }
          if (await deps.refusals.isRefused(candidate.contentId)) {
            note('TAIL_VIDEO_REFUSED');
            continue;
          }
          let registered: Awaited<ReturnType<TailVideoReader['register']>> | null = null;
          try {
            registered = await deps.reader.register(candidate, request.signal);
            const picture = await build({
              ...common,
              input: { url: registered.url },
              contentId: candidate.contentId,
              sourceDurationSeconds: candidate.durationSeconds,
              copy: tailCopySourceFor(candidate, shapeKey, deps.reader)
            });
            if (picture.ok) {
              if (picture.copyFailure) note(picture.copyFailure);
              if (picture.demandShape) deps.demand?.(candidate, picture.demandShape);
              return { ok: true, path: picture.path, source: 'global', failures };
            }
            if (picture.error === 'STITCH_CANCELLED')
              return { ok: false, cancelled: true, failures };
            if (picture.error === 'TAIL_VIDEO_UNDECODABLE') {
              await deps.refusals.refuse(candidate.contentId, picture.error);
              note(picture.error);
              continue;
            }
            // What the reader saw (a lapsed grant, a missing object) says more than "fetch failed".
            note(registered.failure() ?? picture.error);
            break;
          } catch (error) {
            if (cancelled()) return { ok: false, cancelled: true, failures };
            note(
              error instanceof Error && /^[A-Z_]{3,40}$/u.test(error.message)
                ? error.message
                : 'TAIL_VIDEO_FETCH_FAILED'
            );
            break;
          } finally {
            registered?.release();
          }
        }
      }
      return { ok: false, cancelled: false, failures };
    }
  });
}

export type EndVideoTailFactory = ReturnType<typeof createEndVideoTailFactory>;
