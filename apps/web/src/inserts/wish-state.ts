/**
 * What the wish has come to on the montage that is on screen: the shares it asks for beside the
 * ones there are, and the words nothing has carried out yet. Drawn by `WishLines`.
 */

import { tallyShares, type InsertPlacement, type ShareTally } from '@video-compressor/shared';
import { insertClipOf } from '../studio/montage/document';
import type { ClipFacts } from '../studio/montage/types';
import type { InsertsSetup } from './job';
import { readWish, wishFolders } from './mix-wish';

export interface WishState {
  shares: ShareTally[];
  /** The montage is not as the wish says, and there are clips to make it so. */
  apart: boolean;
  /** What only the paid step follows, while it has not been asked with these words. */
  undone: string;
}

export function wishState({
  setup,
  placements,
  clips,
  asked
}: {
  setup: Pick<InsertsSetup, 'wish' | 'folders'>;
  placements: readonly InsertPlacement[];
  clips: readonly ClipFacts[];
  /** The plan that lies there was asked with the wish as it is. */
  asked: boolean;
}): WishState {
  const { shares: said, undone } = readWish(setup.wish, wishFolders(setup));
  const tally = tallyShares(said, placements, clips.map(insertClipOf));
  // Clips that are still being read are not clips that ran out.
  const shares = clips.length ? tally : tally.map(share => ({ ...share, short: false }));
  return {
    shares,
    apart:
      clips.length > 0 &&
      placements.length > 0 &&
      shares.some(({ count, wanted, short }) => wanted !== null && !short && count !== wanted),
    undone: asked ? '' : undone
  };
}
