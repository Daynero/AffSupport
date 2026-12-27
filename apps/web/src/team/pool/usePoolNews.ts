import { useEffect, useRef } from 'react';
import type { TeamPool, TeamPoolPerson, TeamPoolView } from '@video-compressor/shared';
import { useOptionalToasts, type ToastInput } from '../../components/toast';
import { navigateTo } from '../../lib/navigation';
import { teamErrorMessageFor } from '../errors';
import { spaceRouteFor } from '../SpaceSettingsLink';
import { asks } from './poolMath';
import { usePoolWords } from './usePoolWords';
import { useTeamPool } from './useTeamPool';

/** Who waits for an answer of the reader: buyers who ask, and for the one who pays the manager. */
const waiting = (view: TeamPoolView): number =>
  view.people.filter(asks).length + (view.pays && view.buy ? 1 : 0);

const same = (before: TeamPool | null, now: TeamPool): boolean =>
  Boolean(before?.pool && now.pool && before.teamId === now.teamId);

/**
 * The pool where people work, not only in the settings: how many ask, for the mark on the way
 * there, and a word when somebody asks or when what was asked for is given. What was already so
 * when the space was opened is told by the mark alone; with the settings open the pool itself is
 * on screen and says it.
 */
export function usePoolNews(teamId: string, settingsOpen: boolean): number {
  const { view, act } = useTeamPool(teamId, { quiet: true });
  const toasts = useOptionalToasts();
  const words = usePoolWords();
  const said = useRef({ words, push: toasts?.push, act, settingsOpen });
  said.current = { words, push: toasts?.push, act, settingsOpen };
  const last = useRef<TeamPool | null>(null);

  useEffect(() => {
    const before = last.current;
    last.current = view;
    const { words: say, push, act: run, settingsOpen: onScreen } = said.current;
    if (!view?.pool || !push || onScreen || !same(before, view)) return;
    const { t, gb, called } = say;
    const tell = (text: string, action?: ToastInput['action']) =>
      push({ tone: action ? 'info' : 'success', text, ...(action ? { action } : {}) });

    if (view.scope === 'share') {
      if (!before?.pool || before.scope !== 'share') return;
      const given = view.gb - before.gb;
      if (before.wantsGb > 0 && given > 0) tell(t('shareGiven', { count: given }));
      if (before.wantsSeats > 0 && view.seats > before.seats) tell(t('shareGivenSeat'));
      return;
    }
    if (!before?.pool || before.scope !== 'pool') return;
    const settings = {
      label: t('teamSpaceSettings'),
      run: () => navigateTo(spaceRouteFor(teamId, { kind: 'settings', tab: 'general' }))
    };
    const give = (person: TeamPoolPerson, seat: boolean) => ({
      label: seat ? t('poolGiveSeat') : t('poolGive', { gb: gb(person.wantsGb) }),
      run: () => {
        const from = seat ? person.seats : person.gb;
        const more = seat ? person.wantsSeats : person.wantsGb;
        void run(client =>
          client.move(teamId, person.id, seat ? 'seats' : 'storage', from + more, from)
        ).catch(cause => push({ tone: 'error', text: teamErrorMessageFor(cause, t) }));
      }
    });
    for (const person of view.people) {
      const was = before.people.find(row => row.id === person.id);
      const name = called(person.name);
      if (person.wantsGb > (was?.wantsGb ?? 0))
        tell(
          `${name} ${t('poolWantsGb', { gb: gb(person.wantsGb) })}`,
          view.freeGb >= person.wantsGb ? give(person, false) : settings
        );
      if (person.wantsSeats > (was?.wantsSeats ?? 0))
        tell(
          `${name} ${t('poolWantsSeat')}`,
          view.freeSeats >= person.wantsSeats ? give(person, true) : settings
        );
    }
    if (view.pays && view.buy && view.buy.gb > (before.buy?.gb ?? 0)) {
      const by = view.people
        .flatMap(person => [person, ...person.helpers])
        .find(person => person.id === view.buy!.by);
      tell(t('poolBuyWanted', { name: called(by?.name) }), settings);
    }
  }, [teamId, view]);

  return view?.pool && view.scope === 'pool' ? waiting(view) : 0;
}
