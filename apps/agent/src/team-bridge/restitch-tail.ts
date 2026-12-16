/**
 * Choosing and building the tail of one re-stitched video when the space asked for a video (086).
 *
 * The candidates arrive in the order the server drew them (the space's own first, then Soty's
 * shared pool). Each is tried in turn; the first that yields a tail wins. A file that cannot be
 * decoded is remembered as broken on this computer and never read again; a network or ticket
 * failure only moves on to the next one, because the next run may well succeed. When nothing
 * works the caller makes the picture tail it would have made without any of this.
 */

import type { RestitchTailVideo } from '@video-compressor/shared';
import type { TailVideoProvider } from '../stitcher/pipeline.js';
import { buildTailVideoSegment, type TailVideoError } from '../stitcher/tail-video.js';
import type { TailVideoReader } from './tail-video-reader.js';
import type { TailVideoRefusals } from './tail-video-refusals.js';

/** What the run reports about its tail, in words and numbers only. */
export interface RestitchTailSummary {
  kind: 'video' | 'image';
  source: 'space' | 'global' | 'fallback' | null;
  /** Closed codes, at most six. */
  failures: string[];
  prepareMs: number | null;
  fitCacheHit: boolean | null;
}

export const TAIL_FAILURES_REPORTED = 6;

export interface TailVideoSelection {
  provider: TailVideoProvider;
  /** The summary as it stands now; read after the pipeline has finished. */
  summary: () => RestitchTailSummary;
}

export function selectTailVideo(options: {
  candidates: readonly RestitchTailVideo[];
  reader: Pick<TailVideoReader, 'register'>;
  refusals: Pick<TailVideoRefusals, 'isRefused' | 'refuse'>;
  build?: typeof buildTailVideoSegment;
}): TailVideoSelection {
  const build = options.build ?? buildTailVideoSegment;
  const failures: string[] = [];
  let summary: RestitchTailSummary = {
    kind: 'image',
    source: 'fallback',
    failures,
    prepareMs: null,
    fitCacheHit: null
  };
  const note = (code: string) => {
    if (failures.length < TAIL_FAILURES_REPORTED) failures.push(code);
  };

  const provider: TailVideoProvider = async request => {
    failures.length = 0;
    for (const candidate of options.candidates) {
      if (request.signal.aborted) return { ok: false, cancelled: true };
      if (await options.refusals.isRefused(candidate.contentId)) {
        note('TAIL_VIDEO_REFUSED');
        continue;
      }
      let registered: Awaited<ReturnType<typeof options.reader.register>> | null = null;
      try {
        registered = await options.reader.register(candidate, request.signal);
        const built = await build({
          input: { url: registered.url },
          contentId: candidate.contentId,
          sourceDurationSeconds: candidate.durationSeconds,
          profile: request.profile,
          screen: request.screen,
          fitMode: request.fitMode,
          workDir: request.workDir,
          name: request.name,
          silenceBankPath: request.silenceBankPath,
          threads: request.threads,
          signal: request.signal,
          onChild: request.onChild
        });
        if (built.ok) {
          summary = {
            kind: 'video',
            source: candidate.source,
            failures,
            prepareMs: built.prepareMs,
            fitCacheHit: built.fitCacheHit
          };
          return { ok: true, path: built.path };
        }
        const error: TailVideoError = built.error;
        if (error === 'STITCH_CANCELLED') return { ok: false, cancelled: true };
        if (error === 'TAIL_VIDEO_UNDECODABLE') {
          await options.refusals.refuse(candidate.contentId, error);
          note(error);
        } else {
          // What the reader saw (a lapsed grant, a missing object) says more than "fetch failed".
          note(registered.failure() ?? error);
        }
      } catch (error) {
        if (request.signal.aborted) return { ok: false, cancelled: true };
        note(
          error instanceof Error && /^[A-Z_]{3,40}$/u.test(error.message)
            ? error.message
            : 'TAIL_VIDEO_FETCH_FAILED'
        );
      } finally {
        registered?.release();
      }
    }
    return { ok: false, cancelled: false };
  };

  return { provider, summary: () => ({ ...summary, failures: [...failures] }) };
}
