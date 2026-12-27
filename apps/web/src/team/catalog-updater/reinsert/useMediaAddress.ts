/**
 * The address of one file of the space for a player of the «Replace inserts» window (088), in
 * both of its modes: a new version of a video, and another video for a catalog.
 */

import { useEffect, useState } from 'react';
import { TeamApiError, teamApi } from '../../../api/team';
import { spaceStorageApi } from '../../../api/space-storage';
import { teamErrorCodeOf } from '../../errors';
import { useFreshAddress } from '../../preview/useFreshAddress';

/** The pause before the first read is tried again; it doubles up to `READ_AGAIN_MAX_MS`. */
export const READ_AGAIN_MS = 1500;
export const READ_AGAIN_MAX_MS = 15_000;

/**
 * A file's address for a player, renewed when it runs out. `missing`: the space has no such file
 * to play (the old version's file was emptied from the trash).
 *
 * The file is read from the space before its address is built: «Replace» swaps the contents of
 * the video and of the candidate's file under the same ids, and an address built from what this
 * page remembered of them would play the other version.
 *
 * A read the storage did not answer is asked again for as long as the player is shown: the
 * player shows «loading» meanwhile, and one busy moment of the storage left it there for good
 * (2026-12-21, the «was» side of a swap after one 546). A refusal is not asked again.
 *
 * `contents` names what the file holds, where it can change under the same id while the player
 * is shown: another name reads the address again, and the player keeps the old one until then.
 */
export function useMediaAddress(teamId: string, materialId: string | null, contents = '') {
  const [media, setMedia] = useState<{
    id: string;
    src: string | null;
    expiresAt: string;
    missing: boolean;
  } | null>(null);
  useEffect(() => {
    if (!materialId) return;
    let live = true;
    let again: ReturnType<typeof setTimeout> | undefined;
    const read = (attempt: number) => {
      void spaceStorageApi
        .readMaterials(teamId, [materialId])
        .then(() => teamApi.previewMaterial(teamId, materialId, 'media'))
        .then(
          result => {
            if (live && result.kind === 'media')
              setMedia({
                id: materialId,
                src: result.rangeUrl,
                expiresAt: result.expiresAt,
                missing: false
              });
          },
          error => {
            if (!live) return;
            if (teamErrorCodeOf(error) === 'NOT_FOUND')
              setMedia({ id: materialId, src: null, expiresAt: '', missing: true });
            else if (!(error instanceof TeamApiError) || error.retryable)
              again = setTimeout(
                () => read(attempt + 1),
                Math.min(READ_AGAIN_MAX_MS, READ_AGAIN_MS * 2 ** attempt)
              );
          }
        );
    };
    read(0);
    return () => {
      live = false;
      clearTimeout(again);
    };
  }, [teamId, materialId, contents]);
  const shown = media && media.id === materialId ? media : null;
  const renew = useFreshAddress(
    shown?.src ? shown : null,
    () => teamApi.previewMaterial(teamId, materialId ?? '', 'media', { fresh: true }),
    next =>
      materialId &&
      setMedia({ id: materialId, src: next.rangeUrl, expiresAt: next.expiresAt, missing: false })
  );
  return {
    src: shown?.src ?? null,
    missing: shown?.missing ?? false,
    onFailed: () => void renew()
  };
}
