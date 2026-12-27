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
import {
  forgetFound,
  forgetPaid,
  foundKnown,
  recalledFound,
  rememberFound,
  rememberPaid
} from './foundMemory';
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

/**
 * The job at the price the button showed, or null when the person agreed to another price: it is
 * shown first and nothing is asked. A button with no price is sent as it was shown, 0: the
 * server answers what was paid for before, and refuses the rest (`PRICE_CHANGED`) uncharged.
 */
export function agreedJob(job: PaidJob, agreed: number | null | undefined): PaidJob | null {
  if (agreed === undefined || agreed === job.price) return job;
  return agreed === 0 ? { ...job, price: 0 } : null;
}

/** The button showed no price, and this content was not paid for: the price is to be shown. */
export class NotPaidFor extends Error {}

export interface FindInput {
  teamId: string;
  videoId: string;
  /** The person agreed to pay nothing: a content not paid for is refused before it is read. */
  free?: boolean;
  /** What the app says it is doing; `asking` while the shots are asked about. */
  onProgress: ReinsertScanHandlers['onProgress'];
  /** Answers the shots: the paid step, the caller's own. */
  ask(asking: ReinsertAsking): Promise<ReinsertLabel[]>;
  signal: AbortSignal;
}

/**
 * Looks for the old inserts of a video of the space; answers them with the content they were
 * found in. A stop ends the app's work (`scanReinsert` cancels it).
 *
 * A search this person made of this very content on this device is answered at once from what
 * was kept of it (`foundMemory`): the app reads nothing and `ask` is not called.
 */
export async function findInserts(
  input: FindInput
): Promise<{ contentId: string; found: FoundInserts }> {
  const { teamId, videoId, signal } = input;
  const address = await spaceMaterialUrl({ teamId, materialId: videoId });
  const contentKey = address.facts.contentId;
  if (!contentKey) throw new Error('NOT_FOUND');
  const kept = recalledFound(teamId, videoId, contentKey);
  if (kept) return { contentId: contentKey, found: kept };
  // What is kept is of another content (the video was replaced): the button shows a price again.
  forgetFound(teamId, videoId);
  forgetPaid(teamId, videoId, contentKey);
  if (input.free && !foundKnown(teamId, videoId, contentKey)) throw new NotPaidFor();
  const grant = await teamApi.requestDownload(teamId, videoId, 'agent');
  if (grant.kind !== 'agent') throw new Error('AGENT_UPDATE_REQUIRED');
  signal.throwIfAborted();
  const found = await scanReinsert(
    { contentKey, transfer: { transferUrl: grant.transferUrl, grant: grant.grant } },
    {
      onProgress: input.onProgress,
      ask: async asking => {
        const labels = await input.ask(asking);
        // Paid for from here on, whatever becomes of the search.
        rememberPaid(teamId, videoId, contentKey);
        return labels;
      }
    },
    signal
  );
  // A search with no places is not kept: nothing was asked, so nothing is saved by it.
  if (found.slots.length) rememberFound(teamId, videoId, contentKey, found);
  return { contentId: contentKey, found };
}
