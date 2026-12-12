/**
 * The pictures of an R2 space's search results (owner, 2026-12-04).
 *
 * A folder page says, per row, which content an R2 file is and whether its tile exists; a search
 * answer says neither, so every result in an R2 space showed the kind's glyph instead of its
 * picture — and a grid of glyphs is no way to look for a creative. The results' content ids are
 * read once (the same route a task attachment uses), and the tile is asked for by address: a tile
 * that is not made yet fails to load and the glyph comes back, as on the folder's own grid.
 */

import { useEffect, useState } from 'react';
import {
  SPACE_MUTATION_BATCH,
  SPACE_TILE_VARIANT,
  type CatalogMaterialItem,
  type ThumbnailSession
} from '@video-compressor/shared';
import { isR2Space, spaceMaterialOf, spaceStorageApi } from '../../api/space-storage';
import { stableSpaceMediaUrl } from '../storage/spaceMediaUrls';

const pictured = (material: CatalogMaterialItem) =>
  material.kind !== 'folder' && (material.category === 'image' || material.category === 'video');

/** Reads what the files host needs of the results it does not know yet; re-renders once known. */
export function useR2ResultFacts(
  teamId: string | null,
  items: readonly CatalogMaterialItem[]
): number {
  const [known, setKnown] = useState(0);
  const missing =
    teamId && isR2Space(teamId)
      ? items
          .filter(item => pictured(item) && !spaceMaterialOf(teamId, item.id)?.contentId)
          .map(item => item.id)
          .slice(0, SPACE_MUTATION_BATCH)
      : [];
  const key = missing.join(',');
  useEffect(() => {
    if (!teamId || !key) return;
    let live = true;
    spaceStorageApi
      .readMaterials(teamId, key.split(','))
      .then(() => {
        if (live) setKnown(value => value + 1);
      })
      // A result without its picture keeps its glyph; the search itself is not refused.
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [teamId, key]);
  return known;
}

/** The tile of an R2 result whose content is known, whether or not the tile is made yet. */
export function r2ResultPicture(
  session: ThumbnailSession | null,
  material: CatalogMaterialItem
): string | null {
  if (!session || !pictured(material) || !isR2Space(session.teamId)) return null;
  const contentId = spaceMaterialOf(session.teamId, material.id)?.contentId;
  if (!contentId) return null;
  return stableSpaceMediaUrl({
    filesOrigin: session.endpoint,
    teamId: session.teamId,
    contentId,
    grant: session.token,
    variant: SPACE_TILE_VARIANT
  });
}

/**
 * The hover frames of an R2 video result whose content is known (owner, 2026-12-04: «hover як у
 * провіднику» on launches). A read result does not say whether the frames are made yet, so they
 * are asked for by address, as the tile is: frames not made yet fail once, on the first hover,
 * and the poster stands.
 */
export function r2ResultSprite(
  session: ThumbnailSession | null,
  material: CatalogMaterialItem
): string | null {
  if (!session || material.category !== 'video' || !isR2Space(session.teamId)) return null;
  const contentId = spaceMaterialOf(session.teamId, material.id)?.contentId;
  if (!contentId) return null;
  return stableSpaceMediaUrl({
    filesOrigin: session.endpoint,
    teamId: session.teamId,
    contentId,
    grant: session.token,
    variant: 'sprite'
  });
}
