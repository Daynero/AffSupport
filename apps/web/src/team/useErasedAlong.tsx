import type { ReactNode } from 'react';
import { Collapse } from '../components/ui';
import { useI18n } from '../i18n';
import { leavingSentence, toldBy, useDeletionEffect } from './deletionEffect';

/**
 * What erasing these rows of the trash takes along: a video goes with its catalogs that lie there
 * too, and the question names them. `waiting` and `note` go to the `ConfirmDialog` that asks,
 * `withCatalogs` to the server with its yes.
 */
export function useErasedAlong(
  teamId: string,
  /** `null`: the whole trash is being emptied. */
  ids: readonly string[] | null
): { waiting: boolean; note: ReactNode; withCatalogs: string[] } {
  const { t } = useI18n();
  const { effect, pending } = useDeletionEffect(teamId, ids);
  const along = leavingSentence(t, effect, ids ?? [], true);
  return {
    withCatalogs: toldBy(effect, ids ?? []).withCatalogs ?? [],
    waiting: pending,
    note: (
      <Collapse open={Boolean(along)}>
        <p className="prose">{along}</p>
      </Collapse>
    )
  };
}
