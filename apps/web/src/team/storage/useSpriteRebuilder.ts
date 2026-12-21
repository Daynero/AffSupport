import { useEffect } from 'react';
import type { SpaceDerivativeDeclaration } from '@video-compressor/shared';
import {
  spaceMaterialUrl,
  spaceStorageApi,
  type SpaceSpriteRebuild
} from '../../api/space-storage';
import { makeSpaceDerivatives, type SpaceDerivativeMaker } from './spaceDerivatives';
import { markSpriteRebuilt, rememberRebuiltSprites } from './spriteRecipes';

/*
 * The hover frames of an R2 space's videos made again by this page (owner, 2026-12-05):
 * «нема повної промотки, як на інших відео».
 *
 * Two kinds show two frames under the pointer: clips uploaded before the browser's frame reader
 * was fixed (ten copies of one picture) and long clips whose frames the agent spread over a
 * held last picture. The server queues them (20261228500000). While a member has the space open
 * and in front, the page takes one at a time: reads the file, draws its ten frames with the
 * fixed maker (which finds the moving part of a clip that ends on a still), and hands the sprite
 * in under a lease. It lands at recipe 2; the old one stays where it was.
 */

/** Soon after the space opens, once its own reads are done. */
const START_MS = 8_000;
const BETWEEN_MS = 2_000;
/** After a failed file: the next one a little later, so a bad minute does not sweep the queue. */
const AFTER_FAILURE_MS = 30_000;
/** The original is read in ranges of this size, each retried on its own. */
const CHUNK_BYTES = 8 * 1024 * 1024;
const CHUNK_RETRY_MS = [1_000, 3_000] as const;
/** Nothing waits, or the tab is behind another: look again later. */
const IDLE_MS = 10 * 60_000;
/** A file this large is not read by a page to make ten small pictures. */
const MAX_SOURCE_BYTES = 512 * 1024 * 1024;

export interface SpriteRebuildDeps {
  /** `fresh`: the last address was refused (401), ask for a new grant once. */
  sourceUrl: (teamId: string, materialId: string, fresh?: boolean) => Promise<string>;
  fetch: typeof fetch;
  wait?: (ms: number) => Promise<void>;
  make: SpaceDerivativeMaker;
  stage: typeof spaceStorageApi.stageSpriteRebuild;
  finish: typeof spaceStorageApi.finishSpriteRebuild;
  rebuilt: (teamId: string, contentId: string) => void;
}

const defaultDeps: SpriteRebuildDeps = {
  sourceUrl: async (teamId, materialId, fresh) =>
    (await spaceMaterialUrl({ teamId, materialId, ...(fresh ? { freshGrant: true } : {}) })).url,
  fetch: (...args) => fetch(...args),
  make: makeSpaceDerivatives,
  stage: (job, derivative) => spaceStorageApi.stageSpriteRebuild(job, derivative),
  finish: (job, outcome) => spaceStorageApi.finishSpriteRebuild(job, outcome),
  rebuilt: markSpriteRebuilt
};

class RebuildFailure extends Error {}

const pause = (ms: number) => new Promise<void>(resolve => window.setTimeout(resolve, ms));

/**
 * The whole original, read in 8 MiB ranges past the browser's cache (next, 2026-12-05: one read
 * of the whole file was cut after its 200 — «Failed to fetch» — right after a <video> of the same
 * file had been opened on the page). A cut range is read again after 1 s and 3 s; a refused grant
 * is replaced once.
 */
async function readSource(job: SpaceSpriteRebuild, deps: SpriteRebuildDeps): Promise<Blob> {
  const size = Number(job.bytes);
  const wait = deps.wait ?? pause;
  let url = await deps.sourceUrl(job.teamId, job.materialId);
  let renewed = false;
  const parts: Blob[] = [];
  for (let offset = 0; offset < size;) {
    const end = Math.min(size, offset + CHUNK_BYTES) - 1;
    let part: Blob | null = null;
    for (let attempt = 0; part === null; attempt += 1) {
      let response: Response;
      try {
        response = await deps.fetch(url, {
          headers: { Range: `bytes=${offset}-${end}` },
          cache: 'no-store',
          credentials: 'omit',
          referrerPolicy: 'no-referrer'
        });
      } catch (error) {
        if (attempt >= CHUNK_RETRY_MS.length)
          throw new RebuildFailure('SOURCE_READ_FAILED', { cause: error });
        await wait(CHUNK_RETRY_MS[attempt]!);
        continue;
      }
      if (response.status === 401 && !renewed) {
        await response.body?.cancel().catch(() => undefined);
        renewed = true;
        url = await deps.sourceUrl(job.teamId, job.materialId, true);
        attempt -= 1;
        continue;
      }
      if (response.status !== 206 && !(response.status === 200 && offset === 0)) {
        await response.body?.cancel().catch(() => undefined);
        throw new RebuildFailure('SOURCE_UNAVAILABLE');
      }
      try {
        const blob = await response.blob();
        // A whole-file answer to the first range is the file itself.
        if (response.status === 200) {
          if (blob.size !== size) throw new Error('length');
          return new Blob([blob], { type: job.contentType });
        }
        if (blob.size !== end - offset + 1) throw new Error('length');
        part = blob;
      } catch (error) {
        if (attempt >= CHUNK_RETRY_MS.length)
          throw new RebuildFailure('SOURCE_READ_FAILED', { cause: error });
        await wait(CHUNK_RETRY_MS[attempt]!);
      }
    }
    parts.push(part);
    offset = end + 1;
  }
  return parts.length === 1 && parts[0]!.type === job.contentType
    ? parts[0]!
    : new Blob(parts, { type: job.contentType });
}

/** One claimed file, to its end; resolves once the server has been told. */
export async function rebuildOneSprite(
  job: SpaceSpriteRebuild,
  deps: SpriteRebuildDeps = defaultDeps
): Promise<'ready' | 'failed'> {
  // Which step failed names the code, so a failure says where it came from (not PROCESS_FAILED).
  let step: 'SOURCE_READ' | 'DRAW' | 'STAGE' | 'UPLOAD' | 'FINISH' = 'SOURCE_READ';
  try {
    if (Number(job.bytes) > MAX_SOURCE_BYTES) throw new RebuildFailure('SOURCE_TOO_LARGE');
    const source = await readSource(job, deps);
    step = 'DRAW';
    const made = await deps.make(source, {
      contentType: job.contentType,
      slots: ['sprite']
    });
    const sprite = made.derivatives.find(item => item.variant === 'sprite');
    if (!sprite) throw new RebuildFailure('DERIVATIVE_UNSUPPORTED');
    const { blob, ...declared } = sprite;
    const derivative: SpaceDerivativeDeclaration = declared;
    step = 'STAGE';
    const [target] = await deps.stage(job, derivative);
    if (!target) throw new RebuildFailure('DERIVATIVE_REJECTED');
    step = 'UPLOAD';
    const put = await deps.fetch(target.url, {
      method: 'PUT',
      headers: { 'Content-MD5': target.contentMd5, 'Content-Type': target.contentType },
      body: blob,
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer'
    });
    await put.body?.cancel().catch(() => undefined);
    if (!put.ok) throw new RebuildFailure('DERIVATIVE_REJECTED');
    step = 'FINISH';
    const finished = await deps.finish(job, {
      outcome: 'ready',
      derivative,
      spriteSpanMs: made.media?.spriteSpanMs ?? null
    });
    if (finished.state !== 'ready') return 'failed';
    deps.rebuilt(job.teamId, job.contentId);
    return 'ready';
  } catch (error) {
    const code =
      error instanceof RebuildFailure
        ? error.message
        : error instanceof Error && /^[A-Z][A-Z0-9_]{1,63}$/u.test(error.message)
          ? error.message
          : `${step}_FAILED`;
    // Seen in the console (no address, no grant): which file, which step, what the browser said.
    const cause =
      error instanceof RebuildFailure && error.cause !== undefined ? error.cause : error;
    console.warn('[sprite-rebuild]', code, {
      objectId: job.objectId,
      step,
      error:
        cause instanceof Error ? `${cause.name}: ${cause.message}`.slice(0, 200) : String(cause)
    });
    await deps.finish(job, { outcome: 'failed', errorCode: code }).catch(() => undefined);
    return 'failed';
  }
}

/** While the R2 space is open and in front, its queued frames are made, one file at a time. */
export function useSpriteRebuilder(teamId: string, enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return;
    let stopped = false;
    let timer: number | null = null;
    // Which files already have their frames made again: their sprite is at recipe 2.
    void spaceStorageApi
      .rebuiltSprites(teamId)
      .then(ids => {
        if (!stopped) rememberRebuiltSprites(teamId, ids);
      })
      .catch(() => undefined);
    const schedule = (delay: number) => {
      if (!stopped) timer = window.setTimeout(() => void tick(), delay);
    };
    const tick = async () => {
      timer = null;
      if (stopped) return;
      if (document.visibilityState !== 'visible') return schedule(IDLE_MS);
      let job: SpaceSpriteRebuild | null;
      try {
        job = await spaceStorageApi.claimSpriteRebuild(teamId);
      } catch {
        return schedule(IDLE_MS);
      }
      if (!job) return schedule(IDLE_MS);
      const outcome = await rebuildOneSprite(job);
      schedule(outcome === 'ready' ? BETWEEN_MS : AFTER_FAILURE_MS);
    };
    // A tab brought back to the front looks again at once, not ten minutes later.
    const onVisible = () => {
      if (document.visibilityState !== 'visible' || timer === null) return;
      window.clearTimeout(timer);
      schedule(BETWEEN_MS);
    };
    document.addEventListener('visibilitychange', onVisible);
    schedule(START_MS);
    return () => {
      stopped = true;
      if (timer !== null) window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [teamId, enabled]);
}
