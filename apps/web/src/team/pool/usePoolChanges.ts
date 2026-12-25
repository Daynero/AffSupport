import { useCallback, useMemo, useRef, useState } from 'react';
import type { TeamPoolView } from '@video-compressor/shared';
import { useOptionalToasts } from '../../components/toast';
import { useI18n } from '../../i18n';
import { teamErrorCodeOf, teamErrorMessageFor } from '../errors';
import { withChanges, type PoolChange } from './poolMath';
import type { useTeamPool } from './useTeamPool';

export type TeamPoolAct = ReturnType<typeof useTeamPool>['act'];
type Act = TeamPoolAct;

/** How long a number somebody else has changed is held for the new view to replace it. */
const REREAD_MS = 4_000;

interface Sent {
  number: number;
  change: PoolChange;
  /** Refused because this view is old: the change goes when a newer one is here, in one move. */
  overtaken: TeamPoolView | null;
}

/**
 * The pool as the hand left it: every change is seen at once and holds until the server has said
 * its word. One request at a time, for the next one names what the one before it left.
 */
export function usePoolChanges(server: TeamPoolView, failed: boolean, act: Act) {
  const { t } = useI18n();
  const toasts = useOptionalToasts();
  const [sent, setSent] = useState<readonly Sent[]>([]);
  const last = useRef<Promise<unknown>>(Promise.resolve());
  const issued = useRef(0);
  const words = useRef({ t, toasts });
  words.current = { t, toasts };
  const latest = useRef(server);
  latest.current = server;

  /** Settles when the server has answered, with whether it agreed; never rejects. */
  const run = useCallback(
    (change: PoolChange, action: Parameters<Act>[0]): Promise<boolean> => {
      const number = ++issued.current;
      const drop = () => setSent(list => list.filter(item => item.number !== number));
      setSent(list => [...list, { number, change, overtaken: null }]);
      let known = latest.current;
      const answer = last.current
        .then(() => {
          known = latest.current;
          return act(action);
        })
        .then(
          () => {
            drop();
            return true;
          },
          error => {
            if (teamErrorCodeOf(error) === 'POOL_CHANGED') {
              setSent(list =>
                list.map(item => (item.number === number ? { ...item, overtaken: known } : item))
              );
              window.setTimeout(drop, REREAD_MS);
            } else {
              drop();
              const { t: say, toasts: board } = words.current;
              board?.push({ tone: 'error', text: teamErrorMessageFor(error, say) });
            }
            return false;
          }
        );
      last.current = answer;
      return answer;
    },
    [act]
  );

  const view = useMemo(
    () =>
      withChanges(
        server,
        sent
          .filter(item => !item.overtaken || (item.overtaken === server && !failed))
          .map(item => item.change)
      ),
    [failed, sent, server]
  );
  return { view, run };
}
