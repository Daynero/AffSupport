/**
 * What the clips of a re-stitch show: the pictures its two ends draw from, for the settings screen
 * and for whoever says beforehand how a video will be stitched (the Studio's export).
 */

import { useCallback, useMemo } from 'react';
import type {
  CatalogMaterialItem,
  RestitchSlot,
  RestitchSourcesListing
} from '@video-compressor/shared';
import type { RestitchPoolVideos } from '../../../api/team';
import type { RestitchTimelineSlot } from '../../../components/ui/index';
import { r2ResultPicture, useR2ResultFacts } from '../../explorer/r2ResultPictures';
import {
  useThumbnailSession,
  type ThumbnailSessionClient
} from '../../explorer/useThumbnailSession';
import type { RestitchDefaultsClient } from '../RestitchDefaultsSection';
import { BUILTIN_PICTURES, builtinSlot, type RestitchForm } from './restitch-form';
import { useRefusedPictureRetry } from './useRefusedPictureRetry';
import { useRestitchFolderCovers } from './useRestitchFolderCovers';

const NO_THUMBNAILS: ThumbnailSessionClient = {
  mintThumbnailSession: () => Promise.reject(new Error('NO_THUMBNAILS')),
  thumbnailUrl: () => ''
};

export function useRestitchClips({
  teamId,
  client,
  listing,
  videos,
  form
}: {
  teamId: string;
  client: Pick<RestitchDefaultsClient, 'mintThumbnailSession' | 'thumbnailUrl' | 'listMaterials'>;
  listing: RestitchSourcesListing | null;
  videos: RestitchPoolVideos | null;
  form: Pick<RestitchForm, 'startEnabled' | 'endEnabled' | 'endKind'>;
}) {
  /*
   * Thumbnails come from the explorer's one session per space, so the pictures a slot draws
   * from are seen, not only counted. Without a session the tiles keep their glyphs.
   */
  const thumbnails = useMemo<ThumbnailSessionClient | null>(
    () =>
      client.mintThumbnailSession && client.thumbnailUrl
        ? { mintThumbnailSession: client.mintThumbnailSession, thumbnailUrl: client.thumbnailUrl }
        : null,
    [client.mintThumbnailSession, client.thumbnailUrl]
  );
  const session = useThumbnailSession({
    teamId,
    client: thumbnails ?? NO_THUMBNAILS,
    enabled: Boolean(thumbnails && listing)
  });
  /*
   * A folder's face is its first picture (owner 2026-12-07): the folder is listed the way the
   * explorer lists it, and the picture shown is the explorer's thumbnail of it — never the file.
   */
  const folderCovers = useRestitchFolderCovers(
    teamId,
    listing,
    thumbnails ? client.listMaterials : undefined,
    client
  );
  // An R2 file's tile is asked for by its content, which a settings page opened cold does not
  // know yet: read it once for the pools' files, as the explorer's search does (086 — a video
  // of the end showed an empty tile until the explorer had been visited).
  const poolFileIds = [
    ...new Set([
      ...(['start', 'end'] as const).flatMap(slot =>
        (listing?.pools[slot].sources ?? []).flatMap(source =>
          source.kind === 'file' && source.materialId ? [source.materialId] : []
        )
      ),
      // A folder's face is its first picture: that picture needs its content too.
      ...[...(folderCovers?.values() ?? [])].flatMap(pictures => pictures?.slice(0, 3) ?? [])
    ])
  ].join(',');
  const poolFiles = useMemo(
    () =>
      poolFileIds
        ? poolFileIds
            .split(',')
            .map(id => ({ id, kind: 'file', category: 'image' }) as CatalogMaterialItem)
        : [],
    [poolFileIds]
  );
  const factsRead = useR2ResultFacts(session ? teamId : null, poolFiles);
  // A refused picture is asked for once more under the current grant (see the hook).
  const pictureRetry = useRefusedPictureRetry(teamId);
  const { track: trackPicture, revision: pictureRevision } = pictureRetry;
  const thumbnailFor = useCallback(
    (materialId: string) => {
      void pictureRevision; // a new revision means: build the address again
      void factsRead; // so does content that has just become known
      const url =
        session && thumbnails
          ? (thumbnails.thumbnailUrl(session, materialId) ??
            // R2: a folder read knows the content, not whether the tile is made; ask by address.
            r2ResultPicture(session, {
              id: materialId,
              kind: 'file',
              category: 'image'
            } as CatalogMaterialItem))
          : null;
      trackPicture(materialId, url);
      return url;
    },
    // `factsRead` changes once content is known, so the tiles are asked for again.
    [session, thumbnails, factsRead, trackPicture, pictureRevision]
  );

  /** A folder's first picture with a face; undefined while that is still being found out. */
  const folderCoverFor = useCallback(
    (folderId: string): string | null | undefined => {
      const pictures = folderCovers?.get(folderId);
      if (pictures === undefined) return folderCovers ? undefined : null;
      if (pictures.length === 0) return null;
      if (!session) return undefined;
      for (const pictureId of pictures) {
        const url = thumbnailFor(pictureId);
        if (url) return url;
      }
      return null;
    },
    [folderCovers, session, thumbnailFor]
  );

  /**
   * What a clip shows: the face of its first own source — a picture, or a folder's first
   * picture — or Soty's when it has none; `pending` while that face is on its way.
   */
  const clipOf = (slot: RestitchSlot): RestitchTimelineSlot => {
    const enabled = slot === 'start' ? form.startEnabled : form.endEnabled;
    const pool = listing?.pools[slot] ?? null;
    const builtin = builtinSlot(enabled, pool);
    let image: string | null = builtin ? BUILTIN_PICTURES[slot] : null;
    let pending = false;
    if (!builtin && thumbnails) {
      const videoEnd = slot === 'end' && form.endKind === 'video';
      for (const source of pool?.sources ?? []) {
        if (!source.materialId) continue;
        // A video end shows one of its videos (086); a picture slot, one of its pictures.
        if (videoEnd) {
          if (source.kind !== 'file' || !videos?.sources[source.materialId]) continue;
        } else if (source.availability !== 'available') continue;
        const face =
          source.kind === 'file'
            ? session
              ? thumbnailFor(source.materialId)
              : undefined
            : folderCoverFor(source.materialId);
        if (face === undefined) {
          pending = true;
          break;
        }
        if (face) {
          image = face;
          break;
        }
      }
    }
    // A video end counts its videos, as the pool below it does (086).
    const count =
      slot === 'end' && form.endKind === 'video'
        ? (videos?.count ?? 0)
        : (pool?.eligibleCount ?? 0);
    return { enabled, image, pending, count, builtin };
  };

  return {
    clipOf,
    thumbnailFor: thumbnails ? thumbnailFor : undefined,
    folderCoverFor: folderCovers ? folderCoverFor : undefined
  };
}
