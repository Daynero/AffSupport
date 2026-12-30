/**
 * The faces of the files a pool is kept with: a file's own tile, and a folder's first picture
 * (102). What `RestitchDefaultsSection` does for the space's own pools, for a list kept elsewhere.
 */

import { useCallback, useMemo } from 'react';
import type {
  CatalogMaterialItem,
  RestitchSourcesListing,
  ThumbnailSession
} from '@video-compressor/shared';
import { r2ResultPicture, useR2ResultFacts } from '../../explorer/r2ResultPictures';
import {
  useThumbnailSession,
  type ThumbnailSessionClient
} from '../../explorer/useThumbnailSession';
import type { RestitchSourcePoolClient } from '../RestitchSourcePool';
import { useRefusedPictureRetry } from './useRefusedPictureRetry';
import { useRestitchFolderCovers } from './useRestitchFolderCovers';

export interface RestitchTilesClient {
  listMaterials?: RestitchSourcePoolClient['listMaterials'];
  mintThumbnailSession?: (teamId: string) => Promise<ThumbnailSession>;
  thumbnailUrl?: (session: ThumbnailSession, materialId: string) => string;
}

const NO_THUMBNAILS: ThumbnailSessionClient = {
  mintThumbnailSession: () => Promise.reject(new Error('NO_THUMBNAILS')),
  thumbnailUrl: () => ''
};
const picture = (id: string) => ({ id, kind: 'file', category: 'image' }) as CatalogMaterialItem;

export function useRestitchTiles(
  teamId: string,
  listing: RestitchSourcesListing | null,
  client: RestitchTilesClient
) {
  const { mintThumbnailSession, thumbnailUrl } = client;
  const thumbnails = useMemo<ThumbnailSessionClient | null>(
    () => (mintThumbnailSession && thumbnailUrl ? { mintThumbnailSession, thumbnailUrl } : null),
    [mintThumbnailSession, thumbnailUrl]
  );
  const session = useThumbnailSession({
    teamId,
    client: thumbnails ?? NO_THUMBNAILS,
    enabled: Boolean(thumbnails && listing)
  });
  const covers = useRestitchFolderCovers(
    teamId,
    listing,
    thumbnails ? client.listMaterials : undefined,
    client
  );
  // The tile of a file goes by its content, which is read once for all of them.
  const wanted = [
    ...new Set([
      ...(['start', 'end'] as const).flatMap(slot =>
        (listing?.pools[slot].sources ?? []).flatMap(source =>
          source.kind === 'file' && source.materialId ? [source.materialId] : []
        )
      ),
      ...[...(covers?.values() ?? [])].flatMap(pictures => pictures?.slice(0, 3) ?? [])
    ])
  ].join(',');
  const files = useMemo(() => (wanted ? wanted.split(',').map(picture) : []), [wanted]);
  const facts = useR2ResultFacts(session ? teamId : null, files);
  const { track, revision } = useRefusedPictureRetry(teamId);

  const thumbnailFor = useCallback(
    (materialId: string) => {
      void revision; // a new revision means: build the address again
      void facts; // so does content that has just become known
      const url =
        session && thumbnails
          ? (thumbnails.thumbnailUrl(session, materialId) ??
            r2ResultPicture(session, picture(materialId)))
          : null;
      track(materialId, url);
      return url;
    },
    [session, thumbnails, facts, track, revision]
  );
  /** A folder's first picture with a face; undefined while that is still being found out. */
  const folderCoverFor = useCallback(
    (folderId: string): string | null | undefined => {
      const pictures = covers?.get(folderId);
      if (pictures === undefined) return covers ? undefined : null;
      if (pictures.length === 0) return null;
      if (!session) return undefined;
      return pictures.map(thumbnailFor).find(Boolean) ?? null;
    },
    [covers, session, thumbnailFor]
  );
  return {
    thumbnailFor: thumbnails ? thumbnailFor : undefined,
    folderCoverFor: covers ? folderCoverFor : undefined
  };
}
