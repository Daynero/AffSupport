import { useCallback, useEffect, useRef, useState } from 'react';
import type { TeamMaterialRow, ThumbnailSession } from '@video-compressor/shared';
import { FadeImage } from '../../components/ui/index';
import { isR2Space, spaceMaterialOf, spaceMaterialUrl } from '../../api/space-storage';
import { forgetSpaceMediaUrl } from '../storage/spaceMediaUrls';
import { useSpriteRecipesVersion } from '../storage/spriteRecipes';
import { KindIcon } from './KindIcon';
import { TileHoverFrames } from './TileHoverFrames';
import { knownBroken, markBroken } from './brokenPictures';
import type { ThumbnailSessionClient } from './useThumbnailSession';

/**
 * The tile's picture, at the size of a list row.
 *
 * A file's name in the list is introduced by a small picture of the file: an image's own, a
 * video's poster — and, in an R2 space, the same frames under the pointer the tile shows
 * (`TileHoverFrames`, one sprite per clip, fetched only once the pointer rests on it). The
 * session, the addresses and the broken-picture memory are the tile's own; only the frame is
 * smaller. Where there is no picture — not made yet, refused, a kind that has none — the row's
 * kind icon stands in the same box, so the row is as tall before the picture arrives as after.
 *
 * A folder of hundreds draws hundreds of these, so a picture is asked for only once its row has
 * come near the screen; before that it is the icon, which costs nothing.
 */

/** Kinds that have a picture of their own to show. */
export function hasRowPicture(row: TeamMaterialRow): boolean {
  return (row.kind === 'image' || row.kind === 'video') && Boolean(row.thumbnailReady);
}

/** Starts a screen early, so the picture is there before the row scrolls into view. */
const NEAR_SCREEN = '200px 0px';

/** True from the first time the node comes near the viewport; true at once without observers. */
function useNearScreen<T extends Element>(): [React.RefObject<T | null>, boolean] {
  const ref = useRef<T | null>(null);
  const [near, setNear] = useState(() => typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    const node = ref.current;
    if (near || !node) return;
    const observer = new IntersectionObserver(
      entries => {
        if (entries.some(entry => entry.isIntersecting)) {
          setNear(true);
          observer.disconnect();
        }
      },
      { rootMargin: NEAR_SCREEN }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [near]);
  return [ref, near];
}

export function RowThumbnail({
  row,
  client,
  session
}: {
  row: TeamMaterialRow;
  client: ThumbnailSessionClient;
  session: ThumbnailSession | null;
}) {
  // A sprite made again (recipe 2) has an address of its own: build it again when told.
  useSpriteRecipesVersion();
  const onR2 = isR2Space(row.teamId);
  const pictureKey = `${row.id}:${row.driveVersion}${onR2 ? `:${session?.expiresAt ?? ''}` : ''}`;
  const [ref, near] = useNearScreen<HTMLSpanElement>();
  const tileRetried = useRef<string | null>(null);
  const spriteRetried = useRef(false);
  const [broken, setBroken] = useState(() => knownBroken(pictureKey));
  /** A refused R2 picture is asked for once more under a fresh address; this re-renders it. */
  const [, setRetry] = useState(0);
  const startUrl = useCallback(
    async () => (await spaceMaterialUrl({ teamId: row.teamId, materialId: row.id })).url,
    [row.teamId, row.id]
  );
  useEffect(() => {
    setBroken(knownBroken(pictureKey));
  }, [pictureKey]);

  const picture =
    near && !broken && session && hasRowPicture(row) ? client.thumbnailUrl(session, row.id) : null;
  const sprite =
    onR2 && row.kind === 'video' && picture && session && client.spriteUrl
      ? client.spriteUrl(session, row.id)
      : null;

  return (
    <span ref={ref} className="team-explorer-row-thumb" data-has-picture={Boolean(picture)}>
      <KindIcon kind={row.kind} />
      {picture && (
        <FadeImage
          src={picture}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => {
            // An R2 picture's kept address may carry a grant the browser's cache no longer
            // covers: forget it once and take the next from the current grant, as the tile does.
            const contentId = onR2 ? spaceMaterialOf(row.teamId, row.id)?.contentId : null;
            if (
              contentId &&
              tileRetried.current !== pictureKey &&
              forgetSpaceMediaUrl(row.teamId, contentId, 'tile')
            ) {
              tileRetried.current = pictureKey;
              setRetry(value => value + 1);
              return;
            }
            markBroken(pictureKey);
            setBroken(true);
          }}
        />
      )}
      {sprite && (
        <TileHoverFrames
          url={sprite}
          startUrl={startUrl}
          onUnavailable={() => {
            const contentId = spaceMaterialOf(row.teamId, row.id)?.contentId;
            if (spriteRetried.current || !contentId) return;
            spriteRetried.current = true;
            if (forgetSpaceMediaUrl(row.teamId, contentId, 'sprite')) setRetry(value => value + 1);
          }}
        />
      )}
    </span>
  );
}
