import type { ReactNode } from 'react';
import { Collapse } from '../components/ui';
import { useI18n } from '../i18n';
import { leavingSentence, useDeletionEffect } from './deletionEffect';

/**
 * What erasing these rows of the trash takes along: a video goes with its catalogs that lie there
 * too, and the question names them. Spread into the `ConfirmDialog` that asks.
 */
export function useErasedAlong(
  teamId: string,
  ids: readonly string[]
): { waiting: boolean; note: ReactNode } {
  const { t } = useI18n();
  const { effect, pending } = useDeletionEffect(teamId, ids);
  const along = leavingSentence(t, effect, ids, true);
  return {
    waiting: pending,
    note: (
      <Collapse open={Boolean(along)}>
        <p className="prose">{along}</p>
      </Collapse>
    )
  };
}
