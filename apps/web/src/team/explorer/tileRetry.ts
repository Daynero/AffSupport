import { isR2Space, spaceMaterialOf } from '../../api/space-storage';
import { forgetSpaceMediaUrl } from '../storage/spaceMediaUrls';

/**
 * One more try for a refused R2 picture, under a fresh address (T051).
 *
 * An R2 picture's kept address carries the read grant it was first built with; when the browser
 * no longer has the bytes and that grant is refused, the tile forgets the address once and the
 * next one is built from the current grant. The explorer's rows and tiles did this; the pickers
 * did not and kept the glyph for good after the first refusal, so a video whose tile had just
 * been refused had no picture there while the explorer showed it.
 *
 * `asked` holds what has had its one retry; the caller re-renders when this returns true.
 */
export function retryTileOnce(
  teamId: string,
  materialId: string,
  attemptKey: string,
  asked: { current: Set<string> | string | null }
): boolean {
  if (!isR2Space(teamId)) return false;
  const contentId = spaceMaterialOf(teamId, materialId)?.contentId;
  if (!contentId) return false;
  const seen = asked.current;
  if (seen instanceof Set ? seen.has(attemptKey) : seen === attemptKey) return false;
  if (!forgetSpaceMediaUrl(teamId, contentId, 'tile')) return false;
  if (seen instanceof Set) seen.add(attemptKey);
  else asked.current = attemptKey;
  return true;
}
