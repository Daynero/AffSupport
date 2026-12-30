import { useCallback, useEffect, useRef, useState } from 'react';
import {
  crewSharesApi,
  type CrewAmount,
  type CrewShares,
  type CrewSharesClient
} from '../../api/crew-shares';
import { useI18n } from '../../i18n';
import { teamErrorMessageFor } from '../errors';

/** The shares as they will be once the server agrees: what one space gets leaves the free part. */
export function withShare(shares: CrewShares, id: string, next: CrewAmount): CrewShares {
  if (shares.role !== 'head' || !shares.shared) return shares;
  const { shared } = shares;
  const was = shared.spaces.find(space => space.id === id);
  if (!was) return shares;
  return {
    ...shares,
    shared: {
      ...shared,
      free: {
        gb: shared.free.gb + was.gb - next.gb,
        buyers: shared.free.buyers + was.buyers - next.buyers,
        helpers: shared.free.helpers + was.helpers - next.helpers
      },
      spaces: shared.spaces.map(space => (space.id === id ? { ...space, ...next } : space))
    }
  };
}

/**
 * The shares of a team, moved under the hand at once and sent one after another. A refusal brings
 * back what the server has; an answer to anything but the last move is already old.
 */
export function useCrewShares(
  teamId: string,
  {
    client = crewSharesApi,
    crew = '',
    onGiven
  }: {
    client?: CrewSharesClient;
    /** Who is in the team: another answer means other shares. */
    crew?: string;
    /** A share was changed; how full a space is may be said elsewhere too. */
    onGiven?: () => void;
  } = {}
) {
  const { t } = useI18n();
  const [shares, setShares] = useState<CrewShares | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const now = useRef<CrewShares | null>(null);
  const turn = useRef(0);
  const sending = useRef<Promise<unknown>>(Promise.resolve());
  const show = useCallback((next: CrewShares | null) => {
    now.current = next;
    setShares(next);
  }, []);
  const words = useRef(t);
  words.current = t;
  const given = useRef(onGiven);
  given.current = onGiven;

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
    show(null);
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

  const give = useCallback(
    (id: string, change: Partial<CrewAmount>): Promise<void> => {
      const at = now.current;
      const space =
        at?.role === 'head' ? at.shared?.spaces.find(item => item.id === id) : undefined;
      if (!at || !space) return Promise.resolve();
      const next = {
        gb: space.gb,
        buyers: space.buyers,
        helpers: space.helpers,
        ...change
      };
      const mine = (turn.current += 1);
      setProblem(null);
      show(withShare(at, id, next));
      const sent = sending.current.then(() => client.give(teamId, id, next));
      sending.current = sent.catch(() => undefined);
      return sent.then(
        reply => {
          if (mine === turn.current) show(reply);
          given.current?.();
        },
        async (error: unknown) => {
          const said = teamErrorMessageFor(error, words.current);
          if (mine === turn.current) await load();
          setProblem(said);
        }
      );
    },
    [client, load, show, teamId]
  );
  return { shares, problem, give, load };
}
