/**
 * What the clips of a re-stitch show: the pictures its two ends draw from, for the settings screen
 * and for whoever says beforehand how a video will be stitched (the Studio's export).
 */

import type { RestitchSlot, RestitchSourcesListing } from '@video-compressor/shared';
import type { RestitchPoolVideos } from '../../../api/team';
import type { RestitchTimelineSlot } from '../../../components/ui/index';
import { ownLevel, takenOf } from '../../restitch/restitchPools';
import { BUILTIN_PICTURES, builtinSlot, type RestitchForm } from './restitch-form';
import type { RestitchLevels } from './useRestitchLevels';
import { useRestitchTiles, type RestitchTilesClient } from './useRestitchTiles';

export function useRestitchClips({
  teamId,
  client,
  listing,
  videos,
  levels,
  form
}: {
  teamId: string;
  client: RestitchTilesClient;
  listing: RestitchSourcesListing | null;
  videos: RestitchPoolVideos | null;
  /** The team's files, the space's and one's own (102); null where files have no levels. */
  levels: RestitchLevels | null;
  form: Pick<RestitchForm, 'startEnabled' | 'endEnabled' | 'endKind'>;
}) {
  const { ready, thumbnailFor, folderCoverFor } = useRestitchTiles(teamId, listing, client);

  /**
   * What a clip shows: the face of its first own source — a picture, or a folder's first
   * picture — or Soty's when it has none; `pending` while that face is on its way.
   */
  const clipOf = (slot: RestitchSlot): RestitchTimelineSlot => {
    const enabled = slot === 'start' ? form.startEnabled : form.endEnabled;
    const videoEnd = slot === 'end' && form.endKind === 'video';
    if (levels) return levelClip(levels, slot, enabled, videoEnd);
    const pool = listing?.pools[slot] ?? null;
    const builtin = builtinSlot(enabled, pool);
    let image: string | null = builtin ? BUILTIN_PICTURES[slot] : null;
    let pending = false;
    if (!builtin && thumbnailFor) {
      for (const source of pool?.sources ?? []) {
        if (!source.materialId) continue;
        // A video end shows one of its videos (086); a picture slot, one of its pictures.
        // A folder's face is a picture while it has one, so for a video only a folder of videos is asked.
        if (videoEnd) {
          if (!videos?.sources[source.materialId]) continue;
          if (source.kind === 'folder' && source.imageCount > 0) continue;
        } else if (source.availability !== 'available') continue;
        else if (source.kind === 'folder' && source.imageCount === 0) continue;
        const face =
          source.kind === 'file'
            ? ready
              ? thumbnailFor(source.materialId)
              : undefined
            : folderCoverFor
              ? folderCoverFor(source.materialId)
              : null;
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
    const count = videoEnd ? (videos?.count ?? 0) : (pool?.eligibleCount ?? 0);
    return { enabled, image, pending, count, builtin };
  };
  /** The same with levels (102): all that is taken is counted, and the first of it shows its face. */
  const levelClip = (
    { pools, sharedFiles, tile }: RestitchLevels,
    slot: RestitchSlot,
    enabled: boolean,
    videoEnd: boolean
  ): RestitchTimelineSlot => {
    const taken = takenOf(pools, pools[slot], videoEnd);
    const clip = { enabled, count: taken.total, builtin: enabled && taken.total === 0 };
    const [first] = taken.levels;
    if (!first)
      return { ...clip, image: clip.builtin ? BUILTIN_PICTURES[slot] : null, pending: false };
    if (first.level !== ownLevel(pools)) {
      const read = sharedFiles(slot, first.level);
      const face = read?.files.find(file => !file.off && (file.kind === 'video') === videoEnd);
      return { ...clip, image: face ? tile(face) : null, pending: !read };
    }
    const faces = (listing?.pools[slot].sources ?? []).flatMap(
      ({ materialId, kind, availability, imageCount }) => {
        // Who does not count the videos is still not shown one as a picture.
        if (!materialId || (!videoEnd && availability !== 'available')) return [];
        const holdsVideo = Boolean(videos?.sources[materialId]);
        if (kind === 'folder')
          return (videoEnd ? holdsVideo && imageCount === 0 : imageCount > 0)
            ? [folderCoverFor ? folderCoverFor(materialId) : null]
            : [];
        return holdsVideo === videoEnd ? [thumbnailFor?.(materialId) ?? null] : [];
      }
    );
    return {
      ...clip,
      image: faces.find(Boolean) ?? null,
      pending: faces.includes(undefined)
    };
  };

  return { clipOf, thumbnailFor, folderCoverFor };
}
