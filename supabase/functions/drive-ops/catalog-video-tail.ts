/**
 * The video tail of the FOREGROUND catalog path (086).
 *
 * The background claim (`space-storage/catalog-variant-recovery.ts`) hands a video tail's
 * candidates to an agent that said `tailVideo`. A fast catalog with the web open takes the
 * foreground path instead (`variant_process`), which used to carry none, so a variation set to
 * end with a video came out with the picture. This builds the same draw for that path, from the
 * same `drawTailVideos`. Anything that goes wrong leaves the candidates out: the agent makes the
 * picture, as an agent that never asked would.
 */
// @deno-types="../../../packages/shared/dist/team/restitch.d.ts"
import { RESTITCH_TAIL_VIDEO_CAPABILITY } from '../../../packages/shared/dist/team/restitch.js';
import type { ServiceRpcClient } from '../_shared/credentials.ts';
import { writeSpaceStorageJournal } from '../_shared/space-storage-journal.ts';
import { BUILD_ID } from '../../../packages/shared/dist/release.js';
import { spaceRpcError } from '../space-storage/handler.ts';
import { drawTailVideos, type TailDraw } from '../space-storage/tail.ts';

/** The public addresses of `space-storage/agent/source` and `space-storage/agent/tail`. */
export interface CatalogVideoTailEndpoints {
  sourceUrl: string;
  tailUrl: string;
}

/**
 * The draw for one claim, or undefined when the agent did not say it can cut a video tail
 * (its `tailVideo` is below the capability) or no addresses are known.
 */
export function catalogVideoTailDraw(
  service: ServiceRpcClient,
  requested: unknown,
  endpoints: CatalogVideoTailEndpoints | undefined
): ((context: { teamId: string; actorId: string }) => Promise<TailDraw | null>) | undefined {
  if (
    !endpoints ||
    typeof requested !== 'number' ||
    !Number.isFinite(requested) ||
    requested < RESTITCH_TAIL_VIDEO_CAPABILITY
  )
    return undefined;
  return async context => {
    try {
      return await drawTailVideos(
        {
          actorId: context.actorId,
          rpc: async (name, args) => {
            const { data, error } = await service.rpc(name, args);
            if (error) throw spaceRpcError(error);
            return data;
          },
          bucket: null,
          readGrant: null,
          journal: entry => writeSpaceStorageJournal(service, entry),
          operationId: crypto.randomUUID(),
          client: { kind: 'server', version: BUILD_ID },
          sourceUrl: endpoints.sourceUrl,
          tailUrl: endpoints.tailUrl
        },
        context.teamId
      );
    } catch {
      return null;
    }
  };
}
