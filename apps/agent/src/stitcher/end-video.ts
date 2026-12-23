/**
 * The local stitcher's video end: the compressor's own tail, given the body's silence.
 *
 * Which video is used, in what order and what counts as broken is decided in one place for both
 * tools (`compressor/end-video-tail.ts`); all that differs here is that the stitcher joins a
 * segment with sound rather than a bare picture. When no video can be used the pipeline holds the
 * final picture, and the summary says what was passed over.
 */

import type { StitchTail, VideoAsset } from '@video-compressor/shared';
import type { EndVideoTailFactory } from '../compressor/end-video-tail.js';
import type { TailVideoProvider } from './pipeline.js';
import { runTool } from './run.js';
import { muxTailPicture, tailTargetOf } from './tail-video.js';

export interface StitchEndVideo {
  provider: TailVideoProvider;
  /** Null until the final part has been tried; read after the pipeline has finished. */
  summary: () => StitchTail | null;
}

export function stitchEndVideo(
  tails: EndVideoTailFactory,
  own: VideoAsset | null,
  mux: typeof muxTailPicture = muxTailPicture
): StitchEndVideo {
  let summary: StitchTail | null = null;
  return {
    summary: () => summary,
    provider: async request => {
      const built = await tails(own).build({
        target: tailTargetOf(request.profile, request.screen.frameRate),
        frames: request.screen.frames,
        fitMode: request.fitMode,
        workDir: request.workDir,
        name: request.name,
        threads: request.threads,
        signal: request.signal,
        onChild: request.onChild,
        run: runTool
      });
      if (!built.ok) {
        if (!built.cancelled) summary = { kind: 'image', failures: built.failures };
        return { ok: false, cancelled: built.cancelled };
      }
      const muxed = await mux(built.path, request);
      if (!muxed.ok) {
        if (muxed.error === 'STITCH_CANCELLED') return { ok: false, cancelled: true };
        summary = { kind: 'image', failures: [...built.failures, muxed.error] };
        return { ok: false, cancelled: false };
      }
      summary = { kind: 'video', source: built.source, failures: built.failures };
      return { ok: true, path: muxed.path };
    }
  };
}
