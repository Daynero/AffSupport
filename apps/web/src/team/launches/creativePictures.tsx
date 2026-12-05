import { useState } from 'react';
import { ImageIcon, Play, Video } from 'lucide-react';
import type { CatalogMaterialItem, LaunchCreativeKind } from '@video-compressor/shared';
import { teamApi } from '../../api/team.js';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons.js';
import { useThumbnailSession } from '../explorer/useThumbnailSession.js';
import { r2ResultPicture, r2ResultSprite, useR2ResultFacts } from '../explorer/r2ResultPictures.js';
import { TileHoverFrames } from '../explorer/TileHoverFrames.js';
import { useSpriteRecipesVersion } from '../storage/spriteRecipes.js';

/**
 * The pictures of a launch's creatives, wherever a launch shows them (owner, 2026-12-04): the
 * source files from the explorer, not the re-stitched copies, and a video's frames under the
 * pointer as on the explorer's own tiles.
 *
 * One thumbnail session per space serves them all. In an R2 space the files' content is read
 * once (the route the explorer's search uses), so a launch opened straight from a link shows
 * pictures too; a file whose picture is not made yet keeps its glyph.
 */
export interface CreativePictures {
  picture: (materialId: string) => string | null;
  /** A video's hover frames; null for a picture, a Drive space, or a file without them. */
  sprite: (materialId: string) => string | null;
}

const asItem = (id: string, kind: LaunchCreativeKind | null) =>
  ({ id, kind: 'file', category: kind ?? 'video' }) as unknown as CatalogMaterialItem;

export function useCreativePictures(
  teamId: string | null | undefined,
  materialIds: readonly string[],
  kind: LaunchCreativeKind | null,
  options: {
    enabled?: boolean;
    /** False where a list reads the facts of all its launches at once (useLaunchCardFacts). */
    readFacts?: boolean;
  } = {}
): CreativePictures {
  const on = Boolean(teamId) && (options.enabled ?? true) && materialIds.length > 0;
  // A sprite made again (recipe 2), or a refused address forgotten: build the addresses again.
  useSpriteRecipesVersion();
  const session = useThumbnailSession({ teamId: teamId ?? '', client: teamApi, enabled: on });
  useR2ResultFacts(
    on && (options.readFacts ?? true) ? teamId! : null,
    materialIds.map(id => asItem(id, kind))
  );
  return {
    picture: id =>
      session
        ? (teamApi.thumbnailUrl(session, id) ?? r2ResultPicture(session, asItem(id, kind)))
        : null,
    // A file read by id (not listed in a folder) is not known to have frames: asked by address.
    sprite: id =>
      session && kind !== 'image'
        ? (teamApi.spriteUrl(session, id) ?? r2ResultSprite(session, asItem(id, kind)))
        : null
  };
}

/**
 * The R2 facts of every creative on a list of launch cards, read in batches by the list, not by
 * each card: a page of a hundred launches is a handful of reads, not a hundred.
 */
export function useLaunchCardFacts(
  teamId: string,
  launches: readonly { creativeMaterialIds?: string[]; creativeKind?: LaunchCreativeKind }[]
): void {
  useR2ResultFacts(
    teamId,
    launches.flatMap(launch =>
      (launch.creativeMaterialIds ?? []).map(id => asItem(id, launch.creativeKind ?? null))
    )
  );
}

/**
 * One creative's picture: the file's tile, or its kind's glyph while there is none, a play mark
 * on a video, and the video's frames under the pointer. Fills the box its parent gives it.
 */
export function CreativePicture({
  picture,
  sprite,
  kind
}: {
  picture: string | null;
  sprite?: string | null;
  kind: LaunchCreativeKind | null;
}) {
  const [broken, setBroken] = useState<string | null>(null);
  const shown = picture !== null && broken !== picture;
  return (
    <>
      {shown ? (
        // Lazy: a page of launches names hundreds of files, and a Drive picture is a call to
        // Drive; only the ones in view (and in the row's scrolled part) are asked for.
        <img
          src={picture ?? undefined}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setBroken(picture)}
        />
      ) : kind === 'image' ? (
        <ImageIcon size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
      ) : (
        // No poster yet: one mark that says «video», not a picture icon with a play badge on it.
        <Video size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
      )}
      {shown && kind !== 'image' && sprite ? <TileHoverFrames url={sprite} /> : null}
      {shown && kind !== 'image' && (
        <span className="launch-creative-play">
          <Play size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
        </span>
      )}
    </>
  );
}
