import { useCallback, useEffect, useRef, useState } from 'react';
import {
  crewPeopleApi,
  type CrewAmount,
  type CrewLead,
  type CrewPeople,
  type CrewPeopleClient
} from '../../api/crew-people';
import { useI18n } from '../../i18n';
import { teamErrorMessageFor } from '../errors';

/** GB are given to a person by this much: to the next whole step from wherever they stand. */
export const GB_STEP = 5;
/** A plan is sold by this much; the server takes no other sum. */
const PLAN_STEP = 10;
/** And no plan has more than this beside what its people bring. */
const MOST_EXTRA_GB = 10_000;

export const stepUp = (gb: number): number => (Math.floor(gb / GB_STEP) + 1) * GB_STEP;
export const stepDown = (gb: number): number => (Math.ceil(gb / GB_STEP) - 1) * GB_STEP;

/** The team as it will be once the server agrees: what one person gets leaves the free part. */
export function withGb(people: CrewLead, id: string, gb: number): CrewLead {
  const was = people.places.find(place => place.id === id);
  if (!was || was.gb === null || !people.free) return people;
  return {
    ...people,
    free: { ...people.free, gb: people.free.gb + was.gb - gb },
    places: people.places.map(place => (place.id === id ? { ...place, gb } : place))
  };
}

/** GB to add to the plan so that `gb` more can be given: whole steps, and none while there is room. */
export const missingGb = (free: number, gb: number): number =>
  Math.max(0, Math.ceil((gb - Math.max(0, free)) / PLAN_STEP) * PLAN_STEP);

/** The most GB one person can have: all that is free, and all that can still be added to the plan. */
export const mostGb = ({ pool, free, personGb }: CrewLead, had = 0, newPeople = 0): number =>
  !pool || !free
    ? 0
    : had +
      Math.max(0, free.gb) +
      Math.max(0, (pool.people + newPeople) * personGb + MOST_EXTRA_GB - pool.gb);

/**
 * The people of a team. GB move under the hand at once and are sent one after another. A refusal
 * brings back what the server has; an answer to anything but the last move is already old.
 */
export function useCrewPeople(
  teamId: string,
  {
    client = crewPeopleApi,
    crew = '',
    onChanged
  }: {
    client?: CrewPeopleClient;
    /** Who is in the team, in any words: another answer means other people. */
    crew?: string;
    /** Something was changed here; how full a space is may be said elsewhere too. */
    onChanged?: () => void;
  } = {}
) {
  const { t } = useI18n();
  const [people, setPeople] = useState<CrewPeople | null | undefined>(undefined);
  const [problem, setProblem] = useState<string | null>(null);
  const now = useRef<CrewPeople | null | undefined>(undefined);
  const turn = useRef(0);
  const sending = useRef<Promise<unknown>>(Promise.resolve());
  const show = useCallback((next: CrewPeople | null | undefined) => {
    now.current = next;
    setPeople(next);
  }, []);
  const words = useRef(t);
  words.current = t;
  const changed = useRef(onChanged);
  changed.current = onChanged;

  const load = useCallback(async () => {
    const mine = (turn.current += 1);
    // What is on its way is in the answer, not lost to it.
    await sending.current;
    if (mine !== turn.current) return;
    try {
      const next = await client.read(teamId);
      if (mine !== turn.current) return;
      show(next);
      setProblem(null);
    } catch (error) {
      if (mine === turn.current) setProblem(teamErrorMessageFor(error, words.current));
    }
  }, [client, show, teamId]);

  useEffect(() => {
    show(undefined);
    setProblem(null);
    void load();
    const look = () => document.visibilityState !== 'hidden' && void load();
    document.addEventListener('visibilitychange', look);
    return () => {
      turn.current += 1;
      document.removeEventListener('visibilitychange', look);
    };
  }, [load, show]);

  const known = useRef(crew);
  useEffect(() => {
    if (known.current === crew) return;
    known.current = crew;
    void load();
  }, [crew, load]);

  /** True once the server did it; what it says is shown unless something newer was pressed. */
  const send = useCallback(
    (make: () => Promise<CrewPeople>): Promise<boolean> => {
      const mine = (turn.current += 1);
      setProblem(null);
      const sent = sending.current.then(make);
      sending.current = sent.catch(() => undefined);
      return sent.then(
        reply => {
          if (mine === turn.current) show(reply);
          changed.current?.();
          return true;
        },
        async (error: unknown) => {
          const said = teamErrorMessageFor(error, words.current);
          if (mine === turn.current) await load();
          setProblem(said);
          return false;
        }
      );
    },
    [load, show]
  );

  const give = useCallback(
    (id: string, gb: number): Promise<boolean> => {
      if (now.current?.role !== 'head') return Promise.resolve(false);
      show(withGb(now.current, id, gb));
      return send(() => client.set(teamId, id, { gb }));
    },
    [client, send, show, teamId]
  );
  const change = useCallback(
    (id: string, what: { members?: number; email?: string }) =>
      send(() => client.set(teamId, id, what)),
    [client, send, teamId]
  );
  const buy = useCallback(
    (added: Partial<CrewAmount>, to?: { place: string; gb: number }): Promise<boolean> => {
      const plan = now.current?.role === 'head' ? now.current.pool : null;
      if (!plan) return Promise.resolve(false);
      const next = { gb: plan.gb + (added.gb ?? 0), people: plan.people + (added.people ?? 0) };
      return send(() => client.buy(teamId, next, to));
    },
    [client, send, teamId]
  );
  return { people, problem, load, give, change, buy };
}
