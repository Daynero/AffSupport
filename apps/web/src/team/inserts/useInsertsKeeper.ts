/**
 * A run that the day's чарунки were not enough for goes on by itself the next day, in whichever page
 * of the space its person opens (100). It takes what is left of the day's own чарунки, never the
 * bonus ones: nobody pressed a button today.
 */

import { useEffect } from 'react';
import { isR2Space } from '../../api/space-storage';
import { readInsertsReview } from '../../api/team-inserts';
import { useCredits } from '../../credits/store';
import { useGivenInserts } from './givenStore';

const keyOf = (teamId: string) => `soty:inserts-day:${teamId}`;
/** The day it had its turn on; a browser that keeps nothing gives it one turn a page. */
const turns = new Map<string, string>();
const lastTurn = (teamId: string) => {
  try {
    return localStorage.getItem(keyOf(teamId)) ?? turns.get(teamId);
  } catch {
    return turns.get(teamId);
  }
};
/** Said by a press too: what is left of its clips is for another day, not for the next minute. */
export function hadItsTurn(teamId: string, day: string): void {
  turns.set(teamId, day);
  try {
    localStorage.setItem(keyOf(teamId), day);
  } catch {
    /* A private window: the page remembers it. */
  }
}

export function useInsertsKeeper(teamId: string | null): void {
  const space = teamId && isR2Space(teamId) ? teamId : null;
  const waits = useGivenInserts(space)?.resume === true;
  const { status } = useCredits(waits);
  const day = status?.day;
  const cells = status?.daily ?? 0;
  useEffect(() => {
    if (!space || !waits || !day || lastTurn(space) === day) return;
    hadItsTurn(space, day);
    // Everybody's first screen has this hook: the run itself comes only where one waits.
    void Promise.all([readInsertsReview(space), import('./insertsRun')]).then(
      ([review, { startInserts }]) => review && startInserts(space, review, { cells }),
      () => undefined
    );
  }, [space, waits, day, cells]);
}
