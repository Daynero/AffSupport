import {
  SPACE_LINK_ITEMS_MAX,
  type SpaceLinksCloseResult,
  type SpaceLinksCount
} from '@video-compressor/shared';
import { spaceStorageApi } from '../../api/space-storage';
import { TeamApiError } from '../../api/team';

/** What closing works through; a test hands in its own. */
export type CloseLinksClient = Pick<typeof spaceStorageApi, 'countShareLinks' | 'closeShareLinks'>;

const RETRY_DELAYS_MS = [500, 2000];

function portionsOf(ids: readonly string[]): string[][] {
  const portions: string[][] = [];
  for (let start = 0; start < ids.length; start += SPACE_LINK_ITEMS_MAX)
    portions.push(ids.slice(start, start + SPACE_LINK_ITEMS_MAX));
  return portions;
}

export async function countLinks(
  teamId: string,
  ids: readonly string[],
  client: CloseLinksClient = spaceStorageApi
): Promise<SpaceLinksCount> {
  const total = { closable: 0, inAds: 0, notYours: 0 };
  for (const portion of portionsOf(ids)) {
    const part = await client.countShareLinks(teamId, portion);
    total.closable += part.closable;
    total.inAds += part.inAds;
    total.notYours += part.notYours;
  }
  return total;
}

/** A lost answer is asked for again: the press is named, so nothing is counted twice. */
async function closePortion(
  client: CloseLinksClient,
  ...args: Parameters<CloseLinksClient['closeShareLinks']>
): Promise<SpaceLinksCloseResult> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await client.closeShareLinks(...args);
    } catch (cause) {
      const delay = RETRY_DELAYS_MS[attempt];
      const final = cause instanceof TeamApiError && !cause.retryable;
      if (final || delay === undefined) throw cause;
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }
}

export interface CloseLinksOutcome {
  closed: number;
  /** Still open among what was asked for: the server stopped taking them. */
  remaining: number;
  inAds: number;
  notYours: number;
}

/**
 * Closes portion by portion until the server has nothing left to take. The folder is read anew
 * every time, so files added meanwhile are closed too; a portion that closes nothing ends it, and
 * what is left is told rather than tried for ever.
 */
export async function closeLinks(
  input: {
    teamId: string;
    ids: readonly string[];
    request: string;
    includeAds: boolean;
    onProgress: (closed: number) => void;
  },
  client: CloseLinksClient = spaceStorageApi
): Promise<CloseLinksOutcome> {
  const outcome = { closed: 0, remaining: 0, inAds: 0, notYours: 0 };
  for (const portion of portionsOf(input.ids)) {
    let before = -1;
    for (;;) {
      const result = await closePortion(
        client,
        input.teamId,
        portion,
        input.request,
        input.includeAds
      );
      // `closed` is the whole press, over every portion of a long selection.
      outcome.closed = result.closed;
      input.onProgress(result.closed);
      if (result.remaining === 0 || result.closed === before) {
        outcome.remaining += result.remaining;
        outcome.inAds += result.inAds;
        outcome.notYours += result.notYours;
        break;
      }
      before = result.closed;
    }
  }
  return outcome;
}
