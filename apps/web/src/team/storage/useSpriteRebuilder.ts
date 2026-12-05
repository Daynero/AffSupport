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
/** Nothing waits, or the tab is behind another: look again later. */
const IDLE_MS = 10 * 60_000;
/** A file this large is not read by a page to make ten small pictures. */
const MAX_SOURCE_BYTES = 512 * 1024 * 1024;

export interface SpriteRebuildDeps {
  sourceUrl: (teamId: string, materialId: string) => Promise<string>;
  fetch: typeof fetch;
  make: SpaceDerivativeMaker;
  stage: typeof spaceStorageApi.stageSpriteRebuild;
  finish: typeof spaceStorageApi.finishSpriteRebuild;
  rebuilt: (teamId: string, contentId: string) => void;
}

const defaultDeps: SpriteRebuildDeps = {
  sourceUrl: async (teamId, materialId) => (await spaceMaterialUrl({ teamId, materialId })).url,
  fetch: (...args) => fetch(...args),
  make: makeSpaceDerivatives,
  stage: (job, derivative) => spaceStorageApi.stageSpriteRebuild(job, derivative),
  finish: (job, outcome) => spaceStorageApi.finishSpriteRebuild(job, outcome),
  rebuilt: markSpriteRebuilt
};

class RebuildFailure extends Error {}

/** One claimed file, to its end; resolves once the server has been told. */
export async function rebuildOneSprite(
  job: SpaceSpriteRebuild,
  deps: SpriteRebuildDeps = defaultDeps
): Promise<'ready' | 'failed'> {
  try {
    if (Number(job.bytes) > MAX_SOURCE_BYTES) throw new RebuildFailure('SOURCE_TOO_LARGE');
    const response = await deps.fetch(await deps.sourceUrl(job.teamId, job.materialId), {
      credentials: 'omit',
      referrerPolicy: 'no-referrer'
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new RebuildFailure('SOURCE_UNAVAILABLE');
    }
    const made = await deps.make(await response.blob(), {
      contentType: job.contentType,
      slots: ['sprite']
    });
    const sprite = made.derivatives.find(item => item.variant === 'sprite');
    if (!sprite) throw new RebuildFailure('DERIVATIVE_UNSUPPORTED');
    const { blob, ...declared } = sprite;
    const derivative: SpaceDerivativeDeclaration = declared;
    const [target] = await deps.stage(job, derivative);
    if (!target) throw new RebuildFailure('DERIVATIVE_REJECTED');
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
    const finished = await deps.finish(job, { outcome: 'ready', derivative });
    if (finished.state !== 'ready') return 'failed';
    deps.rebuilt(job.teamId, job.contentId);
    return 'ready';
  } catch (error) {
    const code =
      error instanceof RebuildFailure
        ? error.message
        : error instanceof Error && /^[A-Z][A-Z0-9_]{1,63}$/u.test(error.message)
          ? error.message
          : 'PROCESS_FAILED';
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
      await rebuildOneSprite(job);
      schedule(BETWEEN_MS);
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
