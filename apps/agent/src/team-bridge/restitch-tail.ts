/**
 * Choosing and building the tail of one re-stitched video when the space asked for a video (086).
 *
 * The candidates arrive in the order the server drew them (the space's own first, then Soty's
 * shared pool). Each is tried in turn; the first that yields a tail wins. A file that cannot be
 * decoded is remembered as broken on this computer and never read again; a network or ticket
 * failure only moves on to the next one, because the next run may well succeed. When nothing
 * works the caller makes the picture tail it would have made without any of this.
 *
 * Among candidates of the same source, one whose fitted file this computer already holds goes
 * first: it needs no encode (a cold one is minutes, a warm one seconds). Next comes a shared one
 * with a ready copy of the body's shape (19.12): a download, not an encode. Otherwise the order
 * stays as the server drew it. A shared video that had to be encoded to a shape a copy could
 * have served is reported, so the administrator's agent can make that copy.
 */

import type { RestitchTailVideo } from '@video-compressor/shared';
import type { TailVideoProvider } from '../stitcher/pipeline.js';
import {
  buildTailVideoSegment,
  isTailFitWarm,
  tailCopyShapeKeyFor,
  type TailFitSource,
  type TailVideoError
} from '../stitcher/tail-video.js';
import { hasTailCopy, tailCopySourceFor, type TailCopyDemandReporter } from './tail-copy.js';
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
  /** This computer's cache, a ready copy, or an encode. */
  fitSource: TailFitSource | null;
}

export const TAIL_FAILURES_REPORTED = 6;

export interface TailVideoSelection {
  provider: TailVideoProvider;
  /** The summary as it stands now; read after the pipeline has finished. */
  summary: () => RestitchTailSummary;
}

/**
 * The server's order, with a warm candidate ahead of the cold ones of its own source and one with
 * a ready copy of the body's shape ahead of the rest.
 */
async function warmFirst(
  candidates: readonly RestitchTailVideo[],
  request: Parameters<TailVideoProvider>[0],
  warm: typeof isTailFitWarm,
  shapeKey: string | null
): Promise<RestitchTailVideo[]> {
  const isWarm = await Promise.all(
    candidates.map(candidate =>
      warm({
        contentId: candidate.contentId,
        sourceDurationSeconds: candidate.durationSeconds,
        profile: request.profile,
        screen: request.screen,
        fitMode: request.fitMode
      }).catch(() => false)
    )
  );
  const order = candidates.map((candidate, index) => ({
    candidate,
    index,
    warm: isWarm[index] ? 2 : hasTailCopy(candidate, shapeKey) ? 1 : 0
  }));
  // A source keeps the place the server gave it; only the candidates inside it are reordered.
  const start = (source: RestitchTailVideo['source']) =>
    candidates.findIndex(candidate => candidate.source === source);
  order.sort(
    (a, b) =>
      start(a.candidate.source) - start(b.candidate.source) || b.warm - a.warm || a.index - b.index
  );
  return order.map(entry => entry.candidate);
}

export function selectTailVideo(options: {
  candidates: readonly RestitchTailVideo[];
  reader: Pick<TailVideoReader, 'register' | 'download'>;
  refusals: Pick<TailVideoRefusals, 'isRefused' | 'refuse'>;
  build?: typeof buildTailVideoSegment;
  warm?: typeof isTailFitWarm;
  /** Says that a shared video had to be encoded to a shape no copy exists for. */
  demand?: TailCopyDemandReporter;
}): TailVideoSelection {
  const build = options.build ?? buildTailVideoSegment;
  const warm = options.warm ?? isTailFitWarm;
  const failures: string[] = [];
  let summary: RestitchTailSummary = {
    kind: 'image',
    source: 'fallback',
    failures,
    prepareMs: null,
    fitCacheHit: null,
    fitSource: null
  };
  const note = (code: string) => {
    if (failures.length < TAIL_FAILURES_REPORTED) failures.push(code);
  };

  const provider: TailVideoProvider = async request => {
    failures.length = 0;
    const shapeKey = tailCopyShapeKeyFor(
      request.profile,
      request.screen.frameRate,
      request.fitMode
    );
    const ordered = await warmFirst(options.candidates, request, warm, shapeKey);
    for (const candidate of ordered) {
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
          onChild: request.onChild,
          copy: tailCopySourceFor(candidate, shapeKey, options.reader)
        });
        if (built.ok) {
          if (built.copyFailure) note(built.copyFailure);
          if (built.demandShape && candidate.source === 'global')
            options.demand?.(candidate, built.demandShape);
          summary = {
            kind: 'video',
            source: candidate.source,
            failures,
            prepareMs: built.prepareMs,
            fitCacheHit: built.fitCacheHit,
            fitSource: built.fitSource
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
