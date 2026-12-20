/**
 * Finding the old inserts of a finished video (088), apart from React: the Soty app on this
 * computer reads the video, the shots it cannot tell apart are asked about (the paid step,
 * `reinsert-find`), and the places come back. The editor's search (`useFinding`) and the new
 * version made without the editor (`reinsertVersion`) both go this way.
 *
 * What is paid for is one job per person, video and prompt: its key is made of the shots the app
 * hands over, the person, the video and the prompt's version, and of nothing a caller chooses,
 * so the same person asking again about the same video is answered with what the server kept,
 * for nothing.
 */

import {
  REINSERT_PROMPT_VERSION,
  reinsertFindPrice,
  type FoundInserts,
  type ReinsertLabel
} from '@video-compressor/shared';
import { spaceMaterialUrl } from '../../api/space-storage';
import { teamApi } from '../../api/team';
import { privateCacheActor } from '../../team/private-cache-scope';
import type { PaidJob } from '../../studio/ai/paidStep';
import { scanReinsert, type ReinsertAsking, type ReinsertScanHandlers } from '../api';

/** The paid step that labels the shots the app handed over. */
export function reinsertFindJob(
  teamId: string,
  videoId: string,
  asking: Pick<ReinsertAsking, 'durationMs' | 'frames'>
): PaidJob {
  return {
    fn: 'reinsert-find',
    // The function counts the price from the length the app read; so does this.
    price: reinsertFindPrice(asking.durationMs),
    body: {
      durationMs: asking.durationMs,
      frames: asking.frames.map(({ n, jpeg }) => ({ n, jpeg }))
    },
    // The person too: the server keeps a key for the person who paid for it, and a colleague
    // asking about the same video would be refused with it (`KEY_REUSED`) and pay again.
    about: [teamId, privateCacheActor(), videoId, REINSERT_PROMPT_VERSION]
  };
}

export interface FindInput {
  teamId: string;
  videoId: string;
  /** What the app says it is doing; `asking` while the shots are asked about. */
  onProgress: ReinsertScanHandlers['onProgress'];
  /** Answers the shots: the paid step, the caller's own. */
  ask(asking: ReinsertAsking): Promise<ReinsertLabel[]>;
  signal: AbortSignal;
}

/**
 * Looks for the old inserts of a video of the space; answers them with the content they were
 * found in. A stop ends the app's work (`scanReinsert` cancels it).
 */
export async function findInserts(
  input: FindInput
): Promise<{ contentId: string; found: FoundInserts }> {
  const { teamId, videoId, signal } = input;
  const address = await spaceMaterialUrl({ teamId, materialId: videoId });
  const contentKey = address.facts.contentId;
  if (!contentKey) throw new Error('NOT_FOUND');
  const grant = await teamApi.requestDownload(teamId, videoId, 'agent');
  if (grant.kind !== 'agent') throw new Error('AGENT_UPDATE_REQUIRED');
  signal.throwIfAborted();
  const found = await scanReinsert(
    { contentKey, transfer: { transferUrl: grant.transferUrl, grant: grant.grant } },
    { onProgress: input.onProgress, ask: input.ask },
    signal
  );
  return { contentId: contentKey, found };
}
